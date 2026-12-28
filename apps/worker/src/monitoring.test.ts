import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
const init = vi.fn();
const setTag = vi.fn();
const setScopeTag = vi.fn();
const setScopeContext = vi.fn();
const captureException = vi.fn();
const addBreadcrumb = vi.fn();
const flush = vi.fn();
const endSpan = vi.fn();
const startInactiveSpan = vi.fn(() => ({ end: endSpan }));
const withScope = vi.fn(
  (fn: (scope: { setTag: typeof setScopeTag; setContext: typeof setScopeContext }) => void) => {
    fn({ setTag: setScopeTag, setContext: setScopeContext });
  },
);
class MockUnrecoverableError extends Error {}

interface WorkerBeforeSendEvent {
  request?: {
    url?: string;
    cookies?: Record<string, string>;
    headers?: Record<string, string>;
  };
  breadcrumbs?: {
    message?: string;
    data?: Record<string, unknown>;
  }[];
  contexts?: {
    runtime?: { name?: string; version?: string };
  };
}

interface WorkerBreadcrumb {
  message?: string;
  data?: Record<string, unknown>;
}

interface WorkerSentryInitOptions {
  tracesSampler?: (context: {
    attributes: Record<string, unknown>;
    inheritOrSampleWith: (rate: number) => number;
  }) => number;
  beforeSend?: (event: WorkerBeforeSendEvent) => WorkerBeforeSendEvent;
  beforeSendSpan?: (span: { name?: string; attributes?: Record<string, unknown> }) => {
    name?: string;
    attributes?: Record<string, unknown>;
  };
  beforeBreadcrumb?: (breadcrumb: WorkerBreadcrumb) => WorkerBreadcrumb;
}

await vi.mock(
  import.meta.resolve('@sentry/node'),
  () => ({
    init,
    setTag,
    withScope,
    captureException,
    addBreadcrumb,
    flush,
    startInactiveSpan,
  }),
  () => import('@sentry/node'),
);

await vi.mock(
  import.meta.resolve('bullmq'),
  () => ({
    UnrecoverableError: MockUnrecoverableError,
  }),
  () => import('bullmq'),
);

const { RESTRICTED_SENTRY_DATA_COLLECTION } =
  await import('@timeline/shared/monitoring/sentry-scrub');

const ENV_BACKUP = { ...process.env };

afterEach(() => {
  process.env = { ...ENV_BACKUP };
  vi.clearAllMocks();
});

describe('worker Sentry monitoring', () => {
  it('skips init without DSN', async () => {
    delete process.env.SENTRY_DSN;
    const monitoring = await import('#src/monitoring.js');

    expect(monitoring.initWorkerSentry()).toBe(false);
    expect(init).not.toHaveBeenCalled();
  });

  it('parses invalid sample rates as zero', async () => {
    const monitoring = await import('#src/monitoring.js');
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    process.env.SENTRY_TRACES_SAMPLE_RATE = 'invalid';
    monitoring.initWorkerSentry();
    expect(init).toHaveBeenLastCalledWith(expect.objectContaining({ tracesSampleRate: 0 }));
    process.env.SENTRY_TRACES_SAMPLE_RATE = '0.1';
    monitoring.initWorkerSentry();
    const options = init.mock.calls.at(-1)?.[0] as WorkerSentryInitOptions | undefined;
    expect(options?.tracesSampler?.({ attributes: {}, inheritOrSampleWith: (rate) => rate })).toBe(
      0.1,
    );
  });

  it('captures and flushes when configured', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    flush.mockResolvedValueOnce(true);
    const monitoring = await import('#src/monitoring.js');

    expect(monitoring.initWorkerSentry()).toBe(true);
    monitoring.captureWorkerException(new Error('boom'), { jobName: 'meeting-finalize' });
    await expect(monitoring.flushWorkerSentry()).resolves.toBe(true);

    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({
        dataCollection: RESTRICTED_SENTRY_DATA_COLLECTION,
      }),
    );
    expect(setTag).toHaveBeenCalledWith('component', 'worker');
    expect(setScopeTag).toHaveBeenCalledWith('jobName', 'meeting-finalize');
    expect(captureException).toHaveBeenCalledOnce();
    expect(flush).toHaveBeenCalledWith(2000);
  });

  it('records what a model call cost as a finished span', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');
    const { reportModelCall } = await import('@timeline/shared/monitoring/model-call');
    monitoring.initWorkerSentry();

    reportModelCall({
      stage: 'suggestion.draft',
      model: 'test/model',
      eventSource: 'ingest_webhook',
      startedAt: 1_000,
      endedAt: 3_000,
      ok: true,
      tokens: { input: 900, cached_input: 100, output: 50, reasoning: 20 },
      costUsd: 0.002,
    });

    expect(startInactiveSpan).toHaveBeenCalledWith(
      expect.objectContaining({
        startTime: new Date(1_000),
        attributes: {
          'timeline.model_call.stage': 'suggestion.draft',
          'timeline.model_call.event_source': 'ingest_webhook',
          'timeline.model_call.model': 'test/model',
          'timeline.model_call.ok': true,
          'timeline.model_call.cost_usd': 0.002,
          'timeline.model_call.input_tokens': 900,
          'timeline.model_call.cached_input_tokens': 100,
          'timeline.model_call.output_tokens': 50,
          'timeline.model_call.reasoning_tokens': 20,
        },
      }),
    );
    expect(endSpan).toHaveBeenCalledWith(new Date(3_000));
  });

  it('tags AI failures by operation and model without prompt data', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');
    const err = Object.assign(new Error('provider down'), {
      timelineAi: true,
      operation: 'llm.embed',
      model: 'openrouter/embed',
      causeName: 'AI_APICallError',
      causeMessage: 'OpenRouter 503 temporarily unavailable',
      prompt: 'must not be tagged',
    });

    monitoring.captureWorkerException(err, { component: 'worker_job' });

    expect(captureException).toHaveBeenCalledOnce();
    expect(setScopeTag).toHaveBeenCalledWith('aiOperation', 'llm.embed');
    expect(setScopeTag).toHaveBeenCalledWith('aiModel', 'openrouter/embed');
    expect(setScopeTag).toHaveBeenCalledWith('aiCauseName', 'AI_APICallError');
    expect(setScopeContext).toHaveBeenCalledWith('ai', {
      causeMessage: 'OpenRouter 503 temporarily unavailable',
    });
    expect(setScopeTag).not.toHaveBeenCalledWith('prompt', expect.anything());
  });

  it('removes request headers and cookies before sending an event', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');

    monitoring.initWorkerSentry();
    const initOptions = init.mock.calls[0]?.[0] as WorkerSentryInitOptions | undefined;
    const beforeSend = initOptions?.beforeSend;
    const event = beforeSend?.({
      request: {
        url: 'https://app.timeline.test/api/mcp/oauth/callback?code=secret&state=secret#frag',
        cookies: { session: 'secret' },
        headers: {
          Authorization: 'Bearer token',
          Cookie: 'session=secret',
          'X-Auth-Token': 'token',
          'x-request-id': 'req-1',
        },
      },
    });

    expect(event?.request?.url).toBe('https://app.timeline.test/api/mcp/oauth/callback');
    expect(event?.request?.cookies).toBeUndefined();
    expect(event?.request?.headers).toBeUndefined();
    expect(event?.contexts?.runtime).toEqual({
      name: 'bun',
      version: process.versions.bun,
    });

    const span = initOptions?.beforeSendSpan?.({
      name: 'GET /api/mcp/oauth/callback?code=secret',
      attributes: {
        'http.url': 'https://app.timeline.test/api/mcp/oauth/callback?code=secret',
        'http.request.header.authorization': 'Bearer token',
      },
    });
    expect(span?.name).toBe('GET /api/mcp/oauth/callback');
    expect(span?.attributes).toEqual({
      'http.url': 'https://app.timeline.test/api/mcp/oauth/callback',
    });
  });

  it('redacts invite token path segments from request URLs', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');

    monitoring.initWorkerSentry();
    const initOptions = init.mock.calls[0]?.[0] as WorkerSentryInitOptions | undefined;
    const event = initOptions?.beforeSend?.({
      request: {
        url: 'https://app.timeline.test/accept-invite/sensitive-token?invite=secret',
      },
    });

    expect(event?.request?.url).toBe('https://app.timeline.test/accept-invite/[redacted]');
  });

  it('redacts Telegram bot tokens from breadcrumbs', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');

    monitoring.initWorkerSentry();
    const initOptions = init.mock.calls[0]?.[0] as WorkerSentryInitOptions | undefined;
    const breadcrumb = initOptions?.beforeBreadcrumb?.({
      data: {
        url: 'https://api.telegram.org/bot123456:AAExampleTokenValue_for-tests/setWebhook',
      },
    });
    const fileBreadcrumb = initOptions?.beforeBreadcrumb?.({
      data: {
        url: 'https://api.telegram.org/file/bot123456:AAExampleTokenValue_for-tests/voice/file_1.oga',
      },
    });
    const event = initOptions?.beforeSend?.({
      breadcrumbs: [
        {
          data: {
            url: 'https://api.telegram.org/bot123456:AAExampleTokenValue_for-tests/getWebhookInfo',
          },
        },
      ],
    });

    expect(breadcrumb?.data?.url).toBe('https://api.telegram.org/bot[redacted]/setWebhook');
    expect(fileBreadcrumb?.data?.url).toBe(
      'https://api.telegram.org/file/bot[redacted]/voice/file_1.oga',
    );
    expect(event?.breadcrumbs?.[0]?.data?.url).toBe(
      'https://api.telegram.org/bot[redacted]/getWebhookInfo',
    );
  });

  it('captures retrying and terminal worker job failures with artifact tags', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');
    const err = new Error('job failed');

    monitoring.captureWorkerJobFailure(
      err,
      {
        id: 'job-1',
        name: 'transcribe',
        queueName: 'transcribe',
        attemptsMade: 1,
        opts: { attempts: 3 },
      },
      { rawEventId: 'raw-1', teamId: 'team-1' },
    );
    expect(captureException).toHaveBeenCalledOnce();
    expect(setScopeTag).toHaveBeenCalledWith('terminal', 'false');

    monitoring.captureWorkerJobFailure(
      err,
      {
        id: 'job-1',
        name: 'transcribe',
        queueName: 'transcribe',
        attemptsMade: 3,
        opts: { attempts: 3 },
      },
      { rawEventId: 'raw-1', teamId: 'team-1' },
    );

    expect(captureException).toHaveBeenCalledTimes(2);
    expect(setScopeTag).toHaveBeenCalledWith('component', 'worker_job');
    expect(setScopeTag).toHaveBeenCalledWith('queueName', 'transcribe');
    expect(setScopeTag).toHaveBeenCalledWith('attemptsMade', '3');
    expect(setScopeTag).toHaveBeenCalledWith('terminal', 'true');
    expect(setScopeTag).toHaveBeenCalledWith('rawEventId', 'raw-1');
    expect(setScopeTag).toHaveBeenCalledWith('teamId', 'team-1');
  });

  it('keeps retrying embedding timeouts as breadcrumbs and captures exhausted timeouts', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');
    const err = Object.assign(new Error('llm.embedMany failed'), {
      timelineAi: true,
      operation: 'llm.embedMany',
      causeName: 'AI_APICallError',
      causeMessage: 'Worker upstream fetch timed out after 60000ms',
    });
    const job = {
      id: 'job-timeout',
      name: 'embed',
      queueName: 'embed',
      attemptsMade: 1,
      opts: { attempts: 6 },
    };
    monitoring.captureWorkerJobFailure(err, job);
    expect(captureException).not.toHaveBeenCalled();
    expect(addBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'worker.retry',
        level: 'warning',
        message: 'Embedding provider timed out; queue retry pending',
        data: {
          queueName: 'embed',
          jobName: 'embed',
          jobId: 'job-timeout',
          attemptsMade: 1,
          maxAttempts: 6,
        },
      }),
    );
    monitoring.captureWorkerJobFailure(err, { ...job, attemptsMade: 6 });
    expect(captureException).toHaveBeenCalledOnce();
    expect(setScopeTag).toHaveBeenCalledWith('terminal', 'true');
  });

  it('captures embedding timeouts when retries are unavailable or failure is unrecoverable', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');
    const metadata = {
      timelineAi: true,
      operation: 'llm.embedMany',
      causeName: 'AI_APICallError',
      causeMessage: 'Worker upstream fetch timed out after 60000ms',
    };
    const err = Object.assign(new Error('llm.embedMany failed'), metadata);
    monitoring.captureWorkerJobFailure(err, undefined);
    monitoring.captureWorkerJobFailure(err, {
      id: 'job-single',
      name: 'embed',
      queueName: 'embed',
      attemptsMade: 1,
      opts: {},
    });
    monitoring.captureWorkerJobFailure(
      Object.assign(new MockUnrecoverableError('failed'), metadata),
      {
        id: 'job-stop',
        name: 'embed',
        queueName: 'embed',
        attemptsMade: 1,
        opts: { attempts: 6 },
      },
    );
    expect(captureException).toHaveBeenCalledTimes(3);
    expect(addBreadcrumb).not.toHaveBeenCalled();
  });

  it('still reports unrelated provider failures during retries', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');
    for (const details of [
      { operation: 'llm.embedMany', causeName: 'AI_APICallError', causeMessage: 'Invalid API key' },
      { operation: 'llm.chat', causeName: 'AI_APICallError', causeMessage: 'Request timed out' },
      { operation: 'llm.embedMany', causeName: 'TypeError', causeMessage: 'Request timed out' },
    ]) {
      monitoring.captureWorkerJobFailure(
        Object.assign(new Error('failed'), { timelineAi: true, ...details }),
        {
          id: 'job-other',
          name: 'embed',
          queueName: 'embed',
          attemptsMade: 1,
          opts: { attempts: 6 },
        },
      );
    }
    expect(captureException).toHaveBeenCalledTimes(3);
    expect(addBreadcrumb).not.toHaveBeenCalled();
  });

  it('records expected billing admission failures as breadcrumbs instead of errors', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');

    monitoring.captureWorkerJobFailure(
      new MockUnrecoverableError('Billing admission failed: usage_limit_reached'),
      {
        id: '133867',
        name: 'embed',
        queueName: 'embed',
        attemptsMade: 1,
        opts: { attempts: 6 },
      },
    );

    expect(captureException).not.toHaveBeenCalled();
    expect(addBreadcrumb).toHaveBeenCalledWith(
      expect.objectContaining({
        category: 'billing',
        level: 'warning',
        message: 'Billing admission failed: usage_limit_reached',
      }),
    );
  });

  it('captures unrecoverable worker job failures immediately', async () => {
    process.env.SENTRY_DSN = 'https://example@sentry.invalid/1';
    const monitoring = await import('#src/monitoring.js');

    monitoring.captureWorkerJobFailure(new MockUnrecoverableError('bad input'), {
      id: 'job-2',
      name: 'extract',
      queueName: 'extract',
      attemptsMade: 1,
      opts: { attempts: 3 },
    });

    expect(captureException).toHaveBeenCalledOnce();
    expect(setScopeTag).toHaveBeenCalledWith('unrecoverable', 'true');
  });
});
