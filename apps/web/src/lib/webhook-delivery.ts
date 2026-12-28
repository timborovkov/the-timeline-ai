import * as email from '@timeline/shared/email';
import * as integrationsLib from '@timeline/shared/integrations';
import * as rateLimit from '@timeline/shared/rate-limit';

import { db } from '@/lib/db';
import { requireRedisQueue } from '@/lib/queue';
import { reportCaughtError } from '@/lib/sentry-report';

type Delivery = Omit<integrationsLib.RecordWebhookDeliveryInput, 'targets'> & {
  targets: { id: string; teamId: string; providerConnectionId: string | null }[];
};
type Provider = Delivery['provider'];

// These two treat a 4xx as final and only redeliver after a 5xx.
const RETRIES_ONLY_SERVER_ERRORS: ReadonlySet<Provider> = new Set(['google_drive', 'sentry']);

/** Never a 2xx: the sender would count the event as delivered and drop it. */
export function rateLimitedResponse(retryAfterMs: number, status = 429): Response {
  return Response.json(
    { ok: false, reason: 'rate_limited' },
    { status, headers: { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterMs / 1000))) } },
  );
}

async function consume(
  provider: Provider,
  check: Parameters<typeof rateLimit.checkRateLimit>[0],
): Promise<Response | null> {
  const result = await rateLimit.checkRateLimit(check);
  if (result.ok) return null;
  return rateLimitedResponse(
    result.retryAfterMs,
    RETRIES_ONLY_SERVER_ERRORS.has(provider) ? 503 : 429,
  );
}

/**
 * Bounds unauthenticated requests. Providers send every tenant's hooks from a
 * small shared egress pool, so this cap is wide; the per-tenant quota in
 * {@link acceptWebhookDelivery} is spent only by verified deliveries.
 */
export function webhookIpLimit(provider: Provider, headers: Headers): Promise<Response | null> {
  const clientIp = email.clientIpFromHeaders(headers);
  if (!clientIp) return Promise.resolve(null);
  return consume(provider, {
    key: rateLimit.rateLimitKey('integration', `${provider}_ip`, clientIp),
    ...rateLimit.RATE_LIMITS.integrationWebhookIp,
  });
}

/**
 * Persist a verified delivery and queue it. A 503 makes the provider redeliver,
 * which finds the recorded row by its dedup key and queues that same delivery.
 */
export async function acceptWebhookDelivery(
  delivery: Delivery,
  quotaKey: string | null,
): Promise<Response> {
  const { provider } = delivery;
  try {
    // A redelivery adds no new work, so it must not spend the quota new deliveries need.
    if (
      quotaKey &&
      !(await integrationsLib.webhookDeliveryRecorded(db, provider, delivery.dedupKey))
    ) {
      const limited = await consume(provider, {
        key: rateLimit.rateLimitKey('integration', `${provider}_tenant`, quotaKey),
        ...rateLimit.RATE_LIMITS.integrationWebhook,
      });
      if (limited) return limited;
    }
    const { deliveryId } = await integrationsLib.recordWebhookDeliveryTargets(db, {
      ...delivery,
      targets: delivery.targets.map((integration) => ({
        teamId: integration.teamId,
        integrationId: integration.id,
        providerConnectionId: integration.providerConnectionId,
      })),
    });
    if (!deliveryId) return Response.json({ ok: true, reason: 'no_active_targets' });
    try {
      const queue = await requireRedisQueue();
      await queue.enqueueWebhookDeliveryJob({ deliveryId });
    } catch (err) {
      reportCaughtError(err, {
        surface: 'background',
        operation: `${provider}_webhook_enqueue_delivery`,
        tags: { provider },
      });
      return Response.json({ ok: false, reason: 'enqueue_failed' }, { status: 503 });
    }
  } catch (err) {
    reportCaughtError(err, {
      surface: 'background',
      operation: `${provider}_webhook_record_delivery`,
      tags: { provider },
    });
    return Response.json({ ok: false, reason: 'delivery_persist_failed' }, { status: 503 });
  }
  return Response.json({ ok: true });
}
