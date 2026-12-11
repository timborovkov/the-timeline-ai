import { calendarEvents, type Db } from '@timeline/db';
import { childLogger, queue, withTeam } from '@timeline/shared';
import { NIL_UUID } from '@timeline/shared/identifiers';
import {
  activeWorkspaceCondition,
  isInactiveWorkspaceError,
  principalIsActive,
} from '@timeline/shared/platform-admin/runtime';
import type { Worker } from 'bullmq';
import { and, asc, gt, isNotNull, isNull, type SQL } from 'drizzle-orm';

import { startQueueWorker } from '#src/job-runner.js';
import { processCalendarMaintenance } from '#src/workers/calendarMaintenance.js';

const PSEUDO_USER = NIL_UUID;
const TEAM_PAGE_SIZE = 1000;
const log = childLogger('worker:calendar-recurrence');

interface CalendarRecurrenceWorkerDeps {
  db: Db;
}

export async function processCalendarRecurrenceTick(
  deps: CalendarRecurrenceWorkerDeps,
  jobId: string | undefined = 'manual',
): Promise<{ materialized: number }> {
  let materialized = 0;
  let lastTeamId: string | null = null;
  let pageCount = 0;

  for (;;) {
    const conditions: SQL[] = [
      activeWorkspaceCondition(calendarEvents.teamId),
      isNotNull(calendarEvents.rrule),
      isNull(calendarEvents.recurringParentId),
      isNull(calendarEvents.deletedAt),
    ];
    if (lastTeamId) conditions.push(gt(calendarEvents.teamId, lastTeamId));

    const teams = await deps.db
      .selectDistinct({ teamId: calendarEvents.teamId })
      .from(calendarEvents)
      .where(and(...conditions))
      .orderBy(asc(calendarEvents.teamId))
      .limit(TEAM_PAGE_SIZE);

    pageCount += 1;
    for (const row of teams) {
      if (!(await principalIsActive(deps.db, row.teamId))) continue;
      const scope = withTeam(deps.db, row.teamId, PSEUDO_USER, { skipMembershipCheck: true });
      try {
        materialized += await scope.calendar.materializeRecurringEvents();
      } catch (error) {
        if (!isInactiveWorkspaceError(error)) throw error;
      }
    }

    if (teams.length < TEAM_PAGE_SIZE) break;
    lastTeamId = teams[teams.length - 1]?.teamId ?? null;
    if (!lastTeamId) break;
  }
  log.info({ jobId, materialized, pageCount }, 'calendar recurrence materialization complete');
  return { materialized };
}

export function startCalendarRecurrenceWorker(
  deps: CalendarRecurrenceWorkerDeps,
): Worker<queue.CalendarRecurrenceJobData> {
  return startQueueWorker<queue.CalendarRecurrenceJobData, unknown>({
    queue: queue.QUEUE_NAMES.calendarRecurrence,
    db: deps.db,
    concurrency: 1,
    process: (job) =>
      job.name === 'calendar-maintenance'
        ? processCalendarMaintenance(deps.db)
        : processCalendarRecurrenceTick(deps, job.id),
  });
}
