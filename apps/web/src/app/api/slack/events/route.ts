import * as email from '@timeline/shared/email';
import { getEnv } from '@timeline/shared/env';
import { acceptSignedSlackNativeEvent } from '@timeline/shared/integrations';
import { childLogger } from '@timeline/shared/logger';
import { enqueueWebhookDeliveryJob } from '@timeline/shared/queue';
import * as rateLimit from '@timeline/shared/rate-limit';
import * as slack from '@timeline/shared/slack';

import { db } from '@/lib/db';
import {
  payloadTooLargeResponse,
  readCappedTextBody,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';
import { reportCaughtError, reportHandledEvent } from '@/lib/sentry-report';
import { rateLimitedResponse } from '@/lib/webhook-delivery';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = childLogger('web:api:slack:events');

export async function POST(req: Request): Promise<Response> {
  const env = getEnv();
  if (!env.SLACK_SIGNING_SECRET) {
    reportHandledEvent({
      message: 'slack_events_webhook_disabled',
      surface: 'api',
      operation: 'slack_events_config',
      level: 'warning',
      tags: { reason: 'webhook_disabled' },
    });
    return Response.json({ ok: false, reason: 'webhook_disabled' }, { status: 503 });
  }
  const clientIp = email.clientIpFromHeaders(req.headers);
  const ipLimit = await rateLimit.checkRateLimit({
    key: rateLimit.rateLimitKey('slack', 'events_ip', clientIp),
    ...rateLimit.RATE_LIMITS.slackWebhookIp,
  });
  if (!ipLimit.ok) {
    log.warn({ clientIp, retryAfterMs: ipLimit.retryAfterMs }, 'slack_events_ip_rate_limited');
    return rateLimitedResponse(ipLimit.retryAfterMs);
  }

  const bodyResult = await readCappedTextBody(req, REQUEST_BODY_LIMITS.integrationWebhook);
  if (bodyResult.tooLarge) return payloadTooLargeResponse();
  const body = bodyResult.text;
  const verified = slack.verifySlackSignature({
    signingSecret: env.SLACK_SIGNING_SECRET,
    timestamp: req.headers.get('x-slack-request-timestamp'),
    signature: req.headers.get('x-slack-signature'),
    body,
  });
  if (!verified) {
    reportHandledEvent({
      message: 'slack_events_signature_failed',
      surface: 'api',
      operation: 'slack_events_verify',
      level: 'warning',
      tags: {
        reason: 'forbidden',
        has_timestamp: req.headers.has('x-slack-request-timestamp'),
        has_signature: req.headers.has('x-slack-signature'),
      },
    });
    return Response.json({ ok: false, reason: 'forbidden' }, { status: 401 });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    reportHandledEvent({
      message: 'slack_events_invalid_json',
      surface: 'api',
      operation: 'slack_events_parse',
      level: 'warning',
      tags: { reason: 'invalid_json' },
    });
    return Response.json({ ok: false, reason: 'invalid_json' }, { status: 200 });
  }

  try {
    const deliveryId = await acceptSignedSlackNativeEvent(db, payload);
    if (deliveryId) await enqueueWebhookDeliveryJob({ deliveryId });
  } catch (err) {
    reportCaughtError(err, { surface: 'background', operation: 'slack_native_delivery' });
    return Response.json({ ok: false, reason: 'delivery_deferred' }, { status: 503 });
  }

  const actor = extractSlackActor(payload);
  if (actor) {
    const actorLimit = await rateLimit.checkRateLimit({
      key: rateLimit.rateLimitKey('slack', 'events_actor', actor.teamId, actor.userId),
      ...rateLimit.RATE_LIMITS.slackWebhookActor,
    });
    if (!actorLimit.ok) {
      log.warn({ actor, retryAfterMs: actorLimit.retryAfterMs }, 'slack_events_actor_rate_limited');
      return rateLimitedResponse(actorLimit.retryAfterMs);
    }
  }

  if (isSlackUrlVerification(payload)) {
    try {
      const result = await slack.handleSlackEnvelope({ db }, payload);
      if (result.challenge) {
        return Response.json({ challenge: result.challenge }, { status: 200 });
      }
    } catch (err) {
      log.error({ err }, 'slack url verification failed');
      reportCaughtError(err, { surface: 'api', operation: 'slack_url_verification' });
      return Response.json({ ok: false, reason: 'url_verification_failed' }, { status: 200 });
    }
    reportHandledEvent({
      message: 'slack_events_invalid_challenge',
      surface: 'api',
      operation: 'slack_url_verification',
      level: 'warning',
      tags: { reason: 'invalid_challenge' },
    });
    return Response.json({ ok: false, reason: 'invalid_challenge' }, { status: 200 });
  }

  try {
    await slack.enqueueSlackInbound(payload);
  } catch (err) {
    reportCaughtError(err, { surface: 'background', operation: 'slack_event_admission' });
    return Response.json({ ok: false, reason: 'delivery_deferred' }, { status: 503 });
  }
  return Response.json({ ok: true }, { status: 200 });
}

function isSlackUrlVerification(payload: unknown): boolean {
  return Boolean(
    payload &&
    typeof payload === 'object' &&
    (payload as Record<string, unknown>).type === 'url_verification',
  );
}

function extractSlackActor(payload: unknown): { teamId: string; userId: string } | null {
  if (!payload || typeof payload !== 'object') return null;
  const root = payload as Record<string, unknown>;
  const teamId = typeof root.team_id === 'string' ? root.team_id : null;
  const event = root.event && typeof root.event === 'object' ? root.event : null;
  const userId =
    event && typeof (event as Record<string, unknown>).user === 'string'
      ? ((event as Record<string, unknown>).user as string)
      : null;
  return teamId && userId ? { teamId, userId } : null;
}
