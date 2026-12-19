import { type Db, integrations, integrationWebhookSubscriptions } from '@timeline/db';
import { and, eq } from 'drizzle-orm';

import { decryptSecret } from '#src/crypto/secrets.js';
import { granolaNotification, verifyGranolaSignature } from '#src/integrations/granola-webhooks.js';
import { recordWebhookDeliveryTargets } from '#src/integrations/webhooks.js';

/** Credential lookup is ingress-only. Unverified payloads never select a workspace. */
export async function acceptGranolaDelivery(
  db: Db,
  integrationId: string,
  partition: string,
  body: string,
  headers: Headers,
) {
  const [row] = await db
    .select({ subscription: integrationWebhookSubscriptions, integration: integrations })
    .from(integrationWebhookSubscriptions)
    .innerJoin(integrations, eq(integrations.id, integrationWebhookSubscriptions.integrationId))
    .where(
      and(
        eq(integrations.id, integrationId),
        eq(integrations.provider, 'granola'),
        eq(integrations.enabled, true),
        eq(integrationWebhookSubscriptions.provider, 'granola'),
        eq(integrationWebhookSubscriptions.externalResourceId, partition),
        eq(integrationWebhookSubscriptions.status, 'active'),
      ),
    )
    .limit(1);
  if (!row) return { status: 404, deliveryId: null };
  const {
    signingSecretCiphertext: ciphertext,
    signingSecretIv: iv,
    signingSecretTag: tag,
  } = row.subscription;
  if (!ciphertext || !iv || !tag) return { status: 503, deliveryId: null };
  if (
    !verifyGranolaSignature(body, headers, decryptSecret({ ciphertext, iv, tag }).toString('utf8'))
  )
    return { status: 401, deliveryId: null };
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { status: 400, deliveryId: null };
  }
  const event = granolaNotification.safeParse(raw);
  if (!event.success || event.data.event_id !== headers.get('webhook-id'))
    return { status: 400, deliveryId: null };
  const result = await recordWebhookDeliveryTargets(db, {
    provider: 'granola',
    externalDeliveryId: event.data.event_id,
    eventType: event.data.event_type,
    dedupKey: `${integrationId}:${event.data.event_id}`,
    payload: event.data,
    targets: [
      {
        teamId: row.integration.teamId,
        integrationId,
        providerConnectionId: row.integration.providerConnectionId,
      },
    ],
  });
  return { status: 204, deliveryId: result.deliveryId };
}
