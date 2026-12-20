import type { Db } from '@timeline/db';
import { queue } from '@timeline/shared';
import {
  createCostBearingPauseReader,
  isExpectedBillingAdmissionFailure,
  readSweepPageWithUsage,
  type CostBearingPauseReader,
} from '@timeline/shared/billing';
import { childLogger } from '@timeline/shared/logger';
import {
  clearTimelineMomentHeadlineRequest,
  generateTimelineMomentHeadline,
  listDueTimelineMomentHeadlines,
  restoreTimelineMomentHeadlineRequest,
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
// The drain runs every few seconds; billing is read at most this often per workspace.
const USAGE_PAUSE_RECHECK_MS = 60_000;

export interface TimelineMomentsWorkerDeps {
  db: Db;
  enqueueHeadline?: typeof queue.enqueueTimelineMomentHeadlineJob;
  /** Kept across ticks by the worker so billing is not read on every drain. */
  usage?: CostBearingPauseReader;
  generateHeadline?: typeof generateTimelineMomentHeadline;
  /**
   * Workspaces whose last headline was refused for spent usage. The pause
   * check reads recorded spend, while admission also counts the job's hold, so
   * near a cap the check says active while every job is refused. Until one
   * headline is admitted, a drain sends only one per workspace.
   */
  refusedTeams?: Set<string>;
}

export function runTimelineMomentHeadline(
  deps: TimelineMomentsWorkerDeps,
  data: { teamId: string; momentId: string; requestedAt?: string },
) {
  const generate = deps.generateHeadline ?? generateTimelineMomentHeadline;
  return generate(deps.db, {
    teamId: data.teamId,
    momentId: data.momentId,
    ...(data.requestedAt ? { requestedAt: new Date(data.requestedAt) } : {}),
  });
}

/**
 * Wraps a headline job including its billing admission, which refuses before
 * the job body runs. The drain cleared the request when it queued the job, so
 * a refusal for spent usage puts it back and marks the workspace paused; the
 * next drain leaves it waiting instead of queueing it again.
 */
export async function withTimelineMomentHeadlineRefusal<R>(
  deps: TimelineMomentsWorkerDeps,
  data: { teamId: string; momentId: string; requestedAt?: string },
  run: () => Promise<R>,
): Promise<R> {
  try {
    const result = await run();
    deps.refusedTeams?.delete(data.teamId);
    return result;
  } catch (err) {
    if (isExpectedBillingAdmissionFailure(err)) {
      await restoreTimelineMomentHeadlineRequest(deps.db, {
        teamId: data.teamId,
        momentId: data.momentId,
        requestedAt: data.requestedAt ? new Date(data.requestedAt) : new Date(),
      });
      deps.usage?.markPaused(data.teamId);
      deps.refusedTeams?.add(data.teamId);
    }
    throw err;
  }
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
  // A headline job for a paused workspace is refused after its request was
  // cleared, losing the headline. The request stays on the moment instead and
  // is delivered on the first drain after usage returns.
  const usage = deps.usage ?? createCostBearingPauseReader(deps.db);
  const due = await readSweepPageWithUsage(usage, (excludeTeamIds) =>
    listDueTimelineMomentHeadlines(deps.db, { excludeTeamIds }),
  );
  let headlines = 0;
  const probed = new Set<string>();
  for (const request of due) {
    if (deps.refusedTeams?.has(request.teamId)) {
      if (probed.has(request.teamId)) continue;
      probed.add(request.teamId);
    }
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
  workerDeps: TimelineMomentsWorkerDeps,
): Worker<queue.TimelineMomentsJobData> {
  const deps = {
    ...workerDeps,
    usage:
      workerDeps.usage ??
      createCostBearingPauseReader(workerDeps.db, { maxAgeMs: USAGE_PAUSE_RECHECK_MS }),
    refusedTeams: workerDeps.refusedTeams ?? new Set<string>(),
  };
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
        : runTimelineMomentHeadline(deps, job.data),
    wrap: (job, run) =>
      job.data.type === 'headline' ? withTimelineMomentHeadlineRefusal(deps, job.data, run) : run(),
  });
}
