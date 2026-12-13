/**
 * Embed coverage audit.
 *
 * For a given team, count rows in each source-of-truth table (filtered to
 * what the embed worker actually indexes) and compare against the count of
 * distinct Qdrant source ids carrying that `source_kind` payload value. Reports per-kind
 * drift. Exits non-zero when drift exceeds the threshold so a CI / cron run
 * can fail loudly.
 *
 * What "drift" means here: source rows that exist but have no corresponding
 * Qdrant source (source count < row count). The reverse — Qdrant sources with
 * no source row — can happen briefly between a soft-delete and a deletion
 * sweep, and is not flagged as an error.
 *
 * Row counts span every audience the worker indexes (team, private,
 * specific_users). Raw events are also checked per audience from the markers
 * the worker stamps; any row still carrying the legacy visibility skip marker
 * fails the audit until reembed has run and the queue has drained.
 *
 * Caveats:
 *   - raw_event / fact pre-Phase-8 points lack the `source_kind` payload
 *     field. Until those points are re-upserted (run reembed), the count for
 *     those kinds will under-report. The audit prints a hint when this
 *     happens. Phase 8 kinds (object, object_note, object_change, entity)
 *     always stamp source_kind, so their counts are reliable.
 *
 * Calendar events, document chunks and meeting chunks are also compared per
 * audience against Qdrant sources with zero tolerance: any audience with
 * fewer sources than rows fails, and so does any calendar audience whose
 * indexed ids differ from its rows.
 * Pass --collection to audit a replacement collection before cutover, or a
 * previous collection before rolling back to it.
 *
 * Usage:
 *   bun run --filter @timeline/worker embed-coverage -- --team=<uuid> \
 *     [--threshold=0.01]   # default 1%
 *     [--collection=<name>]   # default QDRANT_COLLECTION
 */
import {
  calendarEvents,
  closeDb,
  documentChunks,
  documents,
  entities as entitiesTable,
  facts as factsTable,
  getDb,
  meetings as meetingsTable,
  meetingTranscriptChunks,
  objectChanges as objectChangesTable,
  objectNotes as objectNotesTable,
  rawEvents,
} from '@timeline/db';
import { EVENT_VISIBILITIES } from '@timeline/db/contracts/workspace-access';
import { qdrant, queue as queues } from '@timeline/shared';
import { UUID_RE } from '@timeline/shared/identifiers';
import { closeAllRedisConnections, getRedisConnection } from '@timeline/shared/redis';
import { and, count, eq, isNotNull, isNull, ne, not, or, sql } from 'drizzle-orm';

import {
  audienceSourceRowCounts,
  calendarEventIdsByAudience,
  rawEventAudienceCoverage,
  unfinishedTargetCollectionJobs,
} from '#src/scripts/reembed-pages.js';
import { incompleteRebuilds } from '#src/workers/embed-rebuild-markers.js';

interface Args {
  teamId: string;
  threshold: number;
  collection?: string;
}

function parseArgs(): Args {
  let teamId: string | undefined;
  let threshold = 0.01;
  let collection: string | undefined;
  for (const arg of process.argv.slice(2)) {
    if (arg.startsWith('--team=')) teamId = arg.slice('--team='.length);
    else if (arg === '--collection' || arg.startsWith('--collection=')) {
      // An unset shell variable must not silently audit the active collection.
      collection = arg.slice('--collection='.length).trim();
      if (!collection) {
        console.error('embed-coverage: --collection needs a collection name');
        process.exit(2);
      }
    } else if (arg.startsWith('--threshold=')) {
      const v = Number.parseFloat(arg.slice('--threshold='.length));
      if (Number.isFinite(v) && v >= 0) threshold = v;
    }
  }
  if (!teamId || !UUID_RE.test(teamId)) {
    console.error('Usage: embed-coverage --team=<uuid> [--threshold=0.01] [--collection=<name>]');
    process.exit(2);
  }
  return collection ? { teamId, threshold, collection } : { teamId, threshold };
}

interface KindReport {
  kind: qdrant.SourceKind;
  rows: number;
  sources: number;
}

async function countTeamRows(teamId: string): Promise<Record<qdrant.SourceKind, number>> {
  const db = getDb();
  // Rows awaiting accepted-source admission are intentionally unindexed and
  // `reembed` skips them too, so counting them would report permanent drift.
  const billingAdmitted = sql`COALESCE(${rawEvents.sourceMetadata} ->> 'billing_enrichment_deferred', '') <> 'true'`;
  // entities backs both `object` and `entity` source kinds — same row, two
  // point types. One query feeds both counts.
  const [
    rawEventRows,
    factRows,
    entityRows,
    noteRows,
    changeRows,
    docChunkRows,
    meetingChunkRows,
    integrationEventRows,
    calendarEventRows,
  ] = await Promise.all([
    db
      .select({ n: count() })
      .from(rawEvents)
      // Integration rows are indexed as `integration_event`, counted below.
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          isNotNull(rawEvents.contentText),
          ne(rawEvents.source, 'integration'),
          billingAdmitted,
        ),
      ),
    db
      .select({ n: count() })
      .from(factsTable)
      .innerJoin(rawEvents, eq(factsTable.rawEventId, rawEvents.id))
      .where(eq(factsTable.teamId, teamId)),
    db
      .select({ n: count() })
      .from(entitiesTable)
      .where(and(eq(entitiesTable.teamId, teamId), isNull(entitiesTable.mergedIntoId))),
    db
      .select({ n: count() })
      .from(objectNotesTable)
      .where(and(eq(objectNotesTable.teamId, teamId), isNull(objectNotesTable.deletedAt))),
    // Mirror buildObjectChangePlan: rows with field starting `__` AND no
    // operator `note` are intentionally skipped by the worker (the parent
    // raw_events row carries the human narrative). Counting them would
    // create permanent positive drift for healthy teams.
    db
      .select({ n: count() })
      .from(objectChangesTable)
      .where(
        and(
          eq(objectChangesTable.teamId, teamId),
          or(
            not(sql`${objectChangesTable.field} LIKE '\\_\\_%' ESCAPE '\\'`),
            isNotNull(objectChangesTable.note),
          ),
        ),
      ),
    // Phase 9 doc_chunk: chunks whose parent document is active (not
    // soft-deleted) and non-empty after trimming, in every audience. Mirrors
    // documentChunkEmbeddable — soft-deleted docs and empty chunks are
    // intentionally not in Qdrant, so excluding them keeps drift honest.
    db
      .select({ n: count() })
      .from(documentChunks)
      .innerJoin(documents, eq(documents.id, documentChunks.documentId))
      .where(
        and(
          eq(documentChunks.teamId, teamId),
          isNull(documents.deletedAt),
          sql`length(trim(${documentChunks.text})) > 0`,
        ),
      ),
    // Phase 10 meeting_chunk: non-empty chunks in every meeting audience.
    db
      .select({ n: count() })
      .from(meetingTranscriptChunks)
      .innerJoin(meetingsTable, eq(meetingsTable.id, meetingTranscriptChunks.meetingId))
      .where(
        and(
          eq(meetingTranscriptChunks.teamId, teamId),
          sql`length(trim(${meetingTranscriptChunks.text})) > 0`,
        ),
      ),
    // Phase 11 integration_event: raw_events whose source is 'integration',
    // which Qdrant indexes as source_kind='integration_event'.
    db
      .select({ n: count() })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          isNotNull(rawEvents.contentText),
          eq(rawEvents.source, 'integration'),
          billingAdmitted,
        ),
      ),
    // Phase 11 calendar_event: active calendar events in every audience.
    db
      .select({ n: count() })
      .from(calendarEvents)
      .where(and(eq(calendarEvents.teamId, teamId), isNull(calendarEvents.deletedAt))),
  ]);

  const entityCount = entityRows[0]?.n ?? 0;
  return {
    raw_event: rawEventRows[0]?.n ?? 0,
    fact: factRows[0]?.n ?? 0,
    object: entityCount,
    object_note: noteRows[0]?.n ?? 0,
    object_change: changeRows[0]?.n ?? 0,
    entity: entityCount,
    doc_chunk: docChunkRows[0]?.n ?? 0,
    meeting_chunk: meetingChunkRows[0]?.n ?? 0,
    integration_event: integrationEventRows[0]?.n ?? 0,
    calendar_event: calendarEventRows[0]?.n ?? 0,
  };
}

async function main(): Promise<void> {
  const args = parseArgs();
  console.log(
    `[embed-coverage] team=${args.teamId} threshold=${args.threshold} collection=${args.collection ?? '(active)'}`,
  );

  const rowCounts = await countTeamRows(args.teamId);
  // A named collection must already exist: auditing must never create one.
  const client = args.collection
    ? qdrant.getQdrantClient({ collection: args.collection, requireExisting: true })
    : qdrant.getQdrantClient();
  const kinds: qdrant.SourceKind[] = [
    'raw_event',
    'fact',
    'object',
    'object_note',
    'object_change',
    'entity',
    'doc_chunk',
    'meeting_chunk',
    'integration_event',
    'calendar_event',
  ];
  const reports: KindReport[] = [];
  for (const kind of kinds) {
    const sources = await client.countDistinctSources(args.teamId, { sourceKind: kind });
    reports.push({ kind, rows: rowCounts[kind], sources });
  }

  let exitCode = 0;
  console.log('');
  console.log('kind            rows        sources     drift   drift%');
  console.log('-----------     ---------   ---------   -----   ------');
  for (const r of reports) {
    const drift = r.rows - r.sources;
    const driftPct = r.rows > 0 ? drift / r.rows : 0;
    const flag = drift > 0 && driftPct > args.threshold ? '⚠' : ' ';
    console.log(
      `${flag} ${r.kind.padEnd(13)} ${String(r.rows).padStart(9)}   ${String(r.sources).padStart(9)}   ${String(drift).padStart(5)}   ${(driftPct * 100).toFixed(2).padStart(5)}%`,
    );
    if (drift > 0 && driftPct > args.threshold) exitCode = 1;
  }

  // Kinds that reembed rebuilds outside raw events: every audience must be
  // fully present, so a missing private calendar event cannot hide behind
  // surplus team points. Calendar ids must match exactly: equal totals can
  // still hide a deleted event indexed in place of a missing one.
  const audienceRows = await audienceSourceRowCounts(getDb(), args.teamId);
  const calendarIds = await calendarEventIdsByAudience(getDb(), args.teamId);
  console.log('');
  console.log('source audience                    rows     sources   missing   surplus');
  for (const kind of ['calendar_event', 'doc_chunk', 'meeting_chunk'] as const) {
    for (const audience of EVENT_VISIBILITIES) {
      const rows = audienceRows[kind][audience];
      let sources: number;
      let missing: number;
      let surplus: number;
      if (kind === 'calendar_event') {
        const indexed = new Set(
          await client.listDistinctSourceIds(args.teamId, {
            sourceKind: kind,
            visibility: audience,
          }),
        );
        const expected = new Set(calendarIds[audience]);
        sources = indexed.size;
        missing = [...expected].filter((id) => !indexed.has(id)).length;
        surplus = [...indexed].filter((id) => !expected.has(id)).length;
      } else {
        sources = await client.countDistinctSources(args.teamId, {
          sourceKind: kind,
          visibility: audience,
        });
        missing = Math.max(0, rows - sources);
        surplus = Math.max(0, sources - rows);
      }
      const failed = missing > 0 || (kind === 'calendar_event' && surplus > 0);
      console.log(
        `${failed ? '⚠' : ' '} ${`${kind}/${audience}`.padEnd(30)} ${String(rows).padStart(7)}   ${String(sources).padStart(9)}   ${String(missing).padStart(7)}   ${String(surplus).padStart(7)}`,
      );
      if (failed) exitCode = 1;
    }
  }

  // Qdrant source counts above span every audience, so a private gap can hide
  // behind team rows. Raw events carry worker markers; check them per audience.
  const audiences = await rawEventAudienceCoverage(getDb(), args.teamId);
  if (args.collection) {
    const queue = queues.getEmbedQueue();
    const unfinished = await unfinishedTargetCollectionJobs(queue, args.teamId, args.collection);
    await queue.close();
    const failures = await incompleteRebuilds(
      getRedisConnection('request'),
      args.collection,
      args.teamId,
    );
    console.log('');
    console.log(
      `rebuild jobs for ${args.collection}: unfinished=${unfinished} incomplete=${failures.count}`,
    );
    for (const example of failures.examples) console.log(`  incomplete source ${example}`);
    if (unfinished > 0 || failures.count > 0) exitCode = 1;
    // The markers describe the active collection; a shadow rebuild does not
    // stamp them. Count the named collection's raw-event sources instead.
    console.log('');
    console.log('raw_event audience   eligible     sources    missing');
    for (const a of audiences) {
      let sources = 0;
      for (const sourceKind of ['raw_event', 'integration_event'] as const) {
        sources += await client.countDistinctSources(args.teamId, {
          sourceKind,
          visibility: a.audience,
        });
      }
      const missing = Math.max(0, a.eligible - sources);
      const failed = missing > 0 && missing / Math.max(1, a.eligible) > args.threshold;
      console.log(
        `${failed ? '⚠' : ' '} ${a.audience.padEnd(18)} ${String(a.eligible).padStart(9)}   ${String(sources).padStart(9)}   ${String(missing).padStart(8)}`,
      );
      if (failed) exitCode = 1;
    }
    return finish(args, exitCode);
  }
  console.log('');
  console.log('raw_event audience   eligible    embedded    pending   legacy-skip   failed');
  for (const a of audiences) {
    // Pending is informational: rows queued now, or indexed before the worker
    // stamped `embedded_at`, have no marker yet.
    const pending = a.eligible - a.embedded;
    const flagged = a.legacySkipped > 0 || a.failed > 0;
    console.log(
      `${flagged ? '⚠' : ' '} ${a.audience.padEnd(18)} ${String(a.eligible).padStart(9)}   ${String(a.embedded).padStart(9)}   ${String(pending).padStart(7)}   ${String(a.legacySkipped).padStart(11)}   ${String(a.failed).padStart(6)}`,
    );
    if (flagged) exitCode = 1;
  }
  return finish(args, exitCode);
}

async function finish(args: Args, exitCode: number): Promise<void> {
  console.log('');
  if (exitCode !== 0) {
    console.log(
      `[embed-coverage] drift exceeded threshold. Run: bun run --filter @timeline/worker reembed -- --team=${args.teamId}${args.collection ? ` --target-collection=${args.collection}` : ''}`,
    );
  } else {
    console.log('[embed-coverage] coverage within threshold');
  }

  await closeDb();
  await closeAllRedisConnections();
  process.exit(exitCode);
}

main().catch((err: unknown) => {
  console.error('[embed-coverage] failed', err);
  process.exit(1);
});
