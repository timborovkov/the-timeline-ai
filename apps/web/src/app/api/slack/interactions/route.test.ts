import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
const ENV_BACKUP = { ...process.env };
const enqueue = vi.fn().mockResolvedValue(undefined);
const verify = vi.fn().mockReturnValue(true);

await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({ reportCaughtError: vi.fn() }),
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
  () => ({ clientIpFromHeaders: () => '203.0.113.10' }),
  () => import('@timeline/shared/email'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/rate-limit'),
  () => ({
    RATE_LIMITS: { slackWebhookIp: { capacity: 1, refillPerSecond: 1 } },
    rateLimitKey: (...parts: string[]) => parts.join(':'),
    checkRateLimit: () => Promise.resolve({ ok: true }),
  }),
  () => import('@timeline/shared/rate-limit'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/slack'),
  () => ({
    verifySlackSignature: verify,
    enqueueSlackInteraction: enqueue,
  }),
  () => import('@timeline/shared/slack'),
);

const { resetEnvForTests } = await import('@timeline/shared/env');

const { POST } = await import('./route.js');

beforeEach(() => {
  enqueue.mockReset().mockResolvedValue(undefined);
  verify.mockReset().mockReturnValue(true);
  process.env.SLACK_SIGNING_SECRET = 'slack-signing-secret';
  resetEnvForTests();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

/** Slack interaction payloads must be bounded before signature verification. */
describe('POST /api/slack/interactions', () => {
  it('acknowledges buttons only after durable admission and reports failure', async () => {
    const payload = {
      type: 'block_actions',
      team: { id: 'T_TEST' },
      user: { id: 'U_TEST' },
      actions: [{ action_id: 'timeline_join_confirm', value: 'confirmation' }],
    };
    const request = () =>
      new Request('http://test/api/slack/interactions', {
        method: 'POST',
        body: new URLSearchParams({ payload: JSON.stringify(payload) }),
      });
    let release!: () => void;
    enqueue.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    let settled = false;
    const response = POST(request()).then((value) => {
      settled = true;
      return value;
    });
    await vi.waitFor(() => {
      expect(enqueue).toHaveBeenCalledWith(payload);
    });
    expect(settled).toBe(false);
    release();
    expect((await response).status).toBe(200);
    enqueue.mockRejectedValueOnce(new Error('queue unavailable'));
    expect((await POST(request())).status).toBe(503);
  });
  it('rejects an oversized interaction before signature verification', async () => {
    const response = await POST(
      new Request('http://test/api/slack/interactions', {
        method: 'POST',
        headers: { 'content-length': String(256 * 1024 + 1) },
        body: '{}',
      }),
    );
    expect(response.status).toBe(413);
    await expect(response.json()).resolves.toMatchObject({ reason: 'payload_too_large' });
  });
});
