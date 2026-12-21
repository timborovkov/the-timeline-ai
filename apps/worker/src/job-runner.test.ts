import { expect, vi } from '@timeline/test-support';
import { DelayedError, UnrecoverableError } from 'bullmq';
import { beforeEach, describe, it } from 'bun:test';

const fakes = vi.hoisted(() => ({
  runWorkerBilling: vi.fn(
    (_db: unknown, _teamId: string, _operationClass: string, fn: () => Promise<unknown>) => fn(),
  ),
  workers: [] as {
    processor: (job: unknown, token?: string) => Promise<unknown>;
    handlers: Map<string, (...args: unknown[]) => void>;
  }[],
  captureWorkerJobFailure: vi.fn(),
  captureWorkerException: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@timeline/shared/billing'),
  async () => ({
    ...(await import('@timeline/shared/billing')),
    runWorkerBilling: fakes.runWorkerBilling,
  }),
  () => import('@timeline/shared/billing'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/platform-admin/runtime'),
  async () => ({
    ...(await import('@timeline/shared/platform-admin/runtime')),
    runGuardedJob: (_data: unknown, fn: () => Promise<unknown>) => fn(),
  }),
  () => import('@timeline/shared/platform-admin/runtime'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/queue'),
  async () => ({ ...(await import('@timeline/shared/queue')), getQueueRedisConnection: vi.fn() }),
  () => import('@timeline/shared/queue'),
);
await vi.mock(
  import.meta.resolve('bullmq'),
  async () => ({
    ...(await import('bullmq')),
    Worker: class Worker {
      handlers = new Map<string, (...args: unknown[]) => void>();

      constructor(_name: string, processor: (job: unknown, token?: string) => Promise<unknown>) {
        fakes.workers.push({ processor, handlers: this.handlers });
      }

      on(event: string, handler: (...args: unknown[]) => void) {
        this.handlers.set(event, handler);
        return this;
      }
    },
  }),
  () => import('bullmq'),
);
await vi.mock(
  import.meta.resolve('#src/monitoring.js'),
  async () => ({
    ...(await import('#src/monitoring.js')),
    captureWorkerJobFailure: fakes.captureWorkerJobFailure,
    captureWorkerException: fakes.captureWorkerException,
  }),
  () => import('#src/monitoring.js'),
);

const { BillingAdmissionError } = await import('@timeline/shared/billing');
const { isTerminalJobAttempt } = await import('#src/monitoring.js');
const {
  COSTLY_WORKER_BUSY_DELAY_COUNT_KEY,
  COSTLY_WORKER_BUSY_MAX_DELAYS,
  COSTLY_WORKER_BUSY_RETRY_MS,
  clearBusyDelayCount,
  deferForCostlyWorkerBusy,
  deferJob,
  retryAtFromError,
  startQueueWorker,
  withWorkerAiBilling,
} = await import('#src/job-runner.js');

const TEAM_ID = '11111111-2222-4333-8444-555555555555';
const db = {} as never;

function delayableJob(overrides: Record<string, unknown> = {}) {
  const moves: { at: number; token: string | undefined }[] = [];
  const updates: unknown[] = [];
  const data =
    overrides.data && typeof overrides.data === 'object'
      ? { ...(overrides.data as Record<string, unknown>) }
      : { teamId: TEAM_ID };
  const { data: _ignored, ...rest } = overrides;
  return {
    moves,
    updates,
    job: {
      id: 'job-1',
      data,
      attemptsMade: 1,
      opts: { attempts: 3 },
      moveToDelayed(at: number, token?: string) {
        moves.push({ at, token });
        return Promise.resolve();
      },
      updateData(next: unknown) {
        updates.push(next);
        if (next && typeof next === 'object' && !Array.isArray(next)) {
          Object.assign(data, next);
        }
        return Promise.resolve();
      },
      ...rest,
    },
  };
}

function registered(index = 0) {
  const worker = fakes.workers[index];
  if (!worker) throw new Error(`worker ${String(index)} was not constructed`);
  return worker;
}

function failedHandler(index = 0) {
  const handler = registered(index).handlers.get('failed');
  if (!handler) throw new Error('failed handler was not registered');
  return handler;
}

beforeEach(() => {
  fakes.workers.length = 0;
  fakes.runWorkerBilling.mockClear();
  fakes.captureWorkerJobFailure.mockClear();
  fakes.captureWorkerException.mockClear();
});

describe('withWorkerAiBilling', () => {
  it('delays when admission reports costly_worker_busy', async () => {
    const delayJob = vi.fn(() => Promise.reject(new DelayedError()));
    await expect(
      withWorkerAiBilling(
        db,
        TEAM_ID,
        'embedding',
        () => {
          throw new BillingAdmissionError('costly_worker_busy');
        },
        { delayJob },
      ),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(delayJob).toHaveBeenCalledWith(COSTLY_WORKER_BUSY_RETRY_MS);
  });

  it('rethrows costly_worker_busy when no delay hook is provided', async () => {
    const busy = new BillingAdmissionError('costly_worker_busy');
    await expect(
      withWorkerAiBilling(db, TEAM_ID, 'suggestion', () => {
        throw busy;
      }),
    ).rejects.toBe(busy);
  });

  it('stops retrying usage_limit_reached without treating it as an unexpected failure', async () => {
    const run = () =>
      withWorkerAiBilling(db, TEAM_ID, 'embedding', () => {
        throw new BillingAdmissionError('usage_limit_reached');
      });
    await expect(run()).rejects.toBeInstanceOf(UnrecoverableError);
    await expect(run()).rejects.toMatchObject({
      message: 'Billing admission failed: usage_limit_reached',
    });
  });

  it('keeps security_blocked unrecoverable', async () => {
    await expect(
      withWorkerAiBilling(db, TEAM_ID, 'embedding', () => {
        throw new BillingAdmissionError('security_blocked');
      }),
    ).rejects.toMatchObject({
      name: 'UnrecoverableError',
      message: 'Billing admission failed: security_blocked',
    });
  });

  it('keeps spend_cap_reached unrecoverable like other expected caps', async () => {
    await expect(
      withWorkerAiBilling(db, TEAM_ID, 'embedding', () => {
        throw new BillingAdmissionError('spend_cap_reached');
      }),
    ).rejects.toBeInstanceOf(UnrecoverableError);
  });

  it('runs global ticks without a billing context', async () => {
    expect(await withWorkerAiBilling(db, '__all__', 'embedding', () => Promise.resolve(1))).toBe(1);
    expect(fakes.runWorkerBilling).not.toHaveBeenCalled();
  });
});

describe('deferForCostlyWorkerBusy', () => {
  it('defers without consuming attempts and records consecutive busy delays', async () => {
    const { job, moves, updates } = delayableJob();
    const before = Date.now();
    await expect(deferForCostlyWorkerBusy(job, 'lock')).rejects.toBeInstanceOf(DelayedError);
    expect(moves).toHaveLength(1);
    expect(moves[0]?.token).toBe('lock');
    expect(moves[0]?.at).toBeGreaterThanOrEqual(before + COSTLY_WORKER_BUSY_RETRY_MS);
    expect(updates).toEqual([{ teamId: TEAM_ID, [COSTLY_WORKER_BUSY_DELAY_COUNT_KEY]: 1 }]);
    expect(fakes.captureWorkerJobFailure).not.toHaveBeenCalled();
  });

  it('fails closed after the busy deferral bound and clears the count for a manual retry', async () => {
    const { job, moves } = delayableJob({
      data: {
        teamId: TEAM_ID,
        [COSTLY_WORKER_BUSY_DELAY_COUNT_KEY]: COSTLY_WORKER_BUSY_MAX_DELAYS,
      },
    });
    await expect(deferForCostlyWorkerBusy(job, 'lock')).rejects.toMatchObject({
      name: 'UnrecoverableError',
      message: 'Billing admission failed: costly_worker_busy',
    });
    expect(moves).toHaveLength(0);
    expect(Reflect.get(job.data, COSTLY_WORKER_BUSY_DELAY_COUNT_KEY)).toBe(0);
    await expect(deferForCostlyWorkerBusy(job, 'lock')).rejects.toBeInstanceOf(DelayedError);
    expect(Reflect.get(job.data, COSTLY_WORKER_BUSY_DELAY_COUNT_KEY)).toBe(1);
  });

  it('clearBusyDelayCount drops a recorded streak', async () => {
    const { job } = delayableJob({
      data: { teamId: TEAM_ID, [COSTLY_WORKER_BUSY_DELAY_COUNT_KEY]: 4 },
    });
    await clearBusyDelayCount(job);
    expect(Reflect.get(job.data, COSTLY_WORKER_BUSY_DELAY_COUNT_KEY)).toBe(0);
  });
});

// Deferral must preserve the BullMQ lock and must not masquerade as completion or failure.
describe('job deferral', () => {
  it('moves the job to its retry boundary before signaling deferral', async () => {
    const { job, moves } = delayableJob();
    const before = Date.now();
    await expect(deferJob(job, 2000, 'lock')).rejects.toBeInstanceOf(DelayedError);
    expect(moves).toHaveLength(1);
    expect(moves[0]?.token).toBe('lock');
    expect(moves[0]?.at).toBeGreaterThanOrEqual(before + 2000);
    expect(moves[0]?.at).toBeLessThanOrEqual(Date.now() + 2000);
  });

  it('propagates a rejected queue transition instead of claiming the job was deferred', async () => {
    const failure = new Error('lost lock');
    await expect(deferJob({ moveToDelayed: () => Promise.reject(failure) }, 1000)).rejects.toBe(
      failure,
    );
  });

  it('reads a retry time only from errors that carry a Date', () => {
    const retryAt = new Date('2030-01-01T00:00:00Z');
    expect(retryAtFromError(Object.assign(new Error('busy'), { retryAt }))).toBe(retryAt);
    expect(retryAtFromError(Object.assign(new Error('busy'), { retryAt: 'soon' }))).toBeNull();
    expect(retryAtFromError({ retryAt })).toBeNull();
  });
});

describe('startQueueWorker', () => {
  it('leaves completed ingest outcomes unchanged and defers delayed ones', async () => {
    let result: unknown = { extracted: 2 };
    startQueueWorker({ queue: 'extract', db, process: () => Promise.resolve(result) });
    const worker = registered();
    const { job, moves } = delayableJob({ data: {} });
    expect(await worker.processor(job, 'lock')).toEqual({ extracted: 2 });
    expect(moves).toHaveLength(0);

    result = { delayed: true, retryAfterMs: 2000 };
    await expect(worker.processor(job, 'lock')).rejects.toBeInstanceOf(DelayedError);
    expect(moves.map((move) => move.token)).toEqual(['lock']);
  });

  it('defers on a provider retry time only when the queue opts in', async () => {
    const error = Object.assign(new Error('rate limited'), {
      retryAt: new Date(Date.now() + 60_000),
    });
    startQueueWorker({ queue: 'extract', db, process: () => Promise.reject(error) });
    startQueueWorker({
      queue: 'extract',
      db,
      deferOnRetryAt: true,
      process: () => Promise.reject(error),
    });
    const { job, moves } = delayableJob({ data: {} });
    await expect(registered(0).processor(job)).rejects.toBe(error);
    await expect(registered(1).processor(job)).rejects.toBeInstanceOf(DelayedError);
    expect(moves).toHaveLength(1);
  });

  it('meters billed work under the team and job id', async () => {
    startQueueWorker({
      queue: 'embed',
      db,
      billing: { operationClass: 'embedding', teamId: (data: { teamId: string }) => data.teamId },
      process: () => Promise.resolve('done'),
    });
    const { job } = delayableJob();
    expect(await registered(0).processor(job)).toBe('done');
    expect(fakes.runWorkerBilling).toHaveBeenCalledWith(
      db,
      TEAM_ID,
      'embedding',
      expect.any(Function),
      {
        operationId: 'embedding:job-1',
      },
    );
  });

  it('defers billed jobs on costly_worker_busy without marking them failed', async () => {
    fakes.runWorkerBilling.mockImplementationOnce(() => {
      throw new BillingAdmissionError('costly_worker_busy');
    });
    startQueueWorker({
      queue: 'embed',
      db,
      billing: { operationClass: 'embedding', teamId: (data: { teamId: string }) => data.teamId },
      process: () => Promise.resolve('done'),
    });
    const { job, moves } = delayableJob();
    await expect(registered(0).processor(job, 'lock')).rejects.toBeInstanceOf(DelayedError);
    expect(moves).toHaveLength(1);
    expect(Reflect.get(job.data, COSTLY_WORKER_BUSY_DELAY_COUNT_KEY)).toBe(1);
    expect(fakes.captureWorkerJobFailure).not.toHaveBeenCalled();
  });

  it('reports costly_worker_busy only after the deferral bound is exhausted', async () => {
    fakes.runWorkerBilling.mockImplementationOnce(() => {
      throw new BillingAdmissionError('costly_worker_busy');
    });
    startQueueWorker({
      queue: 'embed',
      db,
      billing: { operationClass: 'embedding', teamId: (data: { teamId: string }) => data.teamId },
      process: () => Promise.resolve('done'),
    });
    const { job, moves } = delayableJob({
      data: {
        teamId: TEAM_ID,
        [COSTLY_WORKER_BUSY_DELAY_COUNT_KEY]: COSTLY_WORKER_BUSY_MAX_DELAYS,
      },
    });
    await expect(registered(0).processor(job, 'lock')).rejects.toBeInstanceOf(UnrecoverableError);
    expect(moves).toHaveLength(0);
    expect(Reflect.get(job.data, COSTLY_WORKER_BUSY_DELAY_COUNT_KEY)).toBe(0);
    failedHandler()(job, new UnrecoverableError('Billing admission failed: costly_worker_busy'));
    expect(fakes.captureWorkerJobFailure).toHaveBeenCalledTimes(1);
  });

  it('clears consecutive busy delays after admission succeeds', async () => {
    startQueueWorker({
      queue: 'embed',
      db,
      billing: { operationClass: 'embedding', teamId: (data: { teamId: string }) => data.teamId },
      process: () => Promise.resolve('done'),
    });
    const { job } = delayableJob({
      data: { teamId: TEAM_ID, [COSTLY_WORKER_BUSY_DELAY_COUNT_KEY]: 7 },
    });
    expect(await registered(0).processor(job)).toBe('done');
    expect(Reflect.get(job.data, COSTLY_WORKER_BUSY_DELAY_COUNT_KEY)).toBe(0);
  });

  it('clears consecutive busy delays on a non-busy billing refusal', async () => {
    fakes.runWorkerBilling.mockImplementationOnce(() => {
      throw new BillingAdmissionError('usage_limit_reached');
    });
    startQueueWorker({
      queue: 'embed',
      db,
      billing: { operationClass: 'embedding', teamId: (data: { teamId: string }) => data.teamId },
      process: () => Promise.resolve('done'),
    });
    const { job } = delayableJob({
      data: { teamId: TEAM_ID, [COSTLY_WORKER_BUSY_DELAY_COUNT_KEY]: 3 },
    });
    await expect(registered(0).processor(job)).rejects.toBeInstanceOf(UnrecoverableError);
    expect(Reflect.get(job.data, COSTLY_WORKER_BUSY_DELAY_COUNT_KEY)).toBe(0);
  });

  it('keeps work refused for spent usage queued, and later jobs wait without asking billing', async () => {
    fakes.runWorkerBilling.mockImplementationOnce(() => {
      throw new BillingAdmissionError('spend_cap_reached');
    });
    const holds = new Map<string, number>();
    const gate = {
      remainingMs: (teamId: string) => Promise.resolve(holds.get(teamId) ?? 0),
      hold: (teamId: string, ms: number) => {
        holds.set(teamId, ms);
        return Promise.resolve();
      },
    };
    const processed: string[] = [];
    startQueueWorker({
      queue: 'embed',
      db,
      billing: {
        operationClass: 'embedding',
        teamId: (data: { teamId: string }) => data.teamId,
        waitForUsage: { delayMs: 600_000, gate },
      },
      process: (job: { id?: string }) => {
        processed.push(job.id ?? '');
        return Promise.resolve('done');
      },
    });

    const before = Date.now();
    const refused = delayableJob();
    await expect(registered(0).processor(refused.job, 'lock')).rejects.toBeInstanceOf(DelayedError);
    expect(refused.moves[0]?.at).toBeGreaterThanOrEqual(before + 600_000);
    expect(holds.get(TEAM_ID)).toBe(600_000);

    const waiting = delayableJob({ id: 'job-2' });
    await expect(registered(0).processor(waiting.job, 'lock')).rejects.toBeInstanceOf(DelayedError);
    expect(waiting.moves).toHaveLength(1);
    expect(fakes.runWorkerBilling).toHaveBeenCalledTimes(1);
    expect(processed).toEqual([]);
    expect(fakes.captureWorkerJobFailure).not.toHaveBeenCalled();

    // Once the hold lapses, the next job is admitted and runs.
    holds.clear();
    const resumed = delayableJob({ id: 'job-3' });
    expect(await registered(0).processor(resumed.job, 'lock')).toBe('done');
    expect(processed).toEqual(['job-3']);
  });

  it('still fails refusals other than spent usage when the queue waits for usage', async () => {
    fakes.runWorkerBilling.mockImplementationOnce(() => {
      throw new BillingAdmissionError('security_blocked');
    });
    const gate = { remainingMs: () => Promise.resolve(0), hold: vi.fn(() => Promise.resolve()) };
    startQueueWorker({
      queue: 'embed',
      db,
      billing: {
        operationClass: 'embedding',
        teamId: (data: { teamId: string }) => data.teamId,
        waitForUsage: { delayMs: 600_000, gate },
      },
      process: () => Promise.resolve('done'),
    });
    const { job, moves } = delayableJob();
    await expect(registered(0).processor(job, 'lock')).rejects.toBeInstanceOf(UnrecoverableError);
    expect(moves).toHaveLength(0);
    expect(gate.hold).not.toHaveBeenCalled();
  });

  it('runs terminal failure handling only once the job will not be retried', () => {
    const onTerminalFailure = vi.fn(() => Promise.resolve());
    startQueueWorker({ queue: 'extract', db, process: () => Promise.resolve(), onTerminalFailure });
    const failed = failedHandler();
    const error = new Error('boom');

    failed(delayableJob({ attemptsMade: 1 }).job, error);
    expect(onTerminalFailure).not.toHaveBeenCalled();
    expect(fakes.captureWorkerJobFailure).toHaveBeenCalledTimes(1);

    failed(delayableJob({ attemptsMade: 3 }).job, error);
    failed(delayableJob({ attemptsMade: 1 }).job, new UnrecoverableError('stop'));
    expect(onTerminalFailure).toHaveBeenCalledTimes(2);
  });

  it('reports a failing terminal handler instead of dropping it', async () => {
    const markerError = new Error('marker write failed');
    startQueueWorker({
      queue: 'extract',
      db,
      process: () => Promise.resolve(),
      onTerminalFailure: () => Promise.reject(markerError),
    });
    failedHandler()(delayableJob({ attemptsMade: 3 }).job, new Error('boom'));
    await Promise.resolve();
    await Promise.resolve();
    expect(fakes.captureWorkerException).toHaveBeenCalledWith(markerError, {
      component: 'worker_failure_marker',
      queueName: 'extract',
    });
  });
});

describe('isTerminalJobAttempt', () => {
  it('treats exhausted attempts and unrecoverable errors as terminal', () => {
    const job = (attemptsMade: number, attempts?: number) =>
      ({ attemptsMade, opts: attempts === undefined ? {} : { attempts } }) as never;
    expect(isTerminalJobAttempt(job(1, 3), new Error('x'))).toBe(false);
    expect(isTerminalJobAttempt(job(3, 3), new Error('x'))).toBe(true);
    expect(isTerminalJobAttempt(job(1), new Error('x'))).toBe(true);
    expect(isTerminalJobAttempt(job(1, 3), new UnrecoverableError('x'))).toBe(true);
  });
});
