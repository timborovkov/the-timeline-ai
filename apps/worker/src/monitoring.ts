import * as Sentry from '@sentry/node';
import { isExpectedBillingAdmissionFailure } from '@timeline/shared/billing/errors';
import { observeModelCalls, type ModelCallRecord } from '@timeline/shared/monitoring/model-call';
import { stampSentryRuntimeContext } from '@timeline/shared/monitoring/sentry-runtime';
import {
  RESTRICTED_SENTRY_DATA_COLLECTION,
  scrubSentryBreadcrumb,
  scrubSentryRequestEvent,
  scrubSentrySpan,
} from '@timeline/shared/monitoring/sentry-scrub';
import { UnrecoverableError, type Job } from 'bullmq';

function sampleRate(name: string): number {
  const value = Number(process.env[name] ?? 0);
  return Number.isFinite(value) && value >= 0 && value <= 1 ? value : 0;
}

function isWorkerSentryConfigured(): boolean {
  return Boolean(process.env.SENTRY_DSN && process.env.SENTRY_DSN !== 'undefined');
}

const MODEL_CALL_OP = 'timeline.model_call';

export function initWorkerSentry(): boolean {
  if (!isWorkerSentryConfigured()) return false;
  const tracesSampleRate = sampleRate('SENTRY_TRACES_SAMPLE_RATE');
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.SENTRY_ENVIRONMENT ?? process.env.NODE_ENV,
    // Zero switches tracing off, spend spans included.
    ...(tracesSampleRate > 0
      ? {
          tracesSampler: ({ attributes, inheritOrSampleWith }) => {
            if (attributes['sentry.op'] === MODEL_CALL_OP) return 1;
            // Redis work outside a job is queue polling, which never stops.
            if (attributes['db.system.name'] === 'redis') return 0;
            return inheritOrSampleWith(tracesSampleRate);
          },
        }
      : { tracesSampleRate }),
    dataCollection: RESTRICTED_SENTRY_DATA_COLLECTION,
    beforeSend(event) {
      return stampSentryRuntimeContext(scrubSentryRequestEvent(event));
    },
    beforeSendSpan(span) {
      return scrubSentrySpan(span);
    },
    beforeBreadcrumb(breadcrumb) {
      return scrubSentryBreadcrumb(breadcrumb);
    },
  });
  Sentry.setTag('component', 'worker');
  observeModelCalls(recordModelCallSpan);
  return true;
}

/**
 * Give one job its own trace. Without this every span in the process shares the
 * trace, and so the sampling draw, that was made at startup.
 */
export function traceWorkerJob<T>(queueName: string, run: () => Promise<T>): Promise<T> {
  return Sentry.startNewTrace(() =>
    Sentry.startSpan({ name: queueName, op: 'queue.process' }, run),
  );
}

/**
 * One span per background model call, so spend can be read by stage and event
 * source. Sentry's own `gen_ai` spans miss structured calls, which are most of
 * them; separate attribute names keep the ones it does record from counting twice.
 * It has no parent so that it is recorded even when its job was not sampled.
 */
function recordModelCallSpan(call: ModelCallRecord): void {
  Sentry.startInactiveSpan({
    name: call.stage,
    op: MODEL_CALL_OP,
    parentSpan: null,
    startTime: new Date(call.startedAt),
    attributes: {
      'timeline.model_call.stage': call.stage,
      'timeline.model_call.event_source': call.eventSource ?? 'none',
      'timeline.model_call.model': call.model ?? 'unknown',
      'timeline.model_call.ok': call.ok,
      'timeline.model_call.cost_usd': call.costUsd,
      ...(call.tokens
        ? {
            'timeline.model_call.input_tokens': call.tokens.input,
            'timeline.model_call.cached_input_tokens': call.tokens.cached_input,
            'timeline.model_call.output_tokens': call.tokens.output,
            'timeline.model_call.reasoning_tokens': call.tokens.reasoning,
          }
        : {}),
    },
  }).end(new Date(call.endedAt));
}

export type WorkerFailureTags = Record<string, string | number | boolean | null | undefined>;

export function captureWorkerException(err: unknown, tags: WorkerFailureTags = {}): void {
  if (!isWorkerSentryConfigured()) return;
  Sentry.withScope((scope) => {
    const aiError = aiErrorDetails(err);
    Object.entries({ ...aiError.tags, ...tags }).forEach(([key, value]) => {
      if (value !== undefined && value !== null) scope.setTag(key, String(value));
    });
    if (aiError.context) scope.setContext('ai', aiError.context);
    Sentry.captureException(err);
  });
}

function isEmbeddingProviderTimeout(err: unknown): boolean {
  const { tags, context } = aiErrorDetails(err);
  return (
    (tags.aiOperation === 'llm.embed' || tags.aiOperation === 'llm.embedMany') &&
    tags.aiCauseName === 'AI_APICallError' &&
    /\b(?:timeout|timed out)\b/i.test(context?.causeMessage ?? '')
  );
}

/** Whether BullMQ will retry: false once attempts are exhausted or the error is unrecoverable. */
export function isTerminalJobAttempt(
  job: Pick<Job, 'attemptsMade' | 'opts'>,
  err: unknown,
): boolean {
  return err instanceof UnrecoverableError || job.attemptsMade >= (job.opts.attempts ?? 1);
}

function shouldCaptureWorkerJobFailure(
  job: Pick<Job, 'attemptsMade' | 'opts'> | undefined,
  err: unknown,
): boolean {
  if (isExpectedBillingAdmissionFailure(err)) return false;
  return !job || isTerminalJobAttempt(job, err);
}

export function captureWorkerJobFailure(
  err: unknown,
  job: Pick<Job, 'id' | 'name' | 'queueName' | 'attemptsMade' | 'opts'> | undefined,
  tags: WorkerFailureTags = {},
): void {
  const terminal = shouldCaptureWorkerJobFailure(job, err);
  if (isExpectedBillingAdmissionFailure(err)) {
    if (!isWorkerSentryConfigured()) return;
    Sentry.addBreadcrumb({
      category: 'billing',
      level: 'warning',
      message: err instanceof Error ? err.message : String(err),
      data: {
        queueName: job?.queueName,
        jobName: job?.name,
        jobId: job?.id,
        attemptsMade: job?.attemptsMade,
        terminal,
      },
    });
    return;
  }
  if (!terminal && isEmbeddingProviderTimeout(err)) {
    if (!isWorkerSentryConfigured()) return;
    Sentry.addBreadcrumb({
      category: 'worker.retry',
      level: 'warning',
      message: 'Embedding provider timed out; queue retry pending',
      data: {
        queueName: job?.queueName,
        jobName: job?.name,
        jobId: job?.id,
        attemptsMade: job?.attemptsMade,
        maxAttempts: job?.opts.attempts ?? 1,
      },
    });
    return;
  }
  captureWorkerException(err, {
    component: 'worker_job',
    queueName: job?.queueName,
    jobName: job?.name,
    jobId: job?.id,
    attemptsMade: job?.attemptsMade,
    maxAttempts: job?.opts.attempts ?? 1,
    terminal,
    unrecoverable: err instanceof UnrecoverableError,
    ...tags,
  });
}

export async function flushWorkerSentry(timeoutMs = 2000): Promise<boolean> {
  if (!isWorkerSentryConfigured()) return true;
  return Sentry.flush(timeoutMs);
}

function aiErrorDetails(err: unknown): {
  tags: Record<string, string>;
  context: Record<string, string> | null;
} {
  if (!err || typeof err !== 'object') return { tags: {}, context: null };
  const row = err as {
    timelineAi?: unknown;
    operation?: unknown;
    model?: unknown;
    causeName?: unknown;
    causeMessage?: unknown;
  };
  if (row.timelineAi !== true) return { tags: {}, context: null };
  const tags = Object.fromEntries(
    Object.entries({
      aiOperation: typeof row.operation === 'string' ? row.operation : undefined,
      aiModel: typeof row.model === 'string' ? row.model : undefined,
      aiCauseName: typeof row.causeName === 'string' ? row.causeName : undefined,
    }).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  const context =
    typeof row.causeMessage === 'string'
      ? {
          causeMessage: row.causeMessage,
        }
      : null;
  return { tags, context };
}
