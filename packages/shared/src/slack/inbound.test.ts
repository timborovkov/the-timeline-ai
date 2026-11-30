import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

import { BillingAdmissionError } from '#src/billing/errors.js';
import { decryptJson, encryptJson, resetSecretsKeyCacheForTests } from '#src/crypto/secrets.js';
import { resetEnvForTests } from '#src/env.js';
import type { SlackInboundJobData } from '#src/queue/queues.js';
import type { SlackIngestDeps } from '#src/slack/dispatcher.js';

const add = vi.fn().mockResolvedValue(undefined);
const payloads = new Map<string, string>();
const redis = {
  set: vi.fn(
    (key: string, value: string, _expiry: string, _seconds: number, _condition: string) => {
      if (payloads.has(key)) return Promise.resolve(null);
      payloads.set(key, value);
      return Promise.resolve('OK');
    },
  ),
  get: vi.fn((key: string) => Promise.resolve(payloads.get(key) ?? null)),
  del: vi.fn((key: string) => Promise.resolve(Number(payloads.delete(key)))),
};
await vi.mock(
  import.meta.resolve('#src/redis/connection.js'),
  () => ({ getRedisConnection: () => redis }),
  () => import('#src/redis/connection.js'),
);
await vi.mock(
  import.meta.resolve('#src/queue/queues.js'),
  () => ({
    getSlackInboundQueue: () => ({ add }),
  }),
  () => import('#src/queue/queues.js'),
);
const { enqueueSlackInbound, enqueueSlackCommand, enqueueSlackInteraction, processSlackInbound } =
  await import('#src/slack/inbound.js');
const backup = { ...process.env };
const envelope = {
  type: 'event_callback',
  team_id: 'T_TEST',
  api_app_id: 'A_TEST',
  event_id: 'EvTest',
  event: { type: 'message', channel: 'C_TEST', ts: '1.0', text: 'Private synthetic message' },
};
const deps = { db: {} } as SlackIngestDeps;
function encrypted(acceptedAt = Date.now()): SlackInboundJobData {
  const value = encryptJson({ acceptedAt, action: { kind: 'event', envelope } });
  const body = {
    ciphertext: value.ciphertext.toString('base64'),
    iv: value.iv.toString('base64'),
    tag: value.tag.toString('base64'),
  };
  const eventKey = 'a'.repeat(64);
  payloads.set(`slack:inbound:payload:${eventKey}`, JSON.stringify(body));
  return { eventKey };
}
beforeEach(() => {
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
  add.mockReset().mockResolvedValue(undefined);
  vi.clearAllMocks();
  payloads.clear();
});
afterEach(() => {
  vi.useRealTimers();
  process.env = { ...backup };
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
});

describe('Slack durable admission', () => {
  it('bounds admission waits while keeping late provider retries deduplicated', async () => {
    vi.useFakeTimers();
    add.mockImplementationOnce(() => new Promise<void>(() => undefined));
    const pending = expect(enqueueSlackInbound(envelope)).rejects.toThrow(
      'slack_admission_unconfirmed',
    );
    await vi.advanceTimersByTimeAsync(2001);
    await pending;
    await enqueueSlackInbound(envelope);
    expect(add.mock.calls[0]?.[2]).toEqual(add.mock.calls[1]?.[2]);
  });
  it('queues commands with expiring reply credentials and no automatic retry', async () => {
    const command = {
      command: '/ask',
      text: 'Question',
      team_id: 'T_TEST',
      user_id: 'U_TEST',
      channel_id: 'C_TEST',
      trigger_id: 'trigger',
      response_url: 'https://hooks.slack.com/commands/synthetic-secret',
    };
    await enqueueSlackCommand(command);
    const data = add.mock.calls[0]?.[1] as SlackInboundJobData;
    expect(Object.keys(data)).toEqual(['eventKey']);
    expect(add.mock.calls[0]?.[2]).toMatchObject({ attempts: 1 });
    expect(redis.set).toHaveBeenCalledWith(
      expect.any(String),
      expect.not.stringContaining(command.response_url),
      'EX',
      1800,
      'NX',
    );
    let finish!: () => void;
    const dispatch = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    let complete = false;
    const processing = processSlackInbound(deps, data, { command: dispatch }).then(() => {
      complete = true;
    });
    await vi.waitFor(() => {
      expect(dispatch).toHaveBeenCalledWith(deps, command);
    });
    expect(complete).toBe(false);
    finish();
    await processing;
    expect(payloads.size).toBe(0);
  });
  it('queues supported button payloads and awaits the interaction handler', async () => {
    const interaction = {
      type: 'block_actions',
      team: { id: 'T_TEST' },
      user: { id: 'U_TEST' },
      actions: [{ action_id: 'timeline_join_confirm', value: 'confirmation' }],
    };
    await enqueueSlackInteraction(interaction);
    const dispatch = vi.fn().mockResolvedValue({ ok: true });
    await processSlackInbound(deps, add.mock.calls[0]?.[1] as SlackInboundJobData, {
      interaction: dispatch,
    });
    expect(dispatch).toHaveBeenCalledWith(deps, interaction);
    expect(add.mock.calls[0]?.[2]).toMatchObject({ attempts: 1 });
  });
  it('encrypts content and uses the same receipt for provider retries', async () => {
    await enqueueSlackInbound(envelope);
    await enqueueSlackInbound(envelope);
    const data = add.mock.calls[0]?.[1] as SlackInboundJobData;
    expect(Object.keys(data)).toEqual(['eventKey']);
    const body = JSON.parse(payloads.get(`slack:inbound:payload:${data.eventKey}`) ?? '{}') as {
      ciphertext: string;
      iv: string;
      tag: string;
    };
    expect(JSON.stringify(body)).not.toContain(envelope.event.text);
    expect(redis.set).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(String),
      'EX',
      86400,
      'NX',
    );
    expect(
      decryptJson({
        ciphertext: Buffer.from(body.ciphertext, 'base64'),
        iv: Buffer.from(body.iv, 'base64'),
        tag: Buffer.from(body.tag, 'base64'),
      }),
    ).toMatchObject({ action: { kind: 'event', envelope } });
    expect(add.mock.calls[0]?.[2]).toEqual(add.mock.calls[1]?.[2]);
    await enqueueSlackInbound({ ...envelope, team_id: 'T_OTHER' });
    expect(add.mock.calls[2]?.[2]).not.toEqual(add.mock.calls[0]?.[2]);
  });
  it('does not queue malformed or unsupported callbacks', async () => {
    await enqueueSlackInbound({ type: 'event_callback', event_id: 'broken' });
    await enqueueSlackInbound({ type: 'url_verification', challenge: 'challenge' });
    expect(add).not.toHaveBeenCalled();
  });
  it('propagates failed admission so the HTTP route can request redelivery', async () => {
    add.mockRejectedValueOnce(new Error('redis unavailable'));
    await expect(enqueueSlackInbound(envelope)).rejects.toThrow('redis unavailable');
  });
  it('dispatches the authenticated envelope, and fails retryable processing without leaking content', async () => {
    const dispatch = vi.fn().mockResolvedValue({ ok: false, retryable: true });
    await expect(processSlackInbound(deps, encrypted(), { event: dispatch })).rejects.toThrow(
      'slack_inbound_dispatch_failed',
    );
    expect(dispatch).toHaveBeenCalledWith(deps, envelope);
    dispatch.mockRejectedValueOnce(new Error('provider secret content'));
    await expect(processSlackInbound(deps, encrypted(), { event: dispatch })).rejects.toThrow(
      'slack_inbound_dispatch_failed',
    );
  });
  it('drops expired work and rejects tampering before dispatch', async () => {
    const dispatch = vi.fn();
    await processSlackInbound(deps, encrypted(Date.now() - 25 * 3600 * 1000), { event: dispatch });
    const data = encrypted();
    payloads.set(`slack:inbound:payload:${data.eventKey}`, '{}');
    await expect(processSlackInbound(deps, data, { event: dispatch })).rejects.toThrow(
      'slack_inbound_invalid_payload',
    );
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('ignores an expired Redis payload even while the job receipt still exists', async () => {
    const data = encrypted();
    payloads.clear();
    const dispatch = vi.fn();
    await processSlackInbound(deps, data, { event: dispatch });
    expect(dispatch).not.toHaveBeenCalled();
  });
  it('clears successful content without replaying if cleanup fails', async () => {
    const data = encrypted();
    const dispatch = vi.fn().mockResolvedValue({ ok: true });
    await processSlackInbound(deps, data, { event: dispatch });
    expect(payloads.size).toBe(0);
    redis.del.mockRejectedValueOnce(new Error('redis unavailable'));
    await processSlackInbound(deps, encrypted(), { event: dispatch });
    expect(dispatch).toHaveBeenCalledTimes(2);
  });
  it('acknowledges denied usage but retries temporarily busy billing admission', async () => {
    const dispatch = vi
      .fn()
      .mockRejectedValueOnce(new BillingAdmissionError('usage_limit_reached'));
    await processSlackInbound(deps, encrypted(), { event: dispatch });
    dispatch.mockRejectedValueOnce(new BillingAdmissionError('costly_worker_busy'));
    await expect(processSlackInbound(deps, encrypted(), { event: dispatch })).rejects.toThrow(
      'slack_inbound_dispatch_failed',
    );
  });
});
