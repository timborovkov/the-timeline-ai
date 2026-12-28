import { acceptGranolaDelivery } from '@timeline/shared/integrations';
import { checkRateLimit, rateLimitKey, RATE_LIMITS } from '@timeline/shared/rate-limit';
import { z } from 'zod';

import { db } from '@/lib/db';
import { requireRedisQueue } from '@/lib/queue';
import { readCappedTextBody, payloadTooLargeResponse } from '@/lib/request-body';
import { rateLimitedResponse } from '@/lib/webhook-delivery';

// react-doctor-disable-next-line react-doctor/webhook-signature-risk -- acceptGranolaDelivery verifies the raw-body HMAC and timestamp against the endpoint secret before parsing or storing metadata.
export async function POST(
  request: Request,
  context: { params: Promise<{ integrationId: string; partition: string }> },
) {
  const params = z
    .object({ integrationId: z.uuid(), partition: z.string().regex(/^[a-f0-9]{32}$/) })
    .safeParse(await context.params);
  if (!params.success) return new Response(null, { status: 404 });
  const limit = await checkRateLimit({
    key: rateLimitKey('granola_webhook', 'integration', params.data.integrationId),
    ...RATE_LIMITS.integrationWebhook,
    failureMode: 'closed',
  });
  if (!limit.ok) return rateLimitedResponse(limit.retryAfterMs);
  const body = await readCappedTextBody(request, 16_384);
  if (body.tooLarge) return payloadTooLargeResponse();
  try {
    const result = await acceptGranolaDelivery(
      db,
      params.data.integrationId,
      params.data.partition,
      body.text,
      request.headers,
    );
    if (result.deliveryId)
      await (
        await requireRedisQueue()
      ).enqueueWebhookDeliveryJob({ deliveryId: result.deliveryId });
    return new Response(null, { status: result.status });
  } catch {
    // Granola retries failures; the delivery ID deduplicates a retry after queue failure.
    return new Response(null, { status: 503 });
  }
}
