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
  const secret = getEnv().NOTION_WEBHOOK_VERIFICATION_TOKEN;
  if (signature && (!secret || !verifyNotionSignature(body.text, signature, secret)))
    return new Response(null, { status: secret ? 401 : 503 });
  let raw: unknown;
  try {
    raw = JSON.parse(body.text);
  } catch {
    return new Response(null, { status: 400 });
  }
  if (!signature) {
    const challenge = z
      .object({ verification_token: z.string().min(1).max(512) })
      .strict()
      .safeParse(raw);
    if (!challenge.success || !(await receiveNotionVerification(challenge.data.verification_token)))
      return new Response(null, { status: 401 });
    return new Response(null, { status: 204 });
  }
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
