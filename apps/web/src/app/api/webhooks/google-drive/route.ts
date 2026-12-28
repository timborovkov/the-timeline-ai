import { createHash } from 'node:crypto';

import { integrations as integrationsTable } from '@timeline/db';
import { getEnv } from '@timeline/shared/env';
import * as integrationsLib from '@timeline/shared/integrations';
import { and, eq } from 'drizzle-orm';
import { NextResponse } from 'next/server';

import { db } from '@/lib/db';
import { reportHandledEvent } from '@/lib/sentry-report';
import { acceptWebhookDelivery, webhookIpLimit } from '@/lib/webhook-delivery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

// Google Drive push notifications arrive as POST with an empty body and
// `x-goog-*` headers identifying the channel and resource.

function googleHeaderEnvelope(headers: Headers): Record<string, string | null> {
  return {
    channelId: headers.get('x-goog-channel-id'),
    channelExpiration: headers.get('x-goog-channel-expiration'),
    messageNumber: headers.get('x-goog-message-number'),
    resourceId: headers.get('x-goog-resource-id'),
    resourceState: headers.get('x-goog-resource-state'),
    resourceUri: headers.get('x-goog-resource-uri'),
  };
}

function googleDeliveryDedupKey(integrationId: string, envelope: Record<string, string | null>) {
  if (envelope.channelId && envelope.messageNumber) {
    return `google_drive:channel:${envelope.channelId}:message:${envelope.messageNumber}`;
  }
  const fingerprint = createHash('sha256').update(JSON.stringify(envelope)).digest('hex');
  return `google_drive:integration:${integrationId}:headers:${fingerprint}`;
}

export async function POST(req: Request): Promise<Response> {
  const ipLimited = await webhookIpLimit('google_drive', req.headers);
  if (ipLimited) return ipLimited;
  const channelToken = req.headers.get('x-goog-channel-token') ?? '';
  if (!channelToken) {
    reportHandledEvent({
      message: 'google_drive_webhook_missing_token',
      surface: 'api',
      operation: 'google_drive_webhook_auth',
      level: 'warning',
      tags: { provider: 'google_drive', reason: 'missing_token' },
    });
    return NextResponse.json({ ok: false, reason: 'missing_token' }, { status: 200 });
  }
  const env = getEnv();
  const secret = env.GOOGLE_DRIVE_WEBHOOK_SECRET;
  if (!secret) {
    // No secret configured — refuse the webhook entirely rather than
    // accept guessable plain-UUID tokens. Drive will keep retrying for
    // a while but stops eventually; the watch will need re-registration
    // once the secret is set.
    reportHandledEvent({
      message: 'google_drive_webhook_secret_unconfigured',
      surface: 'api',
      operation: 'google_drive_webhook_auth',
      level: 'warning',
      tags: { provider: 'google_drive', reason: 'webhook_secret_unconfigured' },
    });
    return NextResponse.json({ ok: false, reason: 'webhook_secret_unconfigured' }, { status: 200 });
  }
  const integrationId = integrationsLib.verifyDriveChannelToken(channelToken, secret);
  if (!integrationId) {
    reportHandledEvent({
      message: 'google_drive_webhook_bad_signature',
      surface: 'api',
      operation: 'google_drive_webhook_auth',
      level: 'warning',
      tags: { provider: 'google_drive', reason: 'bad_signature' },
    });
    return NextResponse.json({ ok: false, reason: 'bad_signature' }, { status: 200 });
  }
  const rows = await db
    .select()
    .from(integrationsTable)
    .where(
      and(
        eq(integrationsTable.provider, 'google_drive'),
        eq(integrationsTable.id, integrationId),
        eq(integrationsTable.enabled, true),
      ),
    )
    .limit(1);
  const integration = rows[0];
  if (!integration) {
    return NextResponse.json({ ok: true });
  }
  const envelope = googleHeaderEnvelope(req.headers);
  return acceptWebhookDelivery(
    {
      provider: 'google_drive',
      externalDeliveryId: envelope.messageNumber,
      externalAccountId: integration.externalAccountId,
      resourceKind: 'google_drive.channel',
      externalResourceId: envelope.channelId ?? integration.id,
      eventType: envelope.resourceState ?? 'unknown',
      headers: envelope,
      payload: { headers: envelope },
      dedupKey: googleDeliveryDedupKey(integration.id, envelope),
      targets: [integration],
    },
    integration.id,
  );
}
