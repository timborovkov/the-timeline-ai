import type { Db } from '@timeline/db';
import { queue } from '@timeline/shared';
import { childLogger } from '@timeline/shared/logger';
import {
  clearTimelineMomentHeadlineRequest,
  generateTimelineMomentHeadline,
  listDueTimelineMomentHeadlines,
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
      if (!result.locked || !result.remaining) break;
    }
  }
  // Any drain, including one on the read path, records headline requests on
  // the moment; this tick delivers the ones that have settled.
  let headlines = 0;
  for (const request of await listDueTimelineMomentHeadlines(deps.db)) {
    try {
      const job = await enqueueHeadline(
        {
          teamId: request.teamId,
          momentId: request.momentId,
          requestedAt: request.requestedAt.toISOString(),
        },
        { delayMs: 0 },
      );
      // A headline already running read older evidence; ask again next tick.
      if (!job.enqueued) continue;
      await clearTimelineMomentHeadlineRequest(deps.db, request);
      headlines++;
    } catch (err) {
      log.warn(
        { err, teamId: request.teamId, momentId: request.momentId },
        'moment headline enqueue failed',
      );
    }
  }
  return { teams: teamIds.length, processed, headlines };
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
            ...(job.data.requestedAt ? { requestedAt: new Date(job.data.requestedAt) } : {}),
          }),
  });
}
