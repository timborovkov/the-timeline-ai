import { expect } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

import { resetEnvForTests } from '#src/env.js';
import { createRecallProvider, listRecallBotsForCanary } from '#src/meeting-bots/recall.js';
const ENV_BACKUP = { ...process.env };

beforeEach(() => {
  process.env.AUTH_SECRET = 'test-secret-test-secret';
  process.env.DATABASE_URL = 'postgres://x';
  process.env.RECALL_API_KEY = 'test-token';
  process.env.RECALL_BASE_URL = 'https://api.recall.test/v1';
  process.env.RECALL_BOT_DISPLAY_NAME = 'Timeline';
  resetEnvForTests();
});

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  resetEnvForTests();
});

function makeFetcher(responder: (input: { url: string; init: RequestInit }) => Response) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher: (
    ...args: Parameters<typeof globalThis.fetch>
  ) => ReturnType<typeof globalThis.fetch> = (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init: init ?? {} });
    return Promise.resolve(responder({ url, init: init ?? {} }));
  };
  return { fetcher, calls };
}

describe('createRecallProvider', () => {
  it('uses the latest lifecycle change and bounds the status request', async () => {
    const { fetcher, calls } = makeFetcher(() =>
      Response.json({
        status_changes: [
          { code: 'joining_call', created_at: '2026-11-29T10:00:00Z' },
          { code: 'done', created_at: '2026-11-29T10:30:00Z' },
        ],
      }),
    );
    await expect(createRecallProvider({ fetcher }).getStatus('bot-1')).resolves.toMatchObject({
      status: 'completed',
      rawStatus: 'done',
    });
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    expect(calls[0]?.init.redirect).toBe('error');
  });

  it('does not report a missing bot as active', async () => {
    const { fetcher } = makeFetcher(() => new Response(null, { status: 404 }));
    await expect(createRecallProvider({ fetcher }).getStatus('missing')).rejects.toThrow(
      'HTTP 404',
    );
  });
  it('listRecallBotsForCanary calls the future bot list endpoint without creating a bot', async () => {
    const { fetcher, calls } = makeFetcher(() => Response.json({ results: [{ id: 'bot-1' }] }));

    await expect(
      listRecallBotsForCanary({
        fetcher,
        joinAtAfter: new Date('2026-07-02T12:00:00.000Z'),
      }),
    ).resolves.toEqual({ returnedCount: 1 });

    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('no call');
    expect(call.url).toBe(
      'https://api.recall.test/v1/bot/?join_at_after=2026-07-02T12%3A00%3A00.000Z&limit=1',
    );
    expect(call.init.method).toBe('GET');
    expect(call.init.body).toBeUndefined();
    expect(call.init.headers).toMatchObject({
      Authorization: 'Token test-token',
      accept: 'application/json',
    });
  });

  it('listRecallBotsForCanary throws provider errors with status context', async () => {
    const { fetcher } = makeFetcher(() =>
      Response.json({ error: 'invalid token' }, { status: 401 }),
    );

    await expect(listRecallBotsForCanary({ fetcher })).rejects.toThrow(
      'Recall GET /bot/ failed with HTTP 401',
    );
  });

  it('joinMeeting posts the accuracy-first one-hour silent config without internal metadata', async () => {
    const { fetcher, calls } = makeFetcher(() =>
      Response.json({ id: 'bot-123', meeting_url: { meeting_id: 'provider-meeting' } }),
    );
    const provider = createRecallProvider({ fetcher });
    const result = await provider.joinMeeting({
      meetingId: 'm-1',
      teamId: 't-1',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      platform: 'meet',
      botName: "Acme's thetimeline.cc bot",
      transcriptWebhookUrl: 'https://example.com/webhook',
      maxRecordingDurationSeconds: 3600,
    });
    expect(result).toEqual({ botId: 'bot-123' });
    expect(calls).toHaveLength(1);
    const call = calls[0];
    if (!call) throw new Error('no call');
    expect(call.url).toBe('https://api.recall.test/v1/bot/');
    expect(call.init.method).toBe('POST');
    const headers = call.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Token test-token');
    const body = JSON.parse(call.init.body as string) as Record<string, unknown>;
    expect(body.meeting_url).toBe('https://meet.google.com/abc-defg-hij');
    expect(body.bot_name).toBe("Acme's thetimeline.cc bot");
    expect(body.automatic_leave).toMatchObject({
      waiting_room_timeout: 550,
      noone_joined_timeout: 550,
      everyone_left_timeout: { timeout: 2, activate_after: 1 },
      recording_permission_denied_timeout: 30,
      in_call_recording_timeout: 3600,
    });
    expect(body.metadata).toBeUndefined();
    expect(body.realtime_endpoints).toBeUndefined();
    expect(body.recording_config).toMatchObject({
      retention: { type: 'timed', hours: 1 },
      realtime_endpoints: [
        {
          type: 'webhook',
          url: 'https://example.com/webhook',
          events: ['transcript.data'],
        },
      ],
      transcript: {
        provider: {
          recallai_streaming: {
            mode: 'prioritize_accuracy',
            language_code: 'auto',
          },
        },
      },
    });
    expect(body.output_media).toBeUndefined();
  });

  it('never exposes a failed Create Bot response body through the thrown error', async () => {
    const privateResponse = {
      error: 'invalid meeting',
      meeting_url: 'https://meet.google.com/private-customer-call',
      echoed_secret: 'do-not-persist',
    };
    const { fetcher } = makeFetcher(() => Response.json(privateResponse, { status: 422 }));
    const provider = createRecallProvider({ fetcher });

    const promise = provider.joinMeeting({
      meetingId: 'm-private',
      teamId: 't-private',
      meetingUrl: 'https://meet.google.com/private-customer-call',
      platform: 'meet',
      transcriptWebhookUrl: 'https://example.com/webhook',
    });

    await expect(promise).rejects.toThrow('Recall POST /bot/ failed with HTTP 422');
    await expect(promise).rejects.not.toThrow('private-customer-call');
    await expect(promise).rejects.not.toThrow('do-not-persist');
  });

  it('joinMeeting uses configured timed retention for multilingual meetings', async () => {
    process.env.RECALL_RETENTION = '24';
    resetEnvForTests();
    const { fetcher, calls } = makeFetcher(() => Response.json({ id: 'bot-123' }));
    const provider = createRecallProvider({ fetcher });
    await provider.joinMeeting({
      meetingId: 'm-1',
      teamId: 't-1',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      platform: 'meet',
      transcriptWebhookUrl: 'https://example.com/webhook',
    });

    const call = calls[0];
    if (!call) throw new Error('no call');
    const body = JSON.parse(call.init.body as string) as Record<string, unknown>;
    expect(body.recording_config).toMatchObject({
      retention: { type: 'timed', hours: 24 },
      transcript: {
        provider: {
          recallai_streaming: {
            language_code: 'auto',
            mode: 'prioritize_accuracy',
          },
        },
      },
    });
  });

  it('joinMeeting supports forever retention when explicitly configured', async () => {
    process.env.RECALL_RETENTION = 'forever';
    resetEnvForTests();
    const { fetcher, calls } = makeFetcher(() => Response.json({ id: 'bot-123' }));
    const provider = createRecallProvider({ fetcher });
    await provider.joinMeeting({
      meetingId: 'm-1',
      teamId: 't-1',
      meetingUrl: 'https://meet.google.com/abc-defg-hij',
      platform: 'meet',
      transcriptWebhookUrl: 'https://example.com/webhook',
    });

    const call = calls[0];
    if (!call) throw new Error('no call');
    const body = JSON.parse(call.init.body as string) as Record<string, unknown>;
    expect(body.recording_config).toMatchObject({
      retention: { type: 'forever' },
    });
  });

  it.each(['tomorrow-ish', '0', 'zero', 'none', 'null'])(
    'constructor rejects invalid RECALL_RETENTION value %s',
    (value) => {
      process.env.RECALL_RETENTION = value;
      resetEnvForTests();
      expect(() => createRecallProvider()).toThrow(/RECALL_RETENTION/);
    },
  );

  it('joinMeeting throws on non-2xx', async () => {
    const { fetcher } = makeFetcher(() => new Response('boom', { status: 500, statusText: 'err' }));
    const provider = createRecallProvider({ fetcher });
    await expect(
      provider.joinMeeting({
        meetingId: 'm',
        teamId: 't',
        meetingUrl: 'https://zoom.us/j/1',
        platform: 'zoom',
        transcriptWebhookUrl: 'https://x',
      }),
    ).rejects.toThrow(/Recall POST.*500/);
  });

  it('leaveMeeting tolerates 404 (idempotent re-leave)', async () => {
    const { fetcher } = makeFetcher(() => new Response(null, { status: 404 }));
    const provider = createRecallProvider({ fetcher });
    await expect(provider.leaveMeeting('bot-x')).resolves.toBeUndefined();
  });

  it('getStatus maps lifecycle codes to our enum', async () => {
    const { fetcher } = makeFetcher(() =>
      Response.json({
        id: 'bot-1',
        status: { code: 'in_call_recording', created_at: '2026-05-25T10:00:00Z' },
        status_changes: [{ code: 'in_call_recording', created_at: '2026-05-25T10:00:05Z' }],
      }),
    );
    const provider = createRecallProvider({ fetcher });
    const status = await provider.getStatus('bot-1');
    expect(status.status).toBe('active');
    expect(status.rawStatus).toBe('in_call_recording');
    expect(status.startedAt).toBeInstanceOf(Date);
  });

  it('constructor throws when RECALL_API_KEY is missing', () => {
    delete process.env.RECALL_API_KEY;
    resetEnvForTests();
    expect(() => createRecallProvider()).toThrow(/RECALL_API_KEY/);
  });
});
