import type { Db } from '@timeline/db';
import { inboundDispatcherDeps, processEmailInboundJob, ResendError } from '@timeline/shared/email';
import { QUEUE_NAMES, type EmailInboundJobData } from '@timeline/shared/queue';
import { UnrecoverableError, type Job, type Worker } from 'bullmq';

import { deferJob, startQueueWorker } from '#src/job-runner.js';

export function startEmailInboundWorker({ db }: { db: Db }): Worker<EmailInboundJobData> {
  return startQueueWorker<EmailInboundJobData, unknown>({
    queue: QUEUE_NAMES.emailInbound,
    db,
    concurrency: 2,
    process: (job, { token }) => processInboundJob(db, job, token),
    failure: { tags: () => ({ operation: 'email_inbound' }) },
  });
}

/** Injectable processing boundary also used by retry contract tests. */
export async function processInboundJob(
  db: Db,
  job: Job<EmailInboundJobData>,
  token?: string,
  process = processEmailInboundJob,
): Promise<void> {
  try {
    await process({ dispatcher: inboundDispatcherDeps(db) }, job.data);
  } catch (error) {
    if (job.attemptsStarted >= 8)
      throw new UnrecoverableError(
        error instanceof ResendError ? error.code : 'email_ingest_attempts_exhausted',
      );
    if (error instanceof ResendError) {
      if (!error.retryable) throw new UnrecoverableError(error.code);
      if (error.retryAfterMs > 0) {
        const delay = Math.max(error.retryAfterMs, 30_000 * 2 ** (job.attemptsStarted - 1));
        await deferJob(job, delay, token);
      }
    }
    throw error;
  }
}
