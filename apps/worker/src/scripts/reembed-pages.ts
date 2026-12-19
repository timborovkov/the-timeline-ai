import {
  calendarEvents,
  type Db,
  documentChunks,
  documents,
  entities,
  facts,
  meetings,
  meetingTranscriptChunks,
  objectChanges,
  objectNotes,
  rawEvents,
} from '@timeline/db';
import { EVENT_VISIBILITIES, type EventVisibility } from '@timeline/db/contracts/workspace-access';
import { embedding, type qdrant } from '@timeline/shared';
import {
  and,
  type AnyColumn,
  asc,
  count,
  eq,
  gt,
  inArray,
  isNull,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';

import {
  incompleteRebuilds,
  incompleteRebuildSources,
  markRebuildComplete,
  type RebuildMarkerStore,
} from '#src/workers/embed-rebuild-markers.js';

export const PAGE_SIZE = 500;

interface EntityCursor {
  updatedAt: Date;
  id: string;
}

export function listReembedEntitiesPage(db: Db, teamId: string, cursor: EntityCursor | null) {
  const conditions: SQL[] = [eq(entities.teamId, teamId), isNull(entities.mergedIntoId)];
  if (cursor) {
    const after = or(
      sql`${entities.updatedAt} > ${cursor.updatedAt.toISOString()}::timestamptz`,
      and(
        sql`${entities.updatedAt} = ${cursor.updatedAt.toISOString()}::timestamptz`,
        gt(entities.id, cursor.id),
      ),
    );
    if (after) conditions.push(after);
  }
  return db
    .select({ id: entities.id, updatedAt: entities.updatedAt })
    .from(entities)
    .where(and(...conditions))
    .orderBy(asc(entities.updatedAt), asc(entities.id))
    .limit(PAGE_SIZE);
}

export async function enqueueByUpdatedAt(args: {
  budget: number;
  dryRun: boolean;
  fetchPage: (
    cursor: { updatedAt: Date; id: string } | null,
  ) => Promise<{ id: string; updatedAt: Date; visibility?: EventVisibility }[]>;
  enqueueRow: (id: string) => Promise<void>;
}): Promise<{ scanned: number; enqueued: number; byAudience: AudienceCounts }> {
  const byAudience = emptyAudienceCounts();
  if (args.budget <= 0) return { scanned: 0, enqueued: 0, byAudience };
  let cursor: { updatedAt: Date; id: string } | null = null;
  let enqueued = 0;
  let scanned = 0;
  while (enqueued < args.budget) {
    const page = await args.fetchPage(cursor);
    if (page.length === 0) break;
    for (const row of page) {
      scanned += 1;
      if (!args.dryRun) await args.enqueueRow(row.id);
      enqueued += 1;
      if (row.visibility) byAudience[row.visibility] += 1;
      if (enqueued >= args.budget) break;
    }
    const last = page[page.length - 1];
    if (!last) break;
    cursor = { updatedAt: last.updatedAt, id: last.id };
    if (page.length < PAGE_SIZE) break;
  }
  return { scanned, enqueued, byAudience };
}

interface OccurredAtCursor {
  occurredAt: Date;
  id: string;
}

// What JavaScript's String#trim removes, which is what the embedding
// renderers use to reject blank text. PostgreSQL's trim removes only spaces.
const JS_WHITESPACE =
  ' \t\n\v\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';

/** True for text the embedding renderers would not reject as blank. */
export function hasEmbeddableText(column: SQL | AnyColumn): SQL {
  return sql`length(btrim(${column}, ${JS_WHITESPACE})) > 0`;
}

// Every audience the embed worker indexes. Rows stamped with the legacy
// `embedding_skipped_reason` visibility marker are deliberately not excluded:
// they were never indexed and the worker clears the marker on success.
function reembedRawEventConditions(teamId: string): SQL[] {
  return [
    eq(rawEvents.teamId, teamId),
    // The renderer embeds nothing for blank text, such as an audio capture
    // still waiting for its transcript.
    hasEmbeddableText(rawEvents.contentText),
    sql`COALESCE(${rawEvents.sourceMetadata} ->> 'billing_enrichment_deferred', '') <> 'true'`,
    embedding.rawEventSourceEmbedded(),
  ];
}

export function listReembedRawEventsPage(db: Db, teamId: string, cursor: OccurredAtCursor | null) {
  const conditions = reembedRawEventConditions(teamId);
  if (cursor) {
    const after = or(
      sql`${rawEvents.occurredAt} > ${cursor.occurredAt.toISOString()}::timestamptz`,
      and(
        sql`${rawEvents.occurredAt} = ${cursor.occurredAt.toISOString()}::timestamptz`,
        gt(rawEvents.id, cursor.id),
      ),
    );
    if (after) conditions.push(after);
  }
  return db
    .select({
      id: rawEvents.id,
      occurredAt: rawEvents.occurredAt,
      visibility: rawEvents.visibility,
    })
    .from(rawEvents)
    .where(and(...conditions))
    .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id))
    .limit(PAGE_SIZE);
}

export function listReembedFactsPage(db: Db, teamId: string, cursor: string | null) {
  const conditions: SQL[] = [eq(facts.teamId, teamId)];
  if (cursor) conditions.push(gt(facts.id, cursor));
  return db
    .select({ id: facts.id, rawEventId: facts.rawEventId, visibility: rawEvents.visibility })
    .from(facts)
    .innerJoin(rawEvents, eq(facts.rawEventId, rawEvents.id))
    .where(and(...conditions))
    .orderBy(asc(facts.id))
    .limit(PAGE_SIZE);
}

export type AudienceCounts = Record<EventVisibility, number>;

export function emptyAudienceCounts(): AudienceCounts {
  return { team: 0, private: 0, specific_users: 0 };
}

export function formatAudienceCounts(counts: AudienceCounts): string {
  return EVENT_VISIBILITIES.map((audience) => `${audience}=${String(counts[audience])}`).join(' ');
}

interface RawEventAudienceCoverage {
  audience: EventVisibility;
  /** Rows the reembed command selects for this audience. */
  eligible: number;
  /** Rows whose last embed attempt succeeded (`embedded_at` stamped). */
  embedded: number;
  /** Rows still carrying the legacy visibility skip marker. */
  legacySkipped: number;
  /** Rows whose last embed attempt failed terminally. */
  failed: number;
}

/**
 * Postgres-side raw-event coverage per audience, read from the markers the
 * embed worker stamps. Verifies a private/specific_users backfill without
 * reading Qdrant payloads.
 */
export async function rawEventAudienceCoverage(
  db: Db,
  teamId: string,
): Promise<RawEventAudienceCoverage[]> {
  const rows = await db
    .select({
      audience: rawEvents.visibility,
      eligible: count(),
      embedded:
        sql<number>`count(*) FILTER (WHERE ${rawEvents.sourceMetadata} ? 'embedded_at')`.mapWith(
          Number,
        ),
      legacySkipped:
        sql<number>`count(*) FILTER (WHERE ${rawEvents.sourceMetadata} ? 'embedding_skipped_reason')`.mapWith(
          Number,
        ),
      failed:
        sql<number>`count(*) FILTER (WHERE ${rawEvents.sourceMetadata} ? 'embedding_failed_at')`.mapWith(
          Number,
        ),
    })
    .from(rawEvents)
    .where(and(...reembedRawEventConditions(teamId)))
    .groupBy(rawEvents.visibility);
  return EVENT_VISIBILITIES.map((audience) => {
    const row = rows.find((r) => r.audience === audience);
    return {
      audience,
      eligible: row?.eligible ?? 0,
      embedded: row?.embedded ?? 0,
      legacySkipped: row?.legacySkipped ?? 0,
      failed: row?.failed ?? 0,
    };
  });
}

// Calendar, document-chunk and meeting-chunk pages select exactly what the
// embed worker indexes (calendarEventEmbeddable, documentChunkEmbeddable,
// meetingChunkEmbeddable) and what embed-coverage counts, so a rebuilt
// collection can be gated on zero drift for these kinds.

function calendarEventConditions(teamId: string): SQL[] {
  return [eq(calendarEvents.teamId, teamId), isNull(calendarEvents.deletedAt)];
}

function docChunkConditions(teamId: string): SQL[] {
  return [
    eq(documentChunks.teamId, teamId),
    isNull(documents.deletedAt),
    hasEmbeddableText(documentChunks.text),
  ];
}

function meetingChunkConditions(teamId: string): SQL[] {
  return [
    eq(meetingTranscriptChunks.teamId, teamId),
    hasEmbeddableText(meetingTranscriptChunks.text),
  ];
}

/**
 * Every calendar event, deleted ones included: a deleted event's job removes
 * its points from the target collection, so withdrawals made while a
 * replacement collection was building do not survive there. Deleted rows
 * carry no audience, so they are not counted per audience. Pages key on the
 * immutable id: one recurrence insert can stamp more than a page of rows with
 * the same microsecond `updated_at`, which a millisecond Date cursor repeats.
 */
export function listReembedCalendarEventsPage(db: Db, teamId: string, cursor: string | null) {
  const conditions: SQL[] = [eq(calendarEvents.teamId, teamId)];
  if (cursor) conditions.push(gt(calendarEvents.id, cursor));
  return db
    .select({
      id: calendarEvents.id,
      visibility: sql<EventVisibility | null>`CASE WHEN ${calendarEvents.deletedAt} IS NULL THEN ${calendarEvents.visibility} END`,
    })
    .from(calendarEvents)
    .where(and(...conditions))
    .orderBy(asc(calendarEvents.id))
    .limit(PAGE_SIZE);
}

export type AudienceSourceKind = 'calendar_event' | 'doc_chunk' | 'meeting_chunk';

function audienceSourceRows(db: Db, teamId: string, kind: AudienceSourceKind) {
  if (kind === 'calendar_event') {
    return db
      .select({ id: calendarEvents.id, audience: calendarEvents.visibility })
      .from(calendarEvents)
      .where(and(...calendarEventConditions(teamId)));
  }
  if (kind === 'doc_chunk') {
    return db
      .select({ id: documentChunks.id, audience: documents.visibility })
      .from(documentChunks)
      .innerJoin(documents, eq(documents.id, documentChunks.documentId))
      .where(and(...docChunkConditions(teamId)));
  }
  return db
    .select({ id: meetingTranscriptChunks.id, audience: meetings.defaultVisibility })
    .from(meetingTranscriptChunks)
    .innerJoin(meetings, eq(meetings.id, meetingTranscriptChunks.meetingId))
    .where(and(...meetingChunkConditions(teamId)));
}

/** Ids of the sources of one kind that each audience should find indexed. */
export async function sourceIdsByAudience(
  db: Db,
  teamId: string,
  kind: AudienceSourceKind,
): Promise<Record<EventVisibility, string[]>> {
  const ids: Record<EventVisibility, string[]> = { team: [], private: [], specific_users: [] };
  for (const row of await audienceSourceRows(db, teamId, kind)) ids[row.audience].push(row.id);
  return ids;
}

export interface AudienceSourceDrift {
  kind: AudienceSourceKind;
  audience: EventVisibility;
  rows: number;
  sources: number;
  missing: number;
  surplus: number;
  /** Missing and surplus sources both block the cutover. */
  failed: boolean;
}

/**
 * The cutover gate's per-audience check for the kinds that reembed rebuilds
 * outside raw events: each audience's indexed ids must match its rows
 * exactly. Equal totals can hide a deleted source indexed in place of a
 * missing one, and a missing private source cannot hide behind surplus team
 * points. An outdated point with a current id and audience passes here; the
 * rebuild markers in rebuildJobStatus are what catch it.
 */
export async function audienceSourceDrift(
  db: Db,
  client: {
    listDistinctSourceIds(
      teamId: string,
      opts: { sourceKind: AudienceSourceKind; visibility: EventVisibility },
    ): Promise<string[]>;
  },
  teamId: string,
): Promise<AudienceSourceDrift[]> {
  const drift: AudienceSourceDrift[] = [];
  for (const kind of ['calendar_event', 'doc_chunk', 'meeting_chunk'] as const) {
    const expectedIds = await sourceIdsByAudience(db, teamId, kind);
    for (const audience of EVENT_VISIBILITIES) {
      const indexed = new Set(
        await client.listDistinctSourceIds(teamId, { sourceKind: kind, visibility: audience }),
      );
      const expected = new Set(expectedIds[audience]);
      const missing = [...expected].filter((id) => !indexed.has(id)).length;
      const surplus = [...indexed].filter((id) => !expected.has(id)).length;
      drift.push({
        kind,
        audience,
        rows: expected.size,
        sources: indexed.size,
        missing,
        surplus,
        failed: missing > 0 || surplus > 0,
      });
    }
  }
  return drift;
}

/** The Qdrant surface that pruning a rebuilt collection needs. */
export interface PrunableCollection {
  listDistinctSourceIds(
    teamId: string,
    opts: { sourceKind: AudienceSourceKind },
  ): Promise<string[]>;
  deletePointsForSource(input: {
    teamId: string;
    scope: AudienceSourceKind;
    sourceId: string;
    model: string;
    /** Throw unless a read after the delete finds none of the source's points. */
    verifyDeleted?: boolean;
  }): Promise<void>;
}

/**
 * Removes a rebuilt collection's chunk points whose source is gone. A chunk
 * can be indexed there and then deleted, with its document or by
 * re-extraction, and no later job names it again. The collection is listed
 * before the rows are read, so a source created meanwhile is never pruned.
 */
export async function pruneWithdrawnChunkSources(args: {
  db: Db;
  client: PrunableCollection;
  teamId: string;
  kind: 'doc_chunk' | 'meeting_chunk';
  model: string;
}): Promise<number> {
  const indexed = await args.client.listDistinctSourceIds(args.teamId, { sourceKind: args.kind });
  const expected = new Set(
    Object.values(await sourceIdsByAudience(args.db, args.teamId, args.kind)).flat(),
  );
  const withdrawn = indexed.filter((id) => !expected.has(id));
  for (const sourceId of withdrawn) {
    await args.client.deletePointsForSource({
      teamId: args.teamId,
      scope: args.kind,
      sourceId,
      model: args.model,
    });
  }
  return withdrawn.length;
}

/** Source kinds a rebuild pass marks; each maps to its `--skip-*` flag. */
export type RebuildSourceKind =
  | 'raw_event'
  | 'fact'
  | 'object'
  | 'entity'
  | 'object_note'
  | 'object_change'
  | 'calendar_event'
  | 'doc_chunk'
  | 'meeting_chunk';

function markedSource(
  data: Parameters<typeof markRebuildComplete>[2],
): { kind: RebuildSourceKind; scope: qdrant.PointScope; sourceId: string } | null {
  if (!('scope' in data) || data.scope === 'raw_event') {
    if (!('rawEventId' in data)) return null;
    if ('factId' in data && data.factId) {
      return { kind: 'fact', scope: 'fact', sourceId: data.factId };
    }
    return { kind: 'raw_event', scope: 'event', sourceId: data.rawEventId };
  }
  switch (data.scope) {
    case 'fact':
      return { kind: 'fact', scope: 'fact', sourceId: data.factId };
    case 'object':
      return { kind: 'object', scope: 'object', sourceId: data.objectId };
    case 'entity':
      return { kind: 'entity', scope: 'entity', sourceId: data.entityId };
    case 'object_note':
      return { kind: 'object_note', scope: 'object_note', sourceId: data.noteId };
    case 'object_change':
      return { kind: 'object_change', scope: 'object_change', sourceId: data.changeId };
    case 'calendar_event':
      return { kind: 'calendar_event', scope: 'calendar_event', sourceId: data.calendarEventId };
    case 'doc_chunk':
      return { kind: 'doc_chunk', scope: 'doc_chunk', sourceId: data.documentChunkId };
    case 'meeting_chunk':
      return { kind: 'meeting_chunk', scope: 'meeting_chunk', sourceId: data.meetingChunkId };
  }
}

/** The ids among `ids` that a rebuild pass of this kind still selects. */
async function selectedSourceIds(
  db: Db,
  teamId: string,
  kind: RebuildSourceKind,
  ids: string[],
): Promise<Set<string>> {
  if (kind === 'calendar_event' || kind === 'doc_chunk' || kind === 'meeting_chunk') {
    return new Set(Object.values(await sourceIdsByAudience(db, teamId, kind)).flat());
  }
  const selected = new Set<string>();
  for (let i = 0; i < ids.length; i += PAGE_SIZE) {
    const batch = ids.slice(i, i + PAGE_SIZE);
    let rows: { id: string }[];
    if (kind === 'raw_event') {
      rows = await db
        .select({ id: rawEvents.id })
        .from(rawEvents)
        .where(and(...reembedRawEventConditions(teamId), inArray(rawEvents.id, batch)));
    } else if (kind === 'fact') {
      rows = await db
        .select({ id: facts.id })
        .from(facts)
        .innerJoin(rawEvents, eq(facts.rawEventId, rawEvents.id))
        .where(and(eq(facts.teamId, teamId), inArray(facts.id, batch)));
    } else if (kind === 'object' || kind === 'entity') {
      rows = await db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, teamId),
            isNull(entities.mergedIntoId),
            inArray(entities.id, batch),
          ),
        );
    } else if (kind === 'object_note') {
      rows = await db
        .select({ id: objectNotes.id })
        .from(objectNotes)
        .where(
          and(
            eq(objectNotes.teamId, teamId),
            isNull(objectNotes.deletedAt),
            inArray(objectNotes.id, batch),
          ),
        );
    } else {
      rows = await db
        .select({ id: objectChanges.id })
        .from(objectChanges)
        .where(and(eq(objectChanges.teamId, teamId), inArray(objectChanges.id, batch)));
    }
    for (const row of rows) selected.add(row.id);
  }
  return selected;
}

/**
 * Clears the rebuild marks of sources a pass no longer selects (deleted,
 * merged, replaced or deferred), once their points are gone from the rebuilt
 * collection. No later pass names such a source, so a job for it that failed
 * every attempt would hold the gate closed for good. A source that becomes
 * selectable again is named by the next pass. A source whose points cannot be
 * confirmed gone keeps its mark, and the run stops. Run on a drained queue: a
 * job still running for the source could otherwise rewrite its points after
 * they are deleted here.
 */
export async function reconcileWithdrawnRebuildMarkers(args: {
  db: Db;
  store: RebuildMarkerStore;
  client: {
    deletePointsForSource(input: {
      teamId: string;
      scope: qdrant.PointScope;
      sourceId: string;
      model: string;
      verifyDeleted?: boolean;
    }): Promise<void>;
  };
  teamId: string;
  collection: string;
  model: string;
  /** Source kinds this run rebuilds; marks of other kinds are left alone. */
  kinds: readonly RebuildSourceKind[];
}): Promise<number> {
  const marked = new Map<
    RebuildSourceKind,
    {
      scope: qdrant.PointScope;
      sourceId: string;
      data: Parameters<typeof markRebuildComplete>[2];
    }[]
  >();
  for await (const data of incompleteRebuildSources(args.store, args.collection, args.teamId)) {
    const source = markedSource(data);
    if (!source || !args.kinds.includes(source.kind)) continue;
    const list = marked.get(source.kind) ?? [];
    list.push({ scope: source.scope, sourceId: source.sourceId, data });
    marked.set(source.kind, list);
  }
  let cleared = 0;
  for (const [kind, sources] of marked) {
    // Rows are read after the marks, so a source created meanwhile is kept.
    const selected = await selectedSourceIds(
      args.db,
      args.teamId,
      kind,
      sources.map((source) => source.sourceId),
    );
    for (const { scope, sourceId, data } of sources) {
      if (selected.has(sourceId)) continue;
      await args.client.deletePointsForSource({
        teamId: args.teamId,
        scope,
        sourceId,
        model: args.model,
        // Qdrant can acknowledge a delete before applying it, and the mark is
        // the only record left once it is cleared.
        verifyDeleted: true,
      });
      await markRebuildComplete(args.store, args.collection, data);
      cleared += 1;
    }
  }
  return cleared;
}

export function listReembedDocChunksPage(db: Db, teamId: string, cursor: string | null) {
  const conditions = docChunkConditions(teamId);
  if (cursor) conditions.push(gt(documentChunks.id, cursor));
  return db
    .select({ id: documentChunks.id, visibility: documents.visibility })
    .from(documentChunks)
    .innerJoin(documents, eq(documents.id, documentChunks.documentId))
    .where(and(...conditions))
    .orderBy(asc(documentChunks.id))
    .limit(PAGE_SIZE);
}

export function listReembedMeetingChunksPage(db: Db, teamId: string, cursor: string | null) {
  const conditions = meetingChunkConditions(teamId);
  if (cursor) conditions.push(gt(meetingTranscriptChunks.id, cursor));
  return db
    .select({ id: meetingTranscriptChunks.id, visibility: meetings.defaultVisibility })
    .from(meetingTranscriptChunks)
    .innerJoin(meetings, eq(meetings.id, meetingTranscriptChunks.meetingId))
    .where(and(...conditions))
    .orderBy(asc(meetingTranscriptChunks.id))
    .limit(PAGE_SIZE);
}

/** Walks id-keyed pages, enqueuing each row and counting it by audience. */
export async function enqueueById(args: {
  budget: number;
  dryRun: boolean;
  fetchPage: (
    cursor: string | null,
  ) => Promise<{ id: string; visibility: EventVisibility | null }[]>;
  enqueueRow: (id: string) => Promise<void>;
}): Promise<{ scanned: number; enqueued: number; byAudience: AudienceCounts }> {
  const byAudience = emptyAudienceCounts();
  if (args.budget <= 0) return { scanned: 0, enqueued: 0, byAudience };
  let cursor: string | null = null;
  let enqueued = 0;
  let scanned = 0;
  while (enqueued < args.budget) {
    const page = await args.fetchPage(cursor);
    if (page.length === 0) break;
    for (const row of page) {
      scanned += 1;
      if (!args.dryRun) await args.enqueueRow(row.id);
      enqueued += 1;
      if (row.visibility) byAudience[row.visibility] += 1;
      if (enqueued >= args.budget) break;
    }
    const last = page[page.length - 1];
    if (!last) break;
    cursor = last.id;
    if (page.length < PAGE_SIZE) break;
  }
  return { scanned, enqueued, byAudience };
}

/** The BullMQ job surface the cutover gate reads. */
export interface EmbedJobsLike {
  getJobs(
    types: ('waiting' | 'active' | 'delayed' | 'prioritized')[],
    start: number,
    end: number,
  ): Promise<({ data?: unknown } | undefined)[]>;
}

const JOB_PAGE = 1000;

/**
 * Rebuild jobs for one team and target collection still queued or running.
 * Failures are read from the rebuild markers instead: BullMQ drops failed jobs
 * after a day, which a long rebuild can outlast.
 */
export async function unfinishedTargetCollectionJobs(
  queue: EmbedJobsLike,
  teamId: string,
  collection: string,
): Promise<number> {
  let total = 0;
  for (let start = 0; ; start += JOB_PAGE) {
    const jobs = await queue.getJobs(
      ['waiting', 'active', 'delayed', 'prioritized'],
      start,
      start + JOB_PAGE - 1,
    );
    for (const job of jobs) {
      const data = job?.data as { teamId?: unknown; targetCollection?: unknown } | undefined;
      if (data?.teamId === teamId && data.targetCollection === collection) total += 1;
    }
    if (jobs.length < JOB_PAGE) return total;
  }
}

/**
 * A rebuild pass must start on a drained queue. Marks are per source, so an
 * older job for a source still running when a later pass re-marks it would
 * clear the later mark when it finishes, even if the later job never runs.
 */
export async function assertRebuildDrained(
  queue: EmbedJobsLike,
  teamId: string,
  collection: string,
): Promise<void> {
  const unfinished = await unfinishedTargetCollectionJobs(queue, teamId, collection);
  if (unfinished > 0) {
    throw new Error(
      `${String(unfinished)} rebuild jobs for this team and ${collection} are still queued or running; rerun once they finish`,
    );
  }
}

/** The Redis commands a rebuild pass lease uses. */
export interface RebuildPassLockStore {
  set(key: string, value: string, px: 'PX', ttlMs: number, nx: 'NX'): Promise<unknown>;
  eval(script: string, numKeys: number, ...args: (string | number)[]): Promise<unknown>;
}

const RENEW_IF_OWNED =
  "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('pexpire',KEYS[1],ARGV[2]) else return 0 end";
const RELEASE_IF_OWNED =
  "if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) else return 0 end";

/**
 * Runs one targeted rebuild pass under a lease for its team and collection.
 * The drain check alone admits two passes that start together; both would
 * mark the same sources, and the older job would clear the later mark. The
 * lease is taken before the drain check and renewed while the pass enqueues;
 * `assertHeld` throws once it is lost, so a pass stops queueing as soon as
 * another could have started.
 */
export async function withRebuildPassLock<T>(
  store: RebuildPassLockStore,
  teamId: string,
  collection: string,
  run: (assertHeld: () => void) => Promise<T>,
  timing: { ttlMs: number; renewMs: number } = { ttlMs: 60_000, renewMs: 15_000 },
): Promise<T> {
  const key = `timeline:embed-rebuild-pass:${collection}:${teamId}`;
  const token = crypto.randomUUID();
  // Expiry is counted from before each request, so a reply that arrives late
  // cannot extend the lease past when Redis may already have dropped it.
  const lease = { lost: false, expiresAt: Date.now() + timing.ttlMs };
  if (!(await store.set(key, token, 'PX', timing.ttlMs, 'NX'))) {
    throw new Error(
      `another rebuild pass for this team and ${collection} is running; rerun once it finishes`,
    );
  }
  const heartbeat = setInterval(() => {
    const requestedAt = Date.now();
    store.eval(RENEW_IF_OWNED, 1, key, token, timing.ttlMs).then(
      (renewed) => {
        if (renewed) lease.expiresAt = Math.max(lease.expiresAt, requestedAt + timing.ttlMs);
        else lease.lost = true;
      },
      () => {
        lease.lost = true;
      },
    );
  }, timing.renewMs);
  const assertHeld = () => {
    if (lease.lost || Date.now() >= lease.expiresAt) {
      lease.lost = true;
      throw new Error(`rebuild pass lease for ${collection} was lost`);
    }
  };
  try {
    assertHeld();
    const result = await run(assertHeld);
    assertHeld();
    return result;
  } finally {
    clearInterval(heartbeat);
    await store.eval(RELEASE_IF_OWNED, 1, key, token).catch(() => undefined);
  }
}

/**
 * The cutover gate's rebuild check for one team and collection: it passes only
 * when no rebuild job is queued and every source the rebuild marked has since
 * had a job succeed.
 */
export async function rebuildJobStatus(
  queue: EmbedJobsLike,
  store: RebuildMarkerStore,
  teamId: string,
  collection: string,
): Promise<{ unfinished: number; incomplete: number; examples: string[]; passes: boolean }> {
  const unfinished = await unfinishedTargetCollectionJobs(queue, teamId, collection);
  const { count, examples } = await incompleteRebuilds(store, collection, teamId);
  return { unfinished, incomplete: count, examples, passes: unfinished === 0 && count === 0 };
}
