import { type Db } from '@timeline/db';
import { queue } from '@timeline/shared';
import { NIL_UUID } from '@timeline/shared/identifiers';
import { withTeam } from '@timeline/shared/team-scope';
import { generateAndStoreTimelineMomentPresentation } from '@timeline/shared/timeline-moments/generation';
import type { Worker, Job } from 'bullmq';

import { startQueueWorker } from '#src/job-runner.js';

export interface TimelineMomentPresentationWorkerDeps {
  db: Db;
}

function timelineMomentPresentationFailureTags(
  job: Pick<Job<queue.TimelineMomentPresentationJobData>, 'data'> | undefined,
) {
  return {
    component: 'timeline_moment_presentation_worker',
    queueName: queue.QUEUE_NAMES.timelineMomentPresentation,
    teamId: job?.data.teamId,
    momentKey: job?.data.cacheKey.momentKey,
  };
}

export async function processTimelineMomentPresentationJob(
  deps: TimelineMomentPresentationWorkerDeps,
  data: queue.TimelineMomentPresentationJobData,
) {
  const scope =
    data.userId === NIL_UUID
      ? withTeam(deps.db, data.teamId, data.userId, { skipMembershipCheck: true })
      : withTeam(deps.db, data.teamId, data.userId);
  return generateAndStoreTimelineMomentPresentation(deps.db, scope, {
    rawEventIds: data.rawEventIds,
    cacheKey: data.cacheKey,
  });
}

export function startTimelineMomentPresentationWorker(
  deps: TimelineMomentPresentationWorkerDeps,
): Worker<queue.TimelineMomentPresentationJobData> {
  return startQueueWorker<queue.TimelineMomentPresentationJobData, unknown>({
    queue: queue.QUEUE_NAMES.timelineMomentPresentation,
    db: deps.db,
    concurrency: 2,
    billing: { operationClass: 'presentation', teamId: (data) => data.teamId },
    process: (job) => processTimelineMomentPresentationJob(deps, job.data),
    failure: { tags: timelineMomentPresentationFailureTags },
  });
}
