import type { Db } from '@timeline/db';
import { queue } from '@timeline/shared';
import { childLogger } from '@timeline/shared/logger';
import {
  generateTimelineMomentHeadline,
  timelineMomentHeadlineDelayMs,
} from '@timeline/shared/timeline-moments/headlines';
import {
  listTeamsWithPendingTimelineMoments,
  materializeTeamTimelineMoments,
} from '@timeline/shared/timeline-moments/materialize';
import type { Worker } from 'bullmq';

import { startQueueWorker } from '#src/job-runner.js';

const log = childLogger('timeline-moments-worker');
/** One drain tick bounds its work so a large backlog cannot starve other teams. */
const TEAMS_PER_TICK = 25;
const BATCHES_PER_TEAM = 4;

export interface TimelineMomentsWorkerDeps {
  db: Db;
  enqueueHeadline?: typeof queue.enqueueTimelineMomentHeadlineJob;
}

export async function drainTimelineMoments(deps: TimelineMomentsWorkerDeps) {
  const enqueueHeadline = deps.enqueueHeadline ?? queue.enqueueTimelineMomentHeadlineJob;
  const teamIds = await listTeamsWithPendingTimelineMoments(deps.db, TEAMS_PER_TICK);
  let processed = 0;
  for (const teamId of teamIds) {
    for (let batch = 0; batch < BATCHES_PER_TEAM; batch++) {
      const result = await materializeTeamTimelineMoments(deps.db, teamId);
      processed += result.processed;
      for (const moment of result.changed) {
        const delayMs = timelineMomentHeadlineDelayMs(moment.family);
        if (delayMs === null) continue;
        await enqueueHeadline({ teamId, momentId: moment.id }, { delayMs }).catch(
          (err: unknown) => {
            log.warn({ err, teamId, momentId: moment.id }, 'moment headline enqueue failed');
          },
        );
      }
      if (!result.locked || !result.remaining) break;
    }
  }
  return { teams: teamIds.length, processed };
}

export function startTimelineMomentsWorker(
  deps: TimelineMomentsWorkerDeps,
): Worker<queue.TimelineMomentsJobData> {
  return startQueueWorker<queue.TimelineMomentsJobData, unknown>({
    queue: queue.QUEUE_NAMES.timelineMoments,
    db: deps.db,
    concurrency: 2,
    // Headlines are AI work billed to their team; a drain tick spans teams and calls no model.
    billing: {
      operationClass: 'presentation',
      teamId: (data) => (data.type === 'headline' ? data.teamId : undefined),
    },
    process: (job) =>
      job.data.type === 'drain'
        ? drainTimelineMoments(deps)
        : generateTimelineMomentHeadline(deps.db, {
            teamId: job.data.teamId,
            momentId: job.data.momentId,
          }),
  });
}
