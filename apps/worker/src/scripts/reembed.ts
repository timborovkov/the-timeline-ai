/**
 * Re-embed script (Phase 5 + Phase 8 follow-ups).
 *
 * Walks every source kind for a team and enqueues embed jobs:
 *   - raw_events (event-body scope), every audience the worker indexes —
 *     team, private and specific_users — including rows stamped with the
 *     legacy visibility skip marker
 *   - facts (statement scope), every audience of their parent raw event
 *   - entities (canonical name + aliases — Phase 8)
 *   - workspace objects (narrative — Phase 8)
 *   - object_notes (body — Phase 8)
 *   - object_changes (narrative summary — Phase 8)
 *   - calendar events, document chunks and meeting-transcript chunks, every
 *     audience, so a replacement collection holds every source kind; with
 *     --target-collection, chunk points whose source is gone are pruned
 *
 * Mirrors the reextract script shape:
 *   - cursor-based pagination — stable across ties
 *   - --team is required; cross-team re-embed is intentionally out of scope
 *   - --limit caps total enqueues; the SELECT page size is fixed
 *   - --dry-run prints what would happen without enqueueing
 *   - --target-collection writes points into a named collection
 *   - --skip-* flags omit a specific kind
 *
 * Idempotency comes from deterministic Qdrant point ids
 * (sha256(scope:sourceId:model)). Re-running this script is safe.
 *
 * Requires DATABASE_URL and REDIS_URL.
 *
 * Usage:
 *   bun run --filter @timeline/worker reembed -- \
 *     --team=<uuid> \
 *     [--target-collection=<name>] \
 *     [--limit=N] [--dry-run] \
 *     [--skip-events] [--skip-facts] [--skip-objects] [--skip-notes] [--skip-changes] [--skip-entities]
 *     [--skip-calendar] [--skip-documents] [--skip-meetings]
 */
import {
  getDb,
  objectChanges as objectChangesTable,
  objectNotes as objectNotesTable,
} from '@timeline/db';
import { getEnv, llm, qdrant, queue } from '@timeline/shared';
import { UUID_RE } from '@timeline/shared/identifiers';
import { closeAllRedisConnections, getRedisConnection } from '@timeline/shared/redis';
import { and, asc, eq, gt, isNull, or, type SQL, sql } from 'drizzle-orm';

import { cliOptions, exitWithUsage, positiveInt, runScript } from '#src/scripts/cli.js';
import {
  assertRebuildDrained,
  type AudienceCounts,
  emptyAudienceCounts,
  enqueueById,
  enqueueByUpdatedAt,
  formatAudienceCounts,
  listReembedCalendarEventsPage,
  listReembedDocChunksPage,
  listReembedEntitiesPage,
  listReembedFactsPage,
  listReembedMeetingChunksPage,
  listReembedRawEventsPage,
  PAGE_SIZE,
  pruneWithdrawnChunkSources,
  reconcileWithdrawnRebuildMarkers,
  type RebuildSourceKind,
  withRebuildPassLock,
} from '#src/scripts/reembed-pages.js';
import { enqueueRebuildJob } from '#src/workers/embed-rebuild-markers.js';

function targetOpts(args: Args): { targetCollection?: string } {
  return args.targetCollection ? { targetCollection: args.targetCollection } : {};
}

// Throws once a rebuild pass has lost its lease, so a pass another run may
// have taken over stops queueing.
let passHeld: () => void = () => undefined;

/** Every job goes through here so a rebuild marks its source before queueing. */
function enqueueJob(data: queue.EmbedJobData): Promise<void> {
  passHeld();
  return enqueueRebuildJob(
    getRedisConnection('request'),
    getEnv().QDRANT_COLLECTION,
    data,
    queue.enqueueEmbedJob,
  );
}

interface Args {
  teamId: string;
  limit: number;
  dryRun: boolean;
  targetCollection?: string;
  skipEvents: boolean;
  skipFacts: boolean;
  skipObjects: boolean;
  skipNotes: boolean;
  skipChanges: boolean;
  skipEntities: boolean;
  skipCalendar: boolean;
  skipDocuments: boolean;
  skipMeetings: boolean;
}

function parseArgs(): Args {
  let teamId: string | undefined;
  let limit = Number.POSITIVE_INFINITY;
  let dryRun = false;
  let targetCollection: string | undefined;
  let skipEvents = false;
  let skipFacts = false;
  let skipObjects = false;
  let skipNotes = false;
  let skipChanges = false;
  let skipEntities = false;
  let skipCalendar = false;
  let skipDocuments = false;
  let skipMeetings = false;
  for (const { name, value } of cliOptions()) {
    if (name === 'team' && value !== undefined) teamId = value;
    else if (name === 'limit' && value !== undefined) limit = positiveInt(value) ?? limit;
    else if (name === 'target-collection' && value !== undefined) targetCollection = value;
    else if (value !== undefined) continue;
    else if (name === 'dry-run') dryRun = true;
    else if (name === 'skip-events') skipEvents = true;
    else if (name === 'skip-facts') skipFacts = true;
    else if (name === 'skip-objects') skipObjects = true;
    else if (name === 'skip-notes') skipNotes = true;
    else if (name === 'skip-changes') skipChanges = true;
    else if (name === 'skip-entities') skipEntities = true;
    else if (name === 'skip-calendar') skipCalendar = true;
    else if (name === 'skip-documents') skipDocuments = true;
    else if (name === 'skip-meetings') skipMeetings = true;
  }
  if (!teamId || !UUID_RE.test(teamId)) {
    exitWithUsage(
      'Usage: reembed --team=<uuid> [--target-collection=<name>] [--limit=N] [--dry-run]\n' +
        '                 [--skip-events] [--skip-facts] [--skip-objects] [--skip-notes] [--skip-changes] [--skip-entities]\n' +
        '                 [--skip-calendar] [--skip-documents] [--skip-meetings]',
    );
  }
  const result: Args = {
    teamId,
    limit,
    dryRun,
    skipEvents,
    skipFacts,
    skipObjects,
    skipNotes,
    skipChanges,
    skipEntities,
    skipCalendar,
    skipDocuments,
    skipMeetings,
  };
  if (targetCollection) result.targetCollection = targetCollection;
  return result;
}

function rebuiltKinds(args: Args): RebuildSourceKind[] {
  const skipped: Partial<Record<RebuildSourceKind, boolean>> = {
    raw_event: args.skipEvents,
    fact: args.skipFacts,
    object: args.skipObjects,
    object_note: args.skipNotes,
    object_change: args.skipChanges,
    entity: args.skipEntities,
    calendar_event: args.skipCalendar,
    doc_chunk: args.skipDocuments,
    meeting_chunk: args.skipMeetings,
  };
  const kinds: RebuildSourceKind[] = [
    'raw_event',
    'fact',
    'object',
    'entity',
    'object_note',
    'object_change',
    'calendar_event',
    'doc_chunk',
    'meeting_chunk',
  ];
  return kinds.filter((kind) => !skipped[kind]);
}

interface PhaseResult {
  scanned: number;
  enqueued: number;
}

interface AudiencePhaseResult extends PhaseResult {
  byAudience: AudienceCounts;
}

async function enqueueEvents(args: Args, budget: number): Promise<AudiencePhaseResult> {
  const byAudience = emptyAudienceCounts();
  if (budget <= 0) return { scanned: 0, enqueued: 0, byAudience };
  const db = getDb();
  let cursor: { occurredAt: Date; id: string } | null = null;
  let enqueued = 0;
  let scanned = 0;

  while (enqueued < budget) {
    const page = await listReembedRawEventsPage(db, args.teamId, cursor);
    if (page.length === 0) break;

    for (const row of page) {
      scanned += 1;
      if (!args.dryRun) {
        const job: queue.EmbedRawEventJobData = {
          scope: 'raw_event',
          rawEventId: row.id,
          teamId: args.teamId,
        };
        if (args.targetCollection) job.targetCollection = args.targetCollection;
        await enqueueJob(job);
      }
      enqueued += 1;
      byAudience[row.visibility] += 1;
      if (enqueued >= budget) break;
    }
    const last = page[page.length - 1];
    if (!last) break;
    cursor = { occurredAt: last.occurredAt, id: last.id };
    if (page.length < PAGE_SIZE) break;
  }
  return { scanned, enqueued, byAudience };
}

async function enqueueFacts(args: Args, budget: number): Promise<AudiencePhaseResult> {
  const byAudience = emptyAudienceCounts();
  if (budget <= 0) return { scanned: 0, enqueued: 0, byAudience };
  const db = getDb();
  let cursor: string | null = null;
  let enqueued = 0;
  let scanned = 0;

  while (enqueued < budget) {
    const page = await listReembedFactsPage(db, args.teamId, cursor);
    if (page.length === 0) break;

    for (const row of page) {
      scanned += 1;
      if (!args.dryRun) {
        const job: queue.EmbedFactJobData = {
          scope: 'fact',
          rawEventId: row.rawEventId,
          teamId: args.teamId,
          factId: row.id,
        };
        if (args.targetCollection) job.targetCollection = args.targetCollection;
        await enqueueJob(job);
      }
      enqueued += 1;
      byAudience[row.visibility] += 1;
      if (enqueued >= budget) break;
    }
    const last = page[page.length - 1];
    if (!last) break;
    cursor = last.id;
    if (page.length < PAGE_SIZE) break;
  }
  return { scanned, enqueued, byAudience };
}

async function enqueueObjects(args: Args, budget: number): Promise<PhaseResult> {
  const db = getDb();
  return enqueueByUpdatedAt({
    budget,
    dryRun: args.dryRun,
    fetchPage: (cursor) => listReembedEntitiesPage(db, args.teamId, cursor),
    async enqueueRow(id) {
      await enqueueJob({ scope: 'object', teamId: args.teamId, objectId: id, ...targetOpts(args) });
    },
  });
}

async function enqueueEntities(args: Args, budget: number): Promise<PhaseResult> {
  const db = getDb();
  return enqueueByUpdatedAt({
    budget,
    dryRun: args.dryRun,
    fetchPage: (cursor) => listReembedEntitiesPage(db, args.teamId, cursor),
    async enqueueRow(id) {
      await enqueueJob({ scope: 'entity', teamId: args.teamId, entityId: id, ...targetOpts(args) });
    },
  });
}

async function enqueueNotes(args: Args, budget: number): Promise<PhaseResult> {
  const db = getDb();
  return enqueueByUpdatedAt({
    budget,
    dryRun: args.dryRun,
    async fetchPage(cursor) {
      const conditions: SQL[] = [
        eq(objectNotesTable.teamId, args.teamId),
        isNull(objectNotesTable.deletedAt),
      ];
      if (cursor) {
        const c = or(
          sql`${objectNotesTable.updatedAt} > ${cursor.updatedAt.toISOString()}::timestamptz`,
          and(
            sql`${objectNotesTable.updatedAt} = ${cursor.updatedAt.toISOString()}::timestamptz`,
            gt(objectNotesTable.id, cursor.id),
          ),
        );
        if (c) conditions.push(c);
      }
      return db
        .select({ id: objectNotesTable.id, updatedAt: objectNotesTable.updatedAt })
        .from(objectNotesTable)
        .where(and(...conditions))
        .orderBy(asc(objectNotesTable.updatedAt), asc(objectNotesTable.id))
        .limit(PAGE_SIZE);
    },
    async enqueueRow(id) {
      await enqueueJob({
        scope: 'object_note',
        teamId: args.teamId,
        noteId: id,
        ...targetOpts(args),
      });
    },
  });
}

async function enqueueChanges(args: Args, budget: number): Promise<PhaseResult> {
  // object_changes is append-only — page by (changedAt, id). The shared
  // enqueueByUpdatedAt helper keys on `updatedAt`, so adapt the shape.
  if (budget <= 0) return { scanned: 0, enqueued: 0 };
  const db = getDb();
  let cursor: { changedAt: Date; id: string } | null = null;
  let enqueued = 0;
  let scanned = 0;
  while (enqueued < budget) {
    const conditions: SQL[] = [eq(objectChangesTable.teamId, args.teamId)];
    if (cursor) {
      const c = or(
        sql`${objectChangesTable.changedAt} > ${cursor.changedAt.toISOString()}::timestamptz`,
        and(
          sql`${objectChangesTable.changedAt} = ${cursor.changedAt.toISOString()}::timestamptz`,
          gt(objectChangesTable.id, cursor.id),
        ),
      );
      if (c) conditions.push(c);
    }
    const page: { id: string; changedAt: Date }[] = await db
      .select({ id: objectChangesTable.id, changedAt: objectChangesTable.changedAt })
      .from(objectChangesTable)
      .where(and(...conditions))
      .orderBy(asc(objectChangesTable.changedAt), asc(objectChangesTable.id))
      .limit(PAGE_SIZE);
    if (page.length === 0) break;
    for (const row of page) {
      scanned += 1;
      if (!args.dryRun) {
        await enqueueJob({
          scope: 'object_change',
          teamId: args.teamId,
          changeId: row.id,
          ...targetOpts(args),
        });
      }
      enqueued += 1;
      if (enqueued >= budget) break;
    }
    const last = page[page.length - 1];
    if (!last) break;
    cursor = { changedAt: last.changedAt, id: last.id };
    if (page.length < PAGE_SIZE) break;
  }
  return { scanned, enqueued };
}

async function enqueueCalendarEvents(args: Args, budget: number): Promise<AudiencePhaseResult> {
  const db = getDb();
  return enqueueById({
    budget,
    dryRun: args.dryRun,
    fetchPage: (cursor) => listReembedCalendarEventsPage(db, args.teamId, cursor),
    async enqueueRow(id) {
      await enqueueJob({
        scope: 'calendar_event',
        teamId: args.teamId,
        calendarEventId: id,
        ...targetOpts(args),
      });
    },
  });
}

async function enqueueDocChunks(args: Args, budget: number): Promise<AudiencePhaseResult> {
  const db = getDb();
  return enqueueById({
    budget,
    dryRun: args.dryRun,
    fetchPage: (cursor) => listReembedDocChunksPage(db, args.teamId, cursor),
    async enqueueRow(id) {
      await enqueueJob({
        scope: 'doc_chunk',
        teamId: args.teamId,
        documentChunkId: id,
        ...targetOpts(args),
      });
    },
  });
}

async function enqueueMeetingChunks(args: Args, budget: number): Promise<AudiencePhaseResult> {
  const db = getDb();
  return enqueueById({
    budget,
    dryRun: args.dryRun,
    fetchPage: (cursor) => listReembedMeetingChunksPage(db, args.teamId, cursor),
    async enqueueRow(id) {
      await enqueueJob({
        scope: 'meeting_chunk',
        teamId: args.teamId,
        meetingChunkId: id,
        ...targetOpts(args),
      });
    },
  });
}

async function main(): Promise<void> {
  const args = parseArgs();
  console.log(
    `[reembed] team=${args.teamId} target=${args.targetCollection ?? '(default)'} limit=${
      Number.isFinite(args.limit) ? args.limit : 'unbounded'
    } skip={events:${args.skipEvents},facts:${args.skipFacts},objects:${args.skipObjects},notes:${args.skipNotes},changes:${args.skipChanges},entities:${args.skipEntities},calendar:${args.skipCalendar},documents:${args.skipDocuments},meetings:${args.skipMeetings}} dryRun=${args.dryRun}`,
  );
  const collection = args.targetCollection;
  const totalEnqueued =
    collection && !args.dryRun
      ? await withRebuildPassLock(
          getRedisConnection('request'),
          args.teamId,
          collection,
          (assertHeld) => {
            passHeld = assertHeld;
            return runPass(args);
          },
        )
      : await runPass(args);

  await closeAllRedisConnections();
  console.log(
    `[reembed] done. total enqueued=${totalEnqueued}${args.dryRun ? ' (dry-run, no jobs queued)' : ''}`,
  );
}

/** One pass: drain check and reconciliation for a rebuild, then every phase. */
async function runPass(args: Args): Promise<number> {
  if (args.targetCollection && !args.dryRun) {
    await assertRebuildDrained(queue.getEmbedQueue(), args.teamId, args.targetCollection);
    // Only a drained queue makes the marks final enough to clear.
    const cleared = await reconcileWithdrawnRebuildMarkers({
      db: getDb(),
      store: getRedisConnection('request'),
      client: qdrant.getQdrantClient({ collection: args.targetCollection, requireExisting: true }),
      teamId: args.teamId,
      collection: args.targetCollection,
      model: llm.TIMELINE_MODELS.embedding.id,
      kinds: rebuiltKinds(args),
    });
    console.log(`[reembed] withdrawn source marks cleared in ${args.targetCollection}: ${cleared}`);
  }

  function remaining(used: number): number {
    if (!Number.isFinite(args.limit)) return Number.POSITIVE_INFINITY;
    return Math.max(0, args.limit - used);
  }

  let totalEnqueued = 0;

  const events = args.skipEvents
    ? { scanned: 0, enqueued: 0, byAudience: emptyAudienceCounts() }
    : await enqueueEvents(args, remaining(totalEnqueued));
  totalEnqueued += events.enqueued;
  console.log(
    `[reembed] events scanned=${events.scanned} enqueued=${events.enqueued} by audience: ${formatAudienceCounts(events.byAudience)}`,
  );

  const facts = args.skipFacts
    ? { scanned: 0, enqueued: 0, byAudience: emptyAudienceCounts() }
    : await enqueueFacts(args, remaining(totalEnqueued));
  totalEnqueued += facts.enqueued;
  console.log(
    `[reembed] facts scanned=${facts.scanned} enqueued=${facts.enqueued} by audience: ${formatAudienceCounts(facts.byAudience)}`,
  );

  const objs = args.skipObjects
    ? { scanned: 0, enqueued: 0 }
    : await enqueueObjects(args, remaining(totalEnqueued));
  totalEnqueued += objs.enqueued;
  console.log(`[reembed] objects scanned=${objs.scanned} enqueued=${objs.enqueued}`);

  const notes = args.skipNotes
    ? { scanned: 0, enqueued: 0 }
    : await enqueueNotes(args, remaining(totalEnqueued));
  totalEnqueued += notes.enqueued;
  console.log(`[reembed] notes scanned=${notes.scanned} enqueued=${notes.enqueued}`);

  const changes = args.skipChanges
    ? { scanned: 0, enqueued: 0 }
    : await enqueueChanges(args, remaining(totalEnqueued));
  totalEnqueued += changes.enqueued;
  console.log(`[reembed] changes scanned=${changes.scanned} enqueued=${changes.enqueued}`);

  const ents = args.skipEntities
    ? { scanned: 0, enqueued: 0 }
    : await enqueueEntities(args, remaining(totalEnqueued));
  totalEnqueued += ents.enqueued;
  console.log(`[reembed] entities scanned=${ents.scanned} enqueued=${ents.enqueued}`);

  const skippedPhase = { scanned: 0, enqueued: 0, byAudience: emptyAudienceCounts() };
  const audiencePhases: [string, boolean, typeof enqueueCalendarEvents][] = [
    ['calendar events', args.skipCalendar, enqueueCalendarEvents],
    ['document chunks', args.skipDocuments, enqueueDocChunks],
    ['meeting chunks', args.skipMeetings, enqueueMeetingChunks],
  ];
  for (const [label, skip, run] of audiencePhases) {
    const phase = skip ? skippedPhase : await run(args, remaining(totalEnqueued));
    totalEnqueued += phase.enqueued;
    console.log(
      `[reembed] ${label} scanned=${phase.scanned} enqueued=${phase.enqueued} by audience: ${formatAudienceCounts(phase.byAudience)}`,
    );
  }

  // A chunk indexed in the target collection and then deleted is never named
  // by a later page, so its points would survive the cutover. The active
  // collection is cleaned by the deletion paths themselves.
  if (args.targetCollection && !args.dryRun) {
    const client = qdrant.getQdrantClient({
      collection: args.targetCollection,
      requireExisting: true,
    });
    const prunable: ['doc_chunk' | 'meeting_chunk', boolean][] = [
      ['doc_chunk', args.skipDocuments],
      ['meeting_chunk', args.skipMeetings],
    ];
    for (const [kind, skip] of prunable) {
      if (skip) continue;
      const pruned = await pruneWithdrawnChunkSources({
        db: getDb(),
        client,
        teamId: args.teamId,
        kind,
        model: llm.TIMELINE_MODELS.embedding.id,
      });
      console.log(`[reembed] ${kind} sources pruned from ${args.targetCollection}: ${pruned}`);
    }
  }
  return totalEnqueued;
}

runScript('reembed', main);
