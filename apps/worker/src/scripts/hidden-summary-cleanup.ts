import { pathToFileURL } from 'node:url';

import { getDb, objectSummaries, type Db } from '@timeline/db';
import { NIL_UUID, UUID_RE } from '@timeline/shared/identifiers';
import { listSummariesWithHiddenSources, removeAndRebuildSummary } from '@timeline/shared/objects';
import { withTeam } from '@timeline/shared/team-scope';

import { cliOptions, exitWithUsage, runScript } from '#src/scripts/cli.js';

const USAGE = 'Usage: hidden-summary-cleanup -- (--team=<uuid> | --all) [--execute]';

/**
 * One-time cleanup of object summaries written from messages that were hidden or
 * removed later. Run it after the worker that stores only current summaries is
 * live: an older worker can put a deleted summary back.
 */
export async function cleanUpHiddenSummaries(
  db: Db,
  teamId: string,
  options: { execute: boolean },
): Promise<{ teamId: string; found: number; removed: number; failed: number }> {
  const scope = withTeam(db, teamId, NIL_UUID, { skipMembershipCheck: true });
  const summaries = await listSummariesWithHiddenSources(db, scope);
  let removed = 0;
  let failed = 0;
  if (options.execute) {
    for (const summary of summaries) {
      try {
        await removeAndRebuildSummary(db, scope, summary);
        removed += 1;
      } catch (error) {
        failed += 1;
        console.error('summary cleanup failed', { teamId, entityId: summary.entityId, error });
      }
    }
  }
  return { teamId, found: summaries.length, removed, failed };
}

async function main(): Promise<void> {
  let team: string | undefined;
  let all = false;
  let execute = false;
  for (const option of cliOptions()) {
    if (option.raw === '--') continue;
    if (option.name === 'team' && option.value && UUID_RE.test(option.value)) team = option.value;
    else if (option.raw === '--all') all = true;
    else if (option.raw === '--execute') execute = true;
    else exitWithUsage(USAGE);
  }
  if (Boolean(team) === all) exitWithUsage(USAGE);

  const db = getDb();
  const teamIds = team
    ? [team]
    : (await db.selectDistinct({ teamId: objectSummaries.teamId }).from(objectSummaries)).map(
        (row) => row.teamId,
      );
  const total = { mode: execute ? 'execute' : 'dry-run', found: 0, removed: 0, failed: 0 };
  for (const teamId of teamIds) {
    const report = await cleanUpHiddenSummaries(db, teamId, { execute });
    total.found += report.found;
    total.removed += report.removed;
    total.failed += report.failed;
    if (report.found > 0) process.stdout.write(`${JSON.stringify(report)}\n`);
  }
  process.stdout.write(`${JSON.stringify(total)}\n`);
  if (total.failed > 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runScript('hidden-summary-cleanup', main);
}
