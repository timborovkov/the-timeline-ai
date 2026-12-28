import { integrationSelections, integrations as integrationsTable } from '@timeline/db';
import { getEnv } from '@timeline/shared/env';
import * as integrationsLib from '@timeline/shared/integrations';
import { and, eq, inArray } from 'drizzle-orm';
import { NextResponse } from 'next/server';

import { db } from '@/lib/db';
import {
  payloadTooLargeResponse,
  readCappedTextBody,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';
import { reportHandledEvent } from '@/lib/sentry-report';
import { acceptWebhookDelivery, webhookIpLimit } from '@/lib/webhook-delivery';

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

export async function POST(req: Request): Promise<Response> {
  const ipLimited = await webhookIpLimit('github', req.headers);
  if (ipLimited) return ipLimited;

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

  return acceptWebhookDelivery(
    {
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
      targets,
    },
    repo?.toLowerCase() ?? null,
  );
}
