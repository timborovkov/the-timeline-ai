import { integrationSelections, integrations as integrationsTable } from '@timeline/db';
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

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

// Linear puts the owning team at a different path per entity: Issue and Cycle
// name one, Comment nests it under the issue, and Project lists every team in
// `teamIds`. An empty result matches no selection.
function linearTeamIds(payload: unknown): string[] {
  const data = record(record(payload)?.data);
  const issue = record(data?.issue);
  const candidates = [
    data?.teamId,
    record(data?.team)?.id,
    ...(Array.isArray(data?.teamIds) ? (data.teamIds as unknown[]) : []),
    issue?.teamId,
    record(issue?.team)?.id,
  ];
  return [...new Set(candidates.filter((id): id is string => typeof id === 'string'))];
}

function stringField(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Linear webhooks are signed with `Linear-Signature` over the raw body
// using LINEAR_WEBHOOK_SECRET, then fanned out to matching enabled
// Linear integrations.

export async function POST(req: Request): Promise<Response> {
  const ipLimited = await webhookIpLimit('linear', req.headers);
  if (ipLimited) return ipLimited;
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
  // The scheduled sync only reads selected teams, so the webhook matches them
  // too. An integration with no linear.team selections drops the event.
  const payloadTeamIds = linearTeamIds(payload);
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
  const matched = selectionRows.filter((row) => payloadTeamIds.includes(row.externalId));
  const matchingRows = rows.filter((integration) =>
    matched.some((row) => row.integrationId === integration.id),
  );
  if (matchingRows.length === 0) {
    return NextResponse.json({ ok: true });
  }
  const payloadRecord = record(payload) ?? {};
  const externalDeliveryId = req.headers.get('linear-delivery') ?? null;
  return acceptWebhookDelivery(
    {
      provider: 'linear',
      externalDeliveryId,
      externalAccountId: orgId,
      resourceKind: 'linear.team',
      externalResourceId: matched[0]?.externalId ?? null,
      eventType: stringField(payloadRecord, 'type') ?? 'unknown',
      action: stringField(payloadRecord, 'action'),
      headers: {
        has_signature: Boolean(sig),
        linear_delivery: externalDeliveryId,
      },
      payload,
      dedupKey: integrationsLib.webhookDeliveryDedupKey('linear', body, externalDeliveryId),
      targets: matchingRows,
    },
    orgId,
  );
}
