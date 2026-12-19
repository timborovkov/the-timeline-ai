/**
 * Approval dedupe script. Scans a team's active/retryable approval queue and
 * supersedes stale duplicate pending or failed retryable items using the same
 * reconciliation path the app runs for new suggestions. Apply mode may call AI
 * adjudication for ambiguous same-day timed calendar proposals, copy duplicate
 * evidence, and record merge history on the survivor; dry-run stays
 * deterministic and can undercount apply-mode results.
 *
 * Usage:
 *   bun run --filter @timeline/worker dedupe-approvals -- --team=<teamId> [--limit=N] [--apply]
 *
 * Defaults to dry-run. Pass --apply to write superseded approval state.
 * Requires DATABASE_URL.
 */
import { getDb } from '@timeline/db';
import { withTeam } from '@timeline/shared';
import { NIL_UUID, UUID_RE } from '@timeline/shared/identifiers';

import { cliOptions, exitWithUsage, positiveInt, runScript } from '#src/scripts/cli.js';

const PSEUDO_USER = NIL_UUID;

function parseArgs(): { teamId: string; limit: number; dryRun: boolean } {
  let teamId: string | undefined;
  let limit = 2000;
  let dryRun = true;

  for (const { name, value } of cliOptions()) {
    if (name === 'team' && value !== undefined) teamId = value;
    else if (name === 'limit' && value !== undefined) {
      limit = positiveInt(value) ?? exitWithUsage('Invalid --limit. Use a positive integer.');
    } else if (name === 'apply' && value === undefined) dryRun = false;
    else if (name === 'dry-run' && value === undefined) dryRun = true;
  }

  if (!teamId || !UUID_RE.test(teamId)) {
    exitWithUsage('Usage: dedupe-approvals --team=<uuid> [--limit=N] [--apply]');
  }

  return { teamId, limit, dryRun };
}

async function main(): Promise<void> {
  const { teamId, limit, dryRun } = parseArgs();
  console.log(
    `[dedupe-approvals] team=${teamId} limit=${limit} mode=${dryRun ? 'dry-run' : 'apply'}`,
  );

  const db = getDb();
  const scope = withTeam(db, teamId, PSEUDO_USER, { skipMembershipCheck: true });
  const result = await scope.suggestions.reconcileDuplicatePendingApprovals({ dryRun, limit });

  console.log(
    `[dedupe-approvals] scanned=${result.scanned} superseded=${result.superseded}${
      dryRun ? ' (dry-run, no rows changed)' : ''
    }`,
  );
  for (const pair of result.pairs.slice(0, 50)) {
    console.log(
      `[dedupe-approvals] ${pair.supersededItemId} -> ${pair.survivorItemId} (${pair.reason})`,
    );
  }
  if (result.pairs.length > 50) {
    console.log(`[dedupe-approvals] ... ${result.pairs.length - 50} more`);
  }
}

runScript('dedupe-approvals', main);
