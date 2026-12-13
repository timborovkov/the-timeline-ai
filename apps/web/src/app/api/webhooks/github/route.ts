import { integrationSelections, integrations as integrationsTable } from '@timeline/db';
import * as email from '@timeline/shared/email';
import { getEnv } from '@timeline/shared/env';
import * as integrationsLib from '@timeline/shared/integrations';
import * as rateLimit from '@timeline/shared/rate-limit';
import { and, eq, inArray } from 'drizzle-orm';
import { NextResponse } from 'next/server';

import { db } from '@/lib/db';
import { requireRedisQueue } from '@/lib/queue';
import {
  payloadTooLargeResponse,
  readCappedTextBody,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';
import { reportCaughtError, reportHandledEvent } from '@/lib/sentry-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function recordValue(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function repoFromPayload(payload: unknown): string | null {
  return stringValue(recordValue(recordValue(payload)?.repository)?.full_name);
}

function ownerFromRepo(repo: string | null): string | null {
  return repo?.split('/')[0] ?? null;
}

function actionFromPayload(payload: unknown): string | null {
  return stringValue(recordValue(payload)?.action);
}

async function loadGithubTargets(
  repo: string | null,
): Promise<(typeof integrationsTable.$inferSelect)[]> {
  if (!repo) return [];
  const owner = ownerFromRepo(repo);
  const externalIds = owner ? [repo, owner] : [repo];
  const selectionRows = await db
    .select({ integrationId: integrationSelections.integrationId })
    .from(integrationSelections)
    .where(
      and(
        inArray(integrationSelections.selectionKind, ['github.repo', 'github.org']),
        inArray(integrationSelections.externalId, externalIds),
      ),
    );
  const integrationIds = [...new Set(selectionRows.map((row) => row.integrationId))];
  if (integrationIds.length === 0) return [];
  return db
    .select()
    .from(integrationsTable)
    .where(
      and(
        eq(integrationsTable.provider, 'github'),
        eq(integrationsTable.enabled, true),
        inArray(integrationsTable.id, integrationIds),
      ),
    );
}

// GitHub sends every hook from a small shared egress pool, so a per-IP bucket
// lets one busy installation starve every other tenant. Key the bucket by the
// hook target instead. The header is unsigned: it only chooses a bucket, the
// signature still gates processing, and a wider per-IP bucket stays as a cap
// so rotating spoofed target ids cannot bypass the limit.
const GITHUB_SHARED_IP_MULTIPLIER = 20;

function hookTargetFromHeaders(headers: Headers): string | null {
  const id = headers.get('x-github-hook-installation-target-id')?.trim();
  if (!id || !/^[0-9]{1,20}$/.test(id)) return null;
  const type = headers.get('x-github-hook-installation-target-type')?.trim() ?? '';
  return `${/^[a-z_]{1,32}$/.test(type) ? type : 'unknown'}:${id}`;
}

async function githubWebhookRateLimit(headers: Headers): Promise<{ retryAfterMs: number } | null> {
  const target = hookTargetFromHeaders(headers);
  const clientIp = email.clientIpFromHeaders(headers);
  const bucket = rateLimit.RATE_LIMITS.integrationWebhook;
  const checks: Parameters<typeof rateLimit.checkRateLimit>[0][] = [];
  if (target) {
    checks.push({ key: rateLimit.rateLimitKey('integration', 'github_target', target), ...bucket });
  }
  if (clientIp) {
    checks.push({
      key: rateLimit.rateLimitKey('integration', 'github_ip', clientIp),
      ...(target
        ? {
            capacity: bucket.capacity * GITHUB_SHARED_IP_MULTIPLIER,
            refillPerSec: bucket.refillPerSec * GITHUB_SHARED_IP_MULTIPLIER,
          }
        : bucket),
    });
  }
  for (const check of checks) {
    const result = await rateLimit.checkRateLimit(check);
    if (!result.ok) return { retryAfterMs: result.retryAfterMs };
  }
  return null;
}

export async function POST(req: Request): Promise<Response> {
  const limited = await githubWebhookRateLimit(req.headers);
  if (limited) {
    // A non-2xx marks the delivery failed in GitHub's log so it can be
    // redelivered; a 200 would silently drop the event.
    return NextResponse.json(
      { ok: false, reason: 'rate_limited' },
      {
        status: 429,
        headers: { 'Retry-After': String(Math.max(1, Math.ceil(limited.retryAfterMs / 1000))) },
      },
    );
  }

  const bodyResult = await readCappedTextBody(req, REQUEST_BODY_LIMITS.integrationWebhook);
  if (bodyResult.tooLarge) return payloadTooLargeResponse();
  const body = bodyResult.text;
  const secret = getEnv().GITHUB_WEBHOOK_SECRET;
  if (!secret) {
    reportHandledEvent({
      message: 'github_webhook_secret_unconfigured',
      surface: 'api',
      operation: 'github_webhook_auth',
      level: 'warning',
      tags: { provider: 'github', reason: 'webhook_secret_unconfigured' },
    });
    return NextResponse.json({ ok: false, reason: 'webhook_secret_unconfigured' }, { status: 200 });
  }
  const signature = req.headers.get('x-hub-signature-256');
  if (!integrationsLib.verifyGithubWebhookSignature(body, signature, secret)) {
    reportHandledEvent({
      message: 'github_webhook_bad_signature',
      surface: 'api',
      operation: 'github_webhook_auth',
      level: 'warning',
      tags: { provider: 'github', reason: 'bad_signature', has_signature: Boolean(signature) },
    });
    return NextResponse.json({ ok: false, reason: 'bad_signature' }, { status: 200 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return NextResponse.json({ ok: false, reason: 'bad_json' }, { status: 200 });
  }

  const eventType = req.headers.get('x-github-event') ?? 'unknown';
  const deliveryId = req.headers.get('x-github-delivery');
  const hookId = req.headers.get('x-github-hook-id');
  const repo = repoFromPayload(payload);
  const targets = await loadGithubTargets(repo);

  let deliveryRowId: string;
  try {
    const recorded = await integrationsLib.recordWebhookDeliveryTargets(db, {
      provider: 'github',
      externalDeliveryId: deliveryId,
      externalAccountId: ownerFromRepo(repo) ?? null,
      resourceKind: repo ? 'github.repo' : null,
      externalResourceId: repo,
      eventType,
      action: actionFromPayload(payload),
      headers: {
        has_signature: Boolean(signature),
        x_github_delivery: deliveryId,
        x_github_event: eventType,
        x_github_hook_id: hookId,
      },
      payload,
      dedupKey: integrationsLib.webhookDeliveryDedupKey('github', body, deliveryId),
      targets: targets.map((integration) => ({
        teamId: integration.teamId,
        integrationId: integration.id,
        providerConnectionId: integration.providerConnectionId,
      })),
    });
    if (!recorded.deliveryId) return NextResponse.json({ ok: true, reason: 'no_active_targets' });
    deliveryRowId = recorded.deliveryId;
  } catch (err) {
    reportCaughtError(err, {
      surface: 'background',
      operation: 'github_webhook_record_delivery',
      tags: { provider: 'github' },
    });
    return NextResponse.json({ ok: false, reason: 'delivery_persist_failed' }, { status: 503 });
  }

  try {
    const queue = await requireRedisQueue();
    await queue.enqueueWebhookDeliveryJob({ deliveryId: deliveryRowId });
  } catch (err) {
    reportCaughtError(err, {
      surface: 'background',
      operation: 'github_webhook_enqueue_delivery',
      tags: { provider: 'github' },
    });
    return NextResponse.json({ ok: true, reason: 'enqueue_failed' }, { status: 200 });
  }
  return NextResponse.json({ ok: true });
}
