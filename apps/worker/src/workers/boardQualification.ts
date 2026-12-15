import type { Db } from '@timeline/db';
import { childLogger, queue } from '@timeline/shared';
import {
  createCostBearingPauseReader,
  isBillingAdmissionError,
  readSweepPageWithUsage,
  type CostBearingPauseReader,
} from '@timeline/shared/billing';
import { runGuardedJob } from '@timeline/shared/platform-admin/runtime';
import { withTeam } from '@timeline/shared/team-scope';
import { UnrecoverableError } from 'bullmq';

import { startQueueWorker, withWorkerAiBilling } from '#src/job-runner.js';
import { captureWorkerException } from '#src/monitoring.js';
import { discoverBoardQualificationRequests } from '#src/workers/boardQualification-discovery.js';

const log = childLogger('worker:board-qualification');

// The tick runs every few seconds; billing is read at most this often per workspace.
const USAGE_PAUSE_RECHECK_MS = 60_000;

/**
 * Billing refuses a paused workspace's request and leaves it due, so it would
 * be retried on every claim expiry. Its requests wait instead, without hiding
 * other workspaces behind them, and run once usage returns.
 */
function discoverRunnableRequests(db: Db, usage: CostBearingPauseReader) {
  return readSweepPageWithUsage(usage, (excludeTeamIds) =>
    discoverBoardQualificationRequests(db, new Date(), excludeTeamIds),
  );
}

async function qualifyDiscoveredRequests(db: Db, usage: CostBearingPauseReader): Promise<void> {
  // Global discovery reads routing metadata only; all tenant work uses the real member scope.
  const requests = await discoverRunnableRequests(db, usage);
  for (const request of requests) {
    const permit = await queue
      .getQueueRedisConnection()
      .set(`board-qualification:rate:${request.teamId}`, '1', 'EX', 30, 'NX');
    if (!permit) continue;
    const scope = withTeam(db, request.teamId, request.userId);
    try {
      await runGuardedJob(
        request,
        () =>
          withWorkerAiBilling(db, request.teamId, 'suggestion', () =>
            scope.boardQualification.processRequest(request.id, undefined, request.version),
          ),
        db,
      );
    } catch (error) {
      // Global poll: skip this team for the tick rather than failing the whole job.
      if (isBillingAdmissionError(error) && error.code === 'costly_worker_busy') {
        log.warn(
          { requestId: request.id, teamId: request.teamId },
          'board qualification skipped; billing worker busy',
        );
        continue;
      }
      if (isBillingAdmissionError(error) || error instanceof UnrecoverableError) throw error;
      // Keep customer/model text out of operational logs. Durable retry state is inspectable.
      log.warn(
        {
          requestId: request.id,
          teamId: request.teamId,
          errorName: error instanceof Error ? error.name : typeof error,
        },
        'board qualification failed; request stays retryable',
      );
      await scope.boardQualification
        .failRequest(request.id, request.version)
        .catch((failError: unknown) => {
          log.error(
            { requestId: request.id, teamId: request.teamId, err: failError },
            'board qualification failure could not be recorded',
          );
          captureWorkerException(failError, {
            component: 'board_qualification',
            operation: 'fail_request',
          });
        });
    }
  }
}

export function startBoardQualificationWorker({
  db,
  usage = createCostBearingPauseReader(db, { maxAgeMs: USAGE_PAUSE_RECHECK_MS }),
}: {
  db: Db;
  usage?: CostBearingPauseReader;
}) {
  return startQueueWorker({
    queue: queue.QUEUE_NAMES.boardQualification,
    db,
    concurrency: 1,
    process: () => qualifyDiscoveredRequests(db, usage),
  });
}
