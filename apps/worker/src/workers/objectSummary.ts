import { type Db } from '@timeline/db';
import { queue } from '@timeline/shared';
import { NIL_UUID } from '@timeline/shared/identifiers';
import { generateAndStoreObjectSummary } from '@timeline/shared/objects';
import { withTeam } from '@timeline/shared/team-scope';
import type { Worker, Job } from 'bullmq';

import { startQueueWorker } from '#src/job-runner.js';

export interface ObjectSummaryWorkerDeps {
  db: Db;
}

function objectSummaryFailureTags(job: Pick<Job<queue.ObjectSummaryJobData>, 'data'> | undefined) {
  return {
    component: 'object_summary_worker',
    queueName: queue.QUEUE_NAMES.objectSummary,
    teamId: job?.data.teamId,
    objectId: job?.data.objectId,
  };
}

/**
 * Billing operation id for one object-summary job.
 * BullMQ retries keep `timestamp`. A refresh removes the completed job and
 * adds another with the same custom id and a new timestamp, so it must not
 * reuse the settled summary.
 */
export function objectSummaryBillingJobId(job: {
  id?: string;
  timestamp?: number;
}): string | undefined {
  if (!job.id) return undefined;
  if (typeof job.timestamp === 'number' && Number.isFinite(job.timestamp)) {
    return `${job.id}:${String(job.timestamp)}`;
  }
  return job.id;
}

export async function processObjectSummaryJob(
  deps: ObjectSummaryWorkerDeps,
  data: queue.ObjectSummaryJobData,
) {
  const scope = withTeam(deps.db, data.teamId, NIL_UUID, { skipMembershipCheck: true });
  const result = await generateAndStoreObjectSummary(deps.db, scope, data.objectId, {
    trigger: data.trigger ?? 'auto',
  });
  if (result.status === 'failed' && result.retryable) {
    throw new Error(result.reason ?? 'object_summary_failed');
  }
  return result;
}

export function startObjectSummaryWorker(
  deps: ObjectSummaryWorkerDeps,
): Worker<queue.ObjectSummaryJobData> {
  return startQueueWorker<queue.ObjectSummaryJobData, unknown>({
    queue: queue.QUEUE_NAMES.objectSummary,
    db: deps.db,
    concurrency: 2,
    billing: {
      operationClass: 'summary',
      teamId: (data) => data.teamId,
      operationJobId: objectSummaryBillingJobId,
    },
    process: (job) => processObjectSummaryJob(deps, job.data),
    failure: { tags: objectSummaryFailureTags },
  });
}
