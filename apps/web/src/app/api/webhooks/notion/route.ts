import { getEnv } from '@timeline/shared/env';
import {
  notionWebhookHint,
  notionWebhookRecipients,
  receiveNotionVerification,
  recordWebhookDeliveryTargets,
  verifyNotionSignature,
} from '@timeline/shared/integrations';
import { z } from 'zod';

import { db } from '@/lib/db';
import { requireRedisQueue } from '@/lib/queue';
import {
  payloadTooLargeResponse,
  readCappedTextBody,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';
import { reportCaughtError } from '@/lib/sentry-report';

export async function POST(request: Request) {
  const body = await readCappedTextBody(request, REQUEST_BODY_LIMITS.integrationWebhook);
  if (body.tooLarge) return payloadTooLargeResponse();
  const signature = request.headers.get('x-notion-signature');
  let raw: unknown;
  try {
    raw = JSON.parse(body.text);
  } catch {
    return new Response(null, { status: 400 });
  }
  const challenge = z
    .strictObject({
      verification_token: z
        .string()
        .min(1)
        .max(512)
        .regex(/^[!-~]+$/),
    })
    .safeParse(raw);
  if (challenge.success) {
    const token = challenge.data.verification_token;
    if (signature && !verifyNotionSignature(body.text, signature, token))
      return new Response(null, { status: 401 });
    return new Response(null, { status: (await receiveNotionVerification(token)) ? 204 : 401 });
  }
  if (!signature) return new Response(null, { status: 401 });
  const secret = getEnv().NOTION_WEBHOOK_VERIFICATION_TOKEN;
  if (!secret) return new Response(null, { status: 503 });
  if (!verifyNotionSignature(body.text, signature, secret))
    return new Response(null, { status: 401 });
  const hint = notionWebhookHint(raw);
  if (!hint) return new Response(null, { status: 204 });
  const targets = await notionWebhookRecipients(db, hint);
  const { deliveryId } = await recordWebhookDeliveryTargets(db, {
    provider: 'notion',
    eventType: hint.type,
    externalDeliveryId: hint.id,
    dedupKey: hint.id,
    resourceKind: hint.target.resourceType,
    externalResourceId: hint.target.externalId,
    payload: hint.target,
    targets,
  });
  if (deliveryId) {
    try {
      await (await requireRedisQueue()).enqueueWebhookDeliveryJob({ deliveryId });
    } catch (error) {
      reportCaughtError(error, { surface: 'background', operation: 'notion_enqueue_webhook' });
      return new Response(null, { status: 503 });
    }
  }
  return new Response(null, { status: 204 });
}
