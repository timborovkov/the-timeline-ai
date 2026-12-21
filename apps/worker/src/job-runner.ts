import type { Db } from '@timeline/db';
import {
  isBillingAdmissionError,
  isExpectedBillingAdmissionFailure,
  runWorkerBilling,
} from '@timeline/shared/billing';
import { isDelayedIngestResult } from '@timeline/shared/integrations';
import { childLogger } from '@timeline/shared/logger';
import { isInactiveWorkspaceError, runGuardedJob } from '@timeline/shared/platform-admin/runtime';
import { getQueueRedisConnection, isGlobalTickId, type QueueName } from '@timeline/shared/queue';
import {
  DelayedError,
  UnrecoverableError,
  Worker,
  type Job,
  type Processor,
  type WorkerOptions,
} from 'bullmq';

import {
  captureWorkerException,
  captureWorkerJobFailure,
  isTerminalJobAttempt,
  type WorkerFailureTags,
} from '#src/monitoring.js';

const billingLog = childLogger('worker:billing');

/** Short deferral while another billed job holds the workspace costly-worker slot. */
export const COSTLY_WORKER_BUSY_RETRY_MS = 15_000;
/**
 * Cap consecutive busy deferrals (~5 minutes at the default delay) so a stuck
 * billing lock still fails closed and reaches Sentry.
 */
export const COSTLY_WORKER_BUSY_MAX_DELAYS = 20;
/** Persisted on job.data across moveToDelayed so busy waits do not burn attempts. */
export const COSTLY_WORKER_BUSY_DELAY_COUNT_KEY = '__costlyWorkerBusyDelays';

const MIN_RETRY_AT_DELAY_MS = 1000;

interface DelayableJob {
  moveToDelayed(timestamp: number, token?: string): Promise<void>;
  updateData?(data: unknown): Promise<void>;
  data?: unknown;
}

/**
 * Return the job to the delayed set without consuming an attempt. BullMQ only
 * treats it as a deferral when the processor then throws `DelayedError`.
 */
export async function deferJob(job: DelayableJob, delayMs: number, token?: string): Promise<never> {
  await job.moveToDelayed(Date.now() + delayMs, token);
  throw new DelayedError();
}

function jobDataRecord(job: DelayableJob): Record<string, unknown> | null {
  const data = job.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  return data as Record<string, unknown>;
}

function busyDelayCount(job: DelayableJob): number {
  const data = jobDataRecord(job);
  if (!data) return 0;
  const raw: unknown = data[COSTLY_WORKER_BUSY_DELAY_COUNT_KEY];
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0;
}

async function writeBusyDelayCount(job: DelayableJob, next: number | null): Promise<void> {
  if (typeof job.updateData !== 'function') return;
  const data = jobDataRecord(job);
  const base: Record<string, unknown> = {};
  if (data) {
    for (const [key, value] of Object.entries(data)) {
      if (key === COSTLY_WORKER_BUSY_DELAY_COUNT_KEY) continue;
      base[key] = value;
    }
  }
  if (next !== null) base[COSTLY_WORKER_BUSY_DELAY_COUNT_KEY] = next;
  await job.updateData(base);
  // Persist without the key; keep in-memory as 0 so busyDelayCount reads "no streak".
  if (data) data[COSTLY_WORKER_BUSY_DELAY_COUNT_KEY] = next ?? 0;
}

async function bumpBusyDelayCount(job: DelayableJob): Promise<number> {
  const next = busyDelayCount(job) + 1;
  await writeBusyDelayCount(job, next);
  return next;
}

/** Drop the consecutive-busy streak after admission succeeds or a manual retry. */
export async function clearBusyDelayCount(job: DelayableJob): Promise<void> {
  if (busyDelayCount(job) === 0) return;
  await writeBusyDelayCount(job, null);
}

/**
 * Defer a billed job while the workspace costly-worker slot is held. After
 * {@link COSTLY_WORKER_BUSY_MAX_DELAYS} consecutive deferrals, fail closed and
 * clear the counter so a deliberate manual retry gets a fresh window.
 */
export async function deferForCostlyWorkerBusy(
  job: DelayableJob,
  token?: string,
  delayMs: number = COSTLY_WORKER_BUSY_RETRY_MS,
): Promise<never> {
  if (busyDelayCount(job) >= COSTLY_WORKER_BUSY_MAX_DELAYS) {
    await clearBusyDelayCount(job);
    throw new UnrecoverableError('Billing admission failed: costly_worker_busy');
  }
  const next = await bumpBusyDelayCount(job);
  billingLog.warn(
    { delayMs, busyDelays: next, maxBusyDelays: COSTLY_WORKER_BUSY_MAX_DELAYS },
    'Billing admission deferred: costly_worker_busy',
  );
  return deferJob(job, delayMs, token);
}

/** Provider and delivery errors that carry the earliest time a retry can succeed. */
export function retryAtFromError(error: unknown): Date | null {
  if (!(error instanceof Error) || !('retryAt' in error)) return null;
  return error.retryAt instanceof Date ? error.retryAt : null;
}

function deferUntil(job: DelayableJob, at: Date, token?: string): Promise<never> {
  return deferJob(job, Math.max(MIN_RETRY_AT_DELAY_MS, at.getTime() - Date.now()), token);
}

/**
 * Attach billing ALS so LLM wrappers meter native AI usage. Work for a global
 * tick or an unattributed job runs unmetered; its per-workspace fan-out bills.
 *
 * `costly_worker_busy` is transient concurrency: when `delayJob` is provided the
 * job is deferred without consuming an attempt; without a delay hook the error
 * is rethrown so callers (e.g. global poll fan-out) can skip rather than drop
 * work via UnrecoverableError.
 */
export async function withWorkerAiBilling<T>(
  db: Db,
  teamId: string | undefined,
  operationClass: string,
  fn: () => Promise<T>,
  options?: {
    jobId?: string | undefined;
    delayJob?: (delayMs: number) => Promise<never>;
    /** Clears consecutive busy deferrals after admission succeeds or a non-busy failure. */
    clearBusyDelays?: () => Promise<void>;
    /** Returns the job to the queue when usage is spent, instead of failing it. */
    waitForUsage?: () => Promise<never>;
  },
): Promise<T> {
  if (!teamId || isGlobalTickId(teamId)) return fn();
  const clearBusyDelays = options?.clearBusyDelays;
  try {
    const result = await runWorkerBilling(db, teamId, operationClass, fn, {
      ...(options?.jobId ? { operationId: `${operationClass}:${options.jobId}` } : {}),
    });
    if (clearBusyDelays) await clearBusyDelays();
    return result;
  } catch (err) {
    if (isBillingAdmissionError(err) && err.code === 'costly_worker_busy') {
      if (options?.delayJob) {
        billingLog.warn(
          { code: err.code, teamId, operationClass },
          `Billing admission busy: ${err.code}`,
        );
        return options.delayJob(COSTLY_WORKER_BUSY_RETRY_MS);
      }
      throw err;
    }
    // Any non-busy exit breaks the consecutive busy streak.
    if (clearBusyDelays) await clearBusyDelays();
    if (isBillingAdmissionError(err)) {
      if (isExpectedBillingAdmissionFailure(err)) {
        billingLog.warn(
          { code: err.code, teamId, operationClass },
          `Billing admission failed: ${err.code}`,
        );
        if (options?.waitForUsage) return options.waitForUsage();
      }
      throw new UnrecoverableError(err.message);
    }
    throw err;
  }
}

/** Enforce current suspension and impersonation authorization at job execution. */
export function guardWorkerProcessor<T, R, N extends string>(
  db: Db | undefined,
  processor: Processor<T, R, N>,
): (
  ...args: Parameters<Processor<T, R, N>>
) => Promise<R | { skipped: true; reason: 'workspace_inactive' }> {
  return async (job, token, signal) => {
    try {
      return await runGuardedJob(job.data, () => processor(job, token, signal), db);
    } catch (error) {
      // A global tick must not silently abandon other workspaces. Its loop
      // owns per-workspace skips; this boundary handles only attributed jobs.
      const data: unknown = job.data;
      const teamId: unknown =
        data && typeof data === 'object' ? Reflect.get(data, 'teamId') : undefined;
      if (typeof teamId !== 'string' || isGlobalTickId(teamId)) throw error;
      if (!isInactiveWorkspaceError(error)) throw error;
      return { skipped: true, reason: 'workspace_inactive' };
    }
  };
}

/** Per-workspace wait shared by every job of a queue that waits for usage. */
export interface UsageWaitGate {
  /** Milliseconds left on the workspace's wait, or 0. */
  remainingMs(teamId: string): Promise<number>;
  hold(teamId: string, ms: number): Promise<void>;
}

function redisUsageWaitGate(queueName: QueueName): UsageWaitGate {
  const key = (teamId: string) => `billing:usage-wait:${queueName}:${teamId}`;
  return {
    async remainingMs(teamId) {
      return Math.max(0, await getQueueRedisConnection().pttl(key(teamId)));
    },
    async hold(teamId, ms) {
      await getQueueRedisConnection().set(key(teamId), '1', 'PX', ms);
    },
  };
}

/** Spread waiting jobs so they do not all reach admission at the same moment. */
function withJitter(ms: number): number {
  return Math.round(ms * (1 + Math.random() * 0.2));
}

export interface JobContext {
  token: string | undefined;
  signal: AbortSignal | undefined;
  defer: (delayMs: number) => Promise<never>;
}

export interface QueueWorkerDefinition<T, R> {
  queue: QueueName;
  db: Db | undefined;
  concurrency?: number;
  options?: Omit<WorkerOptions, 'connection' | 'concurrency'>;
  billing?: {
    operationClass: string;
    teamId: (data: T) => string | undefined;
    /** Stable operation id for metering; defaults to the BullMQ job id. */
    operationJobId?: (job: Job<T>) => string | undefined;
    /**
     * Keep work refused for spent usage queued instead of failing it. The
     * refusal holds the workspace for `delayMs`; its other jobs wait out the
     * hold without asking billing, so a backlog costs a few refusals per hold.
     */
    waitForUsage?: { delayMs: number; gate?: UsageWaitGate };
  };
  process: (job: Job<T>, context: JobContext) => Promise<R>;
  /** Defer instead of failing when the error names a retry time. */
  deferOnRetryAt?: boolean;
  /** Runs outside the platform guard, e.g. to complete jobs a suspension made moot. */
  wrap?: (job: Job<T>, run: () => Promise<unknown>) => Promise<unknown>;
  failure?: {
    tags?: (job: Job<T> | undefined) => WorkerFailureTags;
    /** Applied before the error reaches logs or Sentry. */
    redact?: (error: Error) => Error;
    log?: { level?: 'error' | 'warn'; message?: string; includeError?: boolean };
  };
  /** Runs once the job will not be retried (attempts exhausted or unrecoverable). */
  onTerminalFailure?: (job: Job<T>, error: Error) => Promise<void>;
  logCompleted?: boolean;
}

/**
 * The only place a BullMQ consumer is constructed: platform guard, AI billing
 * context, deferral and failure reporting behave the same for every queue.
 */
export function startQueueWorker<T, R>(definition: QueueWorkerDefinition<T, R>): Worker<T> {
  const log = childLogger(`worker:${definition.queue}`);
  const { billing, db } = definition;
  if (billing && !db)
    throw new Error(`${definition.queue} worker bills AI work and needs a database`);

  const waitForUsage = billing?.waitForUsage;
  const usageGate = waitForUsage
    ? (waitForUsage.gate ?? redisUsageWaitGate(definition.queue))
    : null;

  const run = async (job: Job<T>, token?: string, signal?: AbortSignal): Promise<R> => {
    const context: JobContext = {
      token,
      signal,
      defer: (delayMs) => deferJob(job, delayMs, token),
    };
    let result: R;
    try {
      if (billing && db) {
        const teamId = billing.teamId(job.data);
        const waiting = waitForUsage && usageGate && teamId && !isGlobalTickId(teamId);
        if (waiting) {
          const remainingMs = await usageGate.remainingMs(teamId).catch((err: unknown) => {
            // Admission still refuses spent usage; an unreadable hold only costs a refusal.
            billingLog.warn({ err, teamId }, 'could not read usage wait');
            return 0;
          });
          if (remainingMs > 0) return await deferJob(job, withJitter(remainingMs), token);
        }
        result = await withWorkerAiBilling(
          db,
          teamId,
          billing.operationClass,
          () => definition.process(job, context),
          {
            jobId: billing.operationJobId?.(job) ?? job.id,
            delayJob: (delayMs) => deferForCostlyWorkerBusy(job, token, delayMs),
            clearBusyDelays: () => clearBusyDelayCount(job),
            ...(waiting
              ? {
                  waitForUsage: async () => {
                    await usageGate.hold(teamId, waitForUsage.delayMs);
                    return deferJob(job, withJitter(waitForUsage.delayMs), token);
                  },
                }
              : {}),
          },
        );
      } else {
        result = await definition.process(job, context);
      }
    } catch (error) {
      if (isBillingAdmissionError(error)) throw error;
      const retryAt = definition.deferOnRetryAt ? retryAtFromError(error) : null;
      if (retryAt) {
        // Provider deferrals are not busy refusals; drop the consecutive busy streak.
        await clearBusyDelayCount(job);
        return deferUntil(job, retryAt, token);
      }
      throw error;
    }
    if (isDelayedIngestResult(result)) return context.defer(result.retryAfterMs);
    return result;
  };

  const guarded = guardWorkerProcessor<T, unknown, string>(db, run);
  const { wrap } = definition;
  const processor: Processor<T> = wrap
    ? (job, token, signal) => wrap(job, () => guarded(job, token, signal))
    : guarded;

  const worker = new Worker<T>(definition.queue, processor, {
    ...definition.options,
    connection: getQueueRedisConnection(),
    ...(definition.concurrency ? { concurrency: definition.concurrency } : {}),
  });

  worker.on('failed', (job, rawError) => {
    const error = definition.failure?.redact?.(rawError) ?? rawError;
    const logOptions = definition.failure?.log;
    log[logOptions?.level ?? 'error'](
      {
        jobId: job?.id,
        attemptsMade: job?.attemptsMade,
        ...(logOptions?.includeError === false ? {} : { err: error }),
      },
      logOptions?.message ?? 'job failed',
    );
    captureWorkerJobFailure(error, job, definition.failure?.tags?.(job));
    const onTerminalFailure = definition.onTerminalFailure;
    if (!job || !onTerminalFailure || !isTerminalJobAttempt(job, rawError)) return;
    void onTerminalFailure(job, rawError).catch((markerError: unknown) => {
      log.error({ jobId: job.id, err: markerError }, 'terminal failure handling failed');
      captureWorkerException(markerError, {
        component: 'worker_failure_marker',
        queueName: definition.queue,
      });
    });
  });
  if (definition.logCompleted) {
    worker.on('completed', (job) => {
      log.info({ jobId: job.id }, 'job completed');
    });
  }
  return worker;
}
