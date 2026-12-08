import { createHash } from 'node:crypto';

import { integrationSelections, integrations as integrationsTable } from '@timeline/db';
import * as email from '@timeline/shared/email';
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

// Pull the Linear team id out of a webhook payload. The schema varies by
// entity type — Linear puts it at different paths for Issue vs Comment
// vs Project. Returns null when no team id can be resolved (we treat
// that as "can't filter; drop conservatively" against selections).
function extractLinearTeamId(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const data = p.data as Record<string, unknown> | undefined;
  if (!data) return null;
  // Top-level teamId on the webhook envelope (Issue, Project).
  if (typeof data.teamId === 'string') return data.teamId;
  // Nested team object (some entity types).
  const team = data.team as Record<string, unknown> | undefined;
  if (team && typeof team.id === 'string') return team.id;
  // Comment payloads carry the issue object with a teamId/team.
  const issue = data.issue as Record<string, unknown> | undefined;
  if (issue) {
    if (typeof issue.teamId === 'string') return issue.teamId;
    const issueTeam = issue.team as Record<string, unknown> | undefined;
    if (issueTeam && typeof issueTeam.id === 'string') return issueTeam.id;
  }
  return null;
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function linearDeliveryDedupKey(body: string, externalDeliveryId: string | null): string {
  if (externalDeliveryId) return `linear:delivery:${externalDeliveryId}`;
  return `linear:body:${createHash('sha256').update(body).digest('hex')}`;
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Linear webhooks are signed with `Linear-Signature` over the raw body
// using LINEAR_WEBHOOK_SECRET, then fanned out to matching enabled
// Linear integrations.

export async function POST(req: Request): Promise<Response> {
  const clientIp = email.clientIpFromHeaders(req.headers);
  if (clientIp) {
    const rl = await rateLimit.checkRateLimit({
      key: rateLimit.rateLimitKey('integration', 'linear_ip', clientIp),
      ...rateLimit.RATE_LIMITS.integrationWebhook,
    });
    if (!rl.ok) {
      return NextResponse.json({ ok: true, reason: 'rate_limited' }, { status: 200 });
    }
  }
  const sig = req.headers.get('linear-signature');
  const bodyResult = await readCappedTextBody(req, REQUEST_BODY_LIMITS.integrationWebhook);
  if (bodyResult.tooLarge) return payloadTooLargeResponse();
  const body = bodyResult.text;
  if (!integrationsLib.verifyLinearSignature(body, sig)) {
    reportHandledEvent({
      message: 'linear_webhook_bad_signature',
      surface: 'api',
      operation: 'linear_webhook_auth',
      level: 'warning',
      tags: { provider: 'linear', reason: 'bad_signature', has_signature: Boolean(sig) },
    });
    return NextResponse.json({ ok: false, reason: 'bad_signature' }, { status: 200 });
  }
  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    reportHandledEvent({
      message: 'linear_webhook_bad_json',
      surface: 'api',
      operation: 'linear_webhook_parse',
      level: 'warning',
      tags: { provider: 'linear', reason: 'bad_json' },
    });
    return NextResponse.json({ ok: false, reason: 'bad_json' }, { status: 200 });
  }
  // Check the signed send time, not the entity's creation/update time. Linear
  // refreshes this timestamp on delivery; old signed bodies must not be replayed.
  const sentAt =
    payload && typeof payload === 'object' && 'webhookTimestamp' in payload
      ? payload.webhookTimestamp
      : undefined;
  if (
    typeof sentAt !== 'number' ||
    !Number.isFinite(sentAt) ||
    Math.abs(Date.now() - sentAt) > 60_000
  ) {
    return NextResponse.json({ ok: false, reason: 'invalid_timestamp' }, { status: 401 });
  }
  // Linear webhooks carry `organizationId` at the top level. We OAuth as
  // an organization (externalAccountId == LinearOrg.id), so isolating by
  // that id ensures org A's webhook can't write to org B's tenant.
  const orgIdRaw =
    payload && typeof payload === 'object' && 'organizationId' in payload
      ? (payload as { organizationId?: unknown }).organizationId
      : undefined;
  const orgId = typeof orgIdRaw === 'string' ? orgIdRaw : '';
  if (!orgId) {
    return NextResponse.json({ ok: true, reason: 'no_org_id' }, { status: 200 });
  }
  const rows = await db
    .select()
    .from(integrationsTable)
    .where(
      and(
        eq(integrationsTable.provider, 'linear'),
        eq(integrationsTable.enabled, true),
        eq(integrationsTable.externalAccountId, orgId),
      ),
    );
  if (rows.length === 0) {
    return NextResponse.json({ ok: true, reason: 'no_matching_tenant' }, { status: 200 });
  }
  // Phase 11 — respect linear.team selections. The scheduled sync only
  // pulls data for selected teams; the webhook should match. Pull the
  // payload's team id once, then filter each integration's selections
  // against it. An integration with no linear.team selections drops
  // the event (same strict posture as github.repo).
  const payloadTeamId = extractLinearTeamId(payload);
  const selectionRows = await db
    .select({
      integrationId: integrationSelections.integrationId,
      externalId: integrationSelections.externalId,
    })
    .from(integrationSelections)
    .where(
      and(
        eq(integrationSelections.selectionKind, 'linear.team'),
        inArray(
          integrationSelections.integrationId,
          rows.map((r) => r.id),
        ),
      ),
    );
  const teamsByIntegration = new Map<string, Set<string>>();
  for (const r of selectionRows) {
    let set = teamsByIntegration.get(r.integrationId);
    if (!set) {
      set = new Set();
      teamsByIntegration.set(r.integrationId, set);
    }
    set.add(r.externalId);
  }
  const matchingRows = rows.filter((integration) => {
    const selectedTeams = teamsByIntegration.get(integration.id);
    return selectedTeams && selectedTeams.size > 0
      ? payloadTeamId !== null && selectedTeams.has(payloadTeamId)
      : false;
  });
  if (matchingRows.length === 0) {
    return NextResponse.json({ ok: true });
  }
  const payloadRecord =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const externalDeliveryId = req.headers.get('linear-delivery') ?? null;
  let deliveryId: string;
  try {
    const recorded = await integrationsLib.recordWebhookDeliveryTargets(db, {
      provider: 'linear',
      externalDeliveryId,
      externalAccountId: orgId,
      resourceKind: payloadTeamId ? 'linear.team' : null,
      externalResourceId: payloadTeamId,
      eventType: stringField(payloadRecord, 'type') ?? 'unknown',
      action: stringField(payloadRecord, 'action'),
      headers: {
        has_signature: Boolean(sig),
        linear_delivery: externalDeliveryId,
      },
      payload,
      dedupKey: linearDeliveryDedupKey(body, externalDeliveryId),
      targets: matchingRows.map((integration) => ({
        teamId: integration.teamId,
        integrationId: integration.id,
        providerConnectionId: integration.providerConnectionId,
      })),
    });
    if (!recorded.deliveryId) return NextResponse.json({ ok: true, reason: 'no_active_targets' });
    deliveryId = recorded.deliveryId;
  } catch (err) {
    reportCaughtError(err, {
      surface: 'background',
      operation: 'linear_webhook_record_delivery',
      tags: { provider: 'linear' },
    });
    return NextResponse.json({ ok: false, reason: 'delivery_persist_failed' }, { status: 503 });
  }
  let queue: Awaited<ReturnType<typeof requireRedisQueue>>;
  try {
    queue = await requireRedisQueue();
  } catch (err) {
    reportCaughtError(err, {
      surface: 'background',
      operation: 'linear_webhook_enqueue_sync',
      tags: { provider: 'linear' },
    });
    return NextResponse.json({ ok: true });
  }
  try {
    await queue.enqueueWebhookDeliveryJob({ deliveryId });
  } catch (err) {
    reportCaughtError(err, {
      surface: 'background',
      operation: 'linear_webhook_enqueue_delivery',
      tags: { provider: 'linear' },
    });
  }
  return NextResponse.json({ ok: true });
}
