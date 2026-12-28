import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

const ENV_BACKUP = { ...process.env };

const fakes = vi.hoisted(() => ({
  handleSlackEnvelope: vi.fn(),
  enqueueSlackInbound: vi.fn(),
  acceptSignedSlackNativeEvent: vi.fn().mockResolvedValue(null),
  enqueueWebhookDeliveryJob: vi.fn().mockResolvedValue(undefined),
  reportCaughtError: vi.fn(),
  reportHandledEvent: vi.fn(),
  extract: { enqueueExtract: vi.fn() },
  embed: { enqueueEmbed: vi.fn() },
  suggestions: { enqueueSuggestion: vi.fn() },
}));

await vi.mock(
  import.meta.resolve('@timeline/shared/integrations'),
  () => ({ acceptSignedSlackNativeEvent: fakes.acceptSignedSlackNativeEvent }),
  () => import('@timeline/shared/integrations'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/queue'),
  async () => ({
    ...(await import('@timeline/shared/queue')),
    enqueueWebhookDeliveryJob: fakes.enqueueWebhookDeliveryJob,
  }),
  () => import('@timeline/shared/queue'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({
    reportCaughtError: fakes.reportCaughtError,
    reportHandledEvent: fakes.reportHandledEvent,
  }),
  () => import('@/lib/sentry-report'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/logger'),
  () => ({
    childLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
  }),
  () => import('@timeline/shared/logger'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/email'),
  async () => {
    const actual = await import('@timeline/shared/email');
    return { ...actual, clientIpFromHeaders: () => null };
  },
  () => import('@timeline/shared/email'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/rate-limit'),
  async () => {
    const actual = await import('@timeline/shared/rate-limit');
    return {
      ...actual,
      checkRateLimit: vi.fn().mockResolvedValue({ ok: true }),
    };
  },
  () => import('@timeline/shared/rate-limit'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/slack'),
  async () => {
    const actual = await import('@timeline/shared/slack');
    return {
      ...actual,
      handleSlackEnvelope: fakes.handleSlackEnvelope,
      enqueueSlackInbound: fakes.enqueueSlackInbound,
    };
  },
  () => import('@timeline/shared/slack'),
);

const { createHmac } = await import('node:crypto');
const { resetEnvForTests } = await import('@timeline/shared/env');
const checkRateLimitMock = (await import('@timeline/shared/rate-limit'))
  .checkRateLimit as unknown as ReturnType<typeof vi.fn>;

const { POST } = await import('./route.js');

function slackRequest(payload: unknown, signature = true): Request {
  const body = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const digest = createHmac('sha256', 'slack-secret').update(`v0:${ts}:${body}`).digest('hex');
  return new Request('https://timeline.test/api/slack/events', {
    method: 'POST',
    headers: {
      'x-slack-request-timestamp': ts,
      'x-slack-signature': signature ? `v0=${digest}` : 'v0=bad',
    },
    body,
  });
}

beforeEach(() => {
  process.env.SLACK_SIGNING_SECRET = 'slack-secret';
  resetEnvForTests();
  fakes.handleSlackEnvelope.mockResolvedValue({ ok: true });
  fakes.enqueueSlackInbound.mockResolvedValue(undefined);
  vi.clearAllMocks();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

describe('POST /api/slack/events', () => {
  it('returns 503 when Slack events are disabled and 401 for bad signatures', async () => {
    delete process.env.SLACK_SIGNING_SECRET;
    resetEnvForTests();
    const disabled = await POST(slackRequest({ type: 'event_callback' }));
    expect(disabled.status).toBe(503);

    process.env.SLACK_SIGNING_SECRET = 'slack-secret';
    resetEnvForTests();
    const forbidden = await POST(slackRequest({ type: 'event_callback' }, false));
    expect(forbidden.status).toBe(401);
    expect(fakes.handleSlackEnvelope).not.toHaveBeenCalled();
  });

  it('responds to URL verification challenges through the Slack envelope handler', async () => {
    fakes.handleSlackEnvelope.mockResolvedValueOnce({ challenge: 'challenge-token' });

    const response = await POST(
      slackRequest({ type: 'url_verification', challenge: 'challenge-token' }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ challenge: 'challenge-token' });
    expect(fakes.handleSlackEnvelope).toHaveBeenCalledWith(
      { db: {} },
      expect.objectContaining({ type: 'url_verification' }),
    );
  });

  it('reports URL verification handler exceptions without also reporting invalid challenges', async () => {
    const err = new Error('database down');
    fakes.handleSlackEnvelope.mockRejectedValueOnce(err);

    const response = await POST(
      slackRequest({ type: 'url_verification', challenge: 'challenge-token' }),
    );

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      ok: false,
      reason: 'url_verification_failed',
    });
    expect(fakes.reportCaughtError).toHaveBeenCalledWith(err, {
      surface: 'api',
      operation: 'slack_url_verification',
    });
    expect(fakes.reportHandledEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ message: 'slack_events_invalid_challenge' }),
    );
  });

  it('requests redelivery when a direct message cannot reach its durable queue', async () => {
    fakes.enqueueSlackInbound.mockRejectedValueOnce(new Error('queue unavailable'));
    const response = await POST(
      slackRequest({
        type: 'event_callback',
        team_id: 'T_SLACK',
        api_app_id: 'A_SLACK',
        event_id: 'EvRetry',
        event: {
          type: 'message',
          channel_type: 'im',
          channel: 'D_SLACK',
          user: 'U_SLACK',
          text: 'Question',
        },
      }),
    );
    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toMatchObject({ reason: 'delivery_deferred' });
  });

  it('awaits durable admission without dispatching channel work in the web process', async () => {
    let accept!: () => void;
    fakes.enqueueSlackInbound.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          accept = resolve;
        }),
    );
    let settled = false;
    const response = POST(
      slackRequest({
        type: 'event_callback',
        team_id: 'T_SLACK',
        event_id: 'EvText',
        event: { type: 'message', user: 'U_SLACK', channel: 'C_SLACK', ts: '1.0', text: 'Capture' },
      }),
    ).then((value) => {
      settled = true;
      return value;
    });
    await vi.waitFor(() => {
      expect(fakes.enqueueSlackInbound).toHaveBeenCalled();
    });
    expect(settled).toBe(false);
    expect(fakes.handleSlackEnvelope).not.toHaveBeenCalled();
    accept();
    expect((await response).status).toBe(200);
  });

  it('requests redelivery of events past the shared and per-user rates', async () => {
    const limited = { ok: false, retryAfterMs: 2_500 };
    for (const beforeLimit of [0, 1]) {
      if (beforeLimit) checkRateLimitMock.mockResolvedValueOnce({ ok: true });
      checkRateLimitMock.mockResolvedValueOnce(limited);
      const response = await POST(
        slackRequest({
          type: 'event_callback',
          team_id: 'T_SLACK',
          event_id: 'EvBusy',
          event: { type: 'message', user: 'U_SLACK' },
        }),
      );
      expect(response.status).toBe(429);
      expect(response.headers.get('retry-after')).toBe('3');
    }
    expect(fakes.enqueueSlackInbound).not.toHaveBeenCalled();
  });

  it('requests redelivery when a channel event cannot be queued', async () => {
    fakes.enqueueSlackInbound.mockRejectedValueOnce(new Error('queue unavailable'));
    const response = await POST(
      slackRequest({ type: 'event_callback', team_id: 'T_SLACK', event_id: 'EvChannel' }),
    );
    expect(response.status).toBe(503);
    expect(fakes.handleSlackEnvelope).not.toHaveBeenCalled();
  });
});

describe('payload size limit', () => {
  it('rejects an oversized event before signature verification', async () => {
    const response = await POST(
      new Request('http://test/webhook', {
        method: 'POST',
        headers: { 'content-length': String(1024 * 1024 + 1) },
        body: '{}',
      }),
    );
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ reason: 'payload_too_large' });
  });
});
