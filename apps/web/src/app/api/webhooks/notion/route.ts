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
  // Temporary Notion subscription diagnostics. Remove after the live handshake is confirmed.
  function traceSetup(status: number, reason: string) {
    const headers = Object.fromEntries(
      Array.from(request.headers, ([key, value]) => [
        key,
        ['content-type', 'content-length', 'user-agent', 'notion-version'].includes(key)
          ? value
          : '[redacted]',
      ]),
    );
    const fields = Object.create(null) as Record<string, string>;
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [key, value] of Object.entries(raw as Record<string, unknown>).slice(0, 40)) {
        if (key === 'type' && typeof value === 'string' && /^[a-z_.]{1,64}$/.test(value))
          fields[key] = value;
        else if (typeof value === 'string')
          fields[key] = `[redacted string, ${value.length} chars]`;
        else fields[key] = Array.isArray(value) ? '[array]' : `[${typeof value}]`;
      }
    }
    console.warn(
      '[notion-webhook:setup]',
      JSON.stringify({
        status,
        reason,
        body: fields,
        headers,
        signatureHasExpectedFormat:
          signature === null ? null : /^sha256=[0-9a-f]{64}$/.test(signature),
      }),
    );
    return new Response(null, { status });
  }
  try {
    raw = JSON.parse(body.text);
  } catch {
    return traceSetup(400, 'invalid_json');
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
      return traceSetup(401, 'challenge_signature_mismatch');
    if (!(await receiveNotionVerification(token)))
      return traceSetup(401, 'no_active_verification_listener');
    return traceSetup(204, 'challenge_delivered_to_terminal');
  }
  if (!signature) return traceSetup(401, 'unrecognized_unsigned_body');
  const secret = getEnv().NOTION_WEBHOOK_VERIFICATION_TOKEN;
  if (!secret) return traceSetup(503, 'unrecognized_challenge_and_no_configured_signing_key');
  if (!verifyNotionSignature(body.text, signature, secret))
    return traceSetup(401, 'event_signature_mismatch');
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
