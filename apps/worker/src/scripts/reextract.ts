/**
 * Re-extraction script. Walks raw_events for a team and enqueues an extract
 * job for any row that lacks facts at the current model_version. Idempotent:
 * rows already at the current version are skipped; the worker itself also
 * re-checks before doing any LLM work.
 *
 * Pagination is cursor-based on (occurred_at, id) so the script reliably
 * processes every event for the team, not just the first --limit. The
 * --limit flag now caps total enqueues, not the SELECT page size.
 *
 * Usage:
 *   bun run --filter @timeline/worker reextract -- --team=<teamId> [--limit=N] [--dry-run]
 *
 * Requires DATABASE_URL and REDIS_URL. OPENROUTER_API_KEY is required at
 * extraction time (in the worker), not here.
 */
import { getDb, rawEvents } from '@timeline/db';
import { queue } from '@timeline/shared';
import { currentExtractionModelVersions } from '@timeline/shared/extraction-model-version';
import { UUID_RE } from '@timeline/shared/identifiers';
import { and, asc, eq, gt, isNotNull, or, type SQL, sql } from 'drizzle-orm';

import { cliOptions, exitWithUsage, positiveInt, runScript } from '#src/scripts/cli.js';

const PAGE_SIZE = 500;

function parseArgs(): { teamId: string; limit: number; dryRun: boolean } {
  let teamId: string | undefined;
  let limit = Number.POSITIVE_INFINITY;
  let dryRun = false;
  for (const { name, value } of cliOptions()) {
    if (name === 'team' && value !== undefined) teamId = value;
    // An invalid --limit is ignored and the walk stays unbounded.
    else if (name === 'limit' && value !== undefined) limit = positiveInt(value) ?? limit;
    else if (name === 'dry-run' && value === undefined) dryRun = true;
  }
  if (!teamId || !UUID_RE.test(teamId)) {
    exitWithUsage('Usage: reextract --team=<uuid> [--limit=N] [--dry-run]');
  }
  return { teamId, limit, dryRun };
}

async function main(): Promise<void> {
  const { teamId, limit, dryRun } = parseArgs();
  const modelVersions = currentExtractionModelVersions();
  console.log(
    `[reextract] team=${teamId} modelVersions=${modelVersions.join(',')} limit=${
      Number.isFinite(limit) ? limit : 'unbounded'
    } dryRun=${dryRun}`,
  );

  const db = getDb();
  let cursor: { occurredAt: Date; id: string } | null = null;
  let enqueued = 0;
  let scanned = 0;

  while (enqueued < limit) {
    const conditions: SQL[] = [eq(rawEvents.teamId, teamId), isNotNull(rawEvents.contentText)];
    if (cursor) {
      // Compound cursor: rows strictly after (occurredAt, id) of the last
      // row we saw. The composite ordering keeps the pagination stable
      // across ties on occurredAt (id is unique).
      const cursorClause = or(
        sql`${rawEvents.occurredAt} > ${cursor.occurredAt.toISOString()}::timestamptz`,
        and(
          sql`${rawEvents.occurredAt} = ${cursor.occurredAt.toISOString()}::timestamptz`,
          gt(rawEvents.id, cursor.id),
        ),
      );
      if (cursorClause) conditions.push(cursorClause);
    }

    // Filter by the metadata stamp in SQL so we never enqueue a job the
    // worker would just skip. Mirrors the worker's idempotency check: a row
    // whose source_metadata.extraction_model_version already matches any
    // current extraction route does not need re-processing — including
    // zero-fact runs, which a facts-existence check would falsely re-enqueue.
    const currentVersionValues = modelVersions.map((version) => sql`${version}`);
    const stampCondition = sql`COALESCE(${rawEvents.sourceMetadata} ->> 'extraction_model_version', '') NOT IN (${sql.join(currentVersionValues, sql`, `)})`;
    conditions.push(stampCondition);
    conditions.push(
      sql`COALESCE(${rawEvents.sourceMetadata} ->> 'billing_enrichment_deferred', '') <> 'true'`,
    );

    const page: { id: string; occurredAt: Date }[] = await db
      .select({ id: rawEvents.id, occurredAt: rawEvents.occurredAt })
      .from(rawEvents)
      .where(and(...conditions))
      .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id))
      .limit(PAGE_SIZE);

    if (page.length === 0) break;

    for (const row of page) {
      scanned += 1;
      if (!dryRun) {
        await queue.enqueueExtractJob({ rawEventId: row.id, teamId });
      }
      enqueued += 1;
      if (enqueued >= limit) break;
    }

    const last = page[page.length - 1];
    if (!last) break;
    cursor = { occurredAt: last.occurredAt, id: last.id };
    if (page.length < PAGE_SIZE) break;
  }

  console.log(
    `[reextract] done. scanned=${scanned} enqueued=${enqueued}${
      dryRun ? ' (dry-run, no jobs queued)' : ''
    }`,
  );
}

runScript('reextract', main);
