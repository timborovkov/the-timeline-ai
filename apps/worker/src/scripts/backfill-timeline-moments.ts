import { pathToFileURL } from 'node:url';

import { closeDb, getDb, rawEvents, teams, timelineMoments, type Db } from '@timeline/db';
import { UUID_RE } from '@timeline/shared/identifiers';
import { activeWorkspaceCondition } from '@timeline/shared/platform-admin/runtime';
import {
  listTeamsWithInterruptedTimelineMomentReset,
  materializeTeamTimelineMoments,
  queueTeamTimelineMomentRebuild,
  resetTeamTimelineMoments,
  restoreTimelineMomentAliases,
  type TimelineMomentRebuildCursor,
} from '@timeline/shared/timeline-moments/materialize';
import { and, eq } from 'drizzle-orm';

const QUEUE_PAGE = 2_000;
const DRAIN_BATCH = 1_000;

function argument(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index >= 0) return process.argv[index + 1] ?? null;
  const inline = process.argv.find((value) => value.startsWith(`${name}=`));
  return inline ? inline.slice(name.length + 1) : null;
}

/**
 * Rebuilds one team's materialized moments from raw events. Queues every
 * event oldest first, then drains in time order, so chat sessions and their
 * keys come out the same on every run. `reset` drops the projection first
 * and hands the dropped moments' ids on to the rebuilt moments holding their
 * events; without it, existing moments keep their ids, aliases and headlines.
 */
export async function backfillTeamTimelineMoments(
  db: Db,
  teamId: string,
  options: { reset?: boolean } = {},
): Promise<{
  teamId: string;
  queued: number;
  processed: number;
  superseded?: true;
  inactive?: true;
}> {
  // Disabled, suspended and deleting workspaces are left alone; the writers
  // also refuse them, so one deactivated mid-run stops being written.
  if (!(await isActiveWorkspace(db, teamId))) {
    return { teamId, queued: 0, processed: 0, inactive: true };
  }
  const marker = options.reset ? await resetTeamTimelineMoments(db, teamId) : null;
  let queued = 0;
  let after: TimelineMomentRebuildCursor | null = null;
  let processed = 0;
  for (;;) {
    const page = await queueTeamTimelineMomentRebuild(db, teamId, {
      after,
      limit: QUEUE_PAGE,
    });
    queued += page.queued;
    after = page.next;
    // Drain each page before queueing the next so sessions grow in time order.
    for (;;) {
      const result = await materializeTeamTimelineMoments(db, teamId, {
        limit: DRAIN_BATCH,
        wait: true,
      });
      processed += result.processed;
      if (!result.remaining) break;
    }
    if (page.done) break;
  }
  // A reset started meanwhile for the same workspace finishes it instead, and
  // a workspace deactivated meanwhile keeps its reset marker until a rerun.
  if (marker && (await restoreTimelineMomentAliases(db, teamId, marker)) === null) {
    return { teamId, queued, processed, superseded: true };
  }
  return { teamId, queued, processed };
}

async function isActiveWorkspace(db: Db, teamId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.id, teamId), activeWorkspaceCondition(teams.id)))
    .limit(1);
  return !!row;
}

/**
 * Workspaces with events, those whose moments outlived every event (a reset
 * clears them), and those whose reset stopped after clearing them.
 */
async function teamsToBackfill(db: Db): Promise<string[]> {
  const [withEvents, withMoments, interrupted] = await Promise.all([
    db.selectDistinct({ teamId: rawEvents.teamId }).from(rawEvents),
    db.selectDistinct({ teamId: timelineMoments.teamId }).from(timelineMoments),
    listTeamsWithInterruptedTimelineMomentReset(db),
  ]);
  return [
    ...new Set([...[...withEvents, ...withMoments].map((row) => row.teamId), ...interrupted]),
  ].sort();
}

async function main(): Promise<void> {
  const db = getDb();
  const team = argument('--team');
  const all = process.argv.includes('--all');
  if (team && !UUID_RE.test(team)) throw new Error('--team must be a workspace id');
  if (!team && !all) throw new Error('Pass --team <id> or --all');
  const reset = process.argv.includes('--reset');
  const teamIds = team ? [team] : await teamsToBackfill(db);
  for (const teamId of teamIds) {
    const report = await backfillTeamTimelineMoments(db, teamId, { reset });
    process.stdout.write(`${JSON.stringify(report)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    })
    .finally(() => closeDb());
}
