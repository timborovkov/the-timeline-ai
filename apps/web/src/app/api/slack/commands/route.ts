import { redactConversationError } from '@timeline/shared/conversation-surfaces';
import * as email from '@timeline/shared/email';
import { getEnv } from '@timeline/shared/env';
import { childLogger } from '@timeline/shared/logger';
import * as rateLimit from '@timeline/shared/rate-limit';
import * as slack from '@timeline/shared/slack';

import {
  payloadTooLargeResponse,
  readCappedTextBody,
  REQUEST_BODY_LIMITS,
} from '@/lib/request-body';
import { reportCaughtError } from '@/lib/sentry-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = childLogger('web:api:slack:commands');

function reportDispatchFailure(err: unknown): void {
  const safeError = redactConversationError(err);
  log.error({ err: safeError }, 'slack slash command failed');
  reportCaughtError(safeError, {
    surface: 'background',
    operation: 'slack_slash_command',
  });
}

export async function POST(req: Request): Promise<Response> {
  const env = getEnv();
  if (!env.SLACK_SIGNING_SECRET) {
    return Response.json({ text: 'Slack is not configured.' }, { status: 200 });
  }
  const clientIp = email.clientIpFromHeaders(req.headers);
  const ipLimit = await rateLimit.checkRateLimit({
    key: rateLimit.rateLimitKey('slack', 'commands_ip', clientIp),
    ...rateLimit.RATE_LIMITS.slackWebhookIp,
  });
  if (!ipLimit.ok) {
    log.warn({ clientIp, retryAfterMs: ipLimit.retryAfterMs }, 'slack_commands_ip_rate_limited');
    return Response.json({ response_type: 'ephemeral', text: 'Timeline is busy. Try again soon.' });
  }

  const bodyResult = await readCappedTextBody(req, REQUEST_BODY_LIMITS.slackCommand);
  if (bodyResult.tooLarge) return payloadTooLargeResponse();
  const body = bodyResult.text;
  const verified = slack.verifySlackSignature({
    signingSecret: env.SLACK_SIGNING_SECRET,
    timestamp: req.headers.get('x-slack-request-timestamp'),
    signature: req.headers.get('x-slack-signature'),
    body,
  });
  if (!verified) return Response.json({ ok: false }, { status: 401 });
  const form = new URLSearchParams(body);
  const input = {
    command: form.get('command') ?? '',
    text: form.get('text') ?? '',
    user_id: form.get('user_id') ?? '',
    team_id: form.get('team_id') ?? '',
    channel_id: form.get('channel_id') ?? '',
    response_url: form.get('response_url') ?? '',
    trigger_id: form.get('trigger_id') ?? undefined,
  };
  if (input.command !== '/ask' && input.command !== '/timeline') {
    return Response.json({
      response_type: 'ephemeral',
      text: 'Timeline only handles /ask and /timeline from Slack.',
    });
  }
  const userLimit = await rateLimit.checkRateLimit({
    key: rateLimit.rateLimitKey(
      'slack',
      input.command === '/ask' ? 'ask' : 'timeline',
      input.team_id,
      input.user_id,
    ),
    ...rateLimit.RATE_LIMITS.slackAsk,
  });
  if (!userLimit.ok) {
    return Response.json({
      response_type: 'ephemeral',
      text: 'Timeline is rate-limiting Slack commands for a moment. Try again soon.',
    });
  }

  try {
    await slack.enqueueSlackCommand(input);
  } catch (error) {
    reportDispatchFailure(error);
    // Slack displays command error messages only on HTTP 200. Admission may
    // still complete after a timeout, so a generic delivery-failed prompt is unsafe.
    return Response.json(
      {
        response_type: 'ephemeral',
        text: 'Timeline could not confirm this command. Check for a reply before trying again.',
      },
      { status: 200 },
    );
  }
  return Response.json(
    {
      response_type: 'ephemeral',
      text: input.command === '/ask' ? 'Asking Timeline…' : 'Working on it…',
    },
    { status: 200 },
  );
}
