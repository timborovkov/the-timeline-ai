import {
  calendarEvents,
  type Db,
  documentChunks,
  documents,
  entities,
  facts,
  meetings,
  meetingTranscriptChunks,
  rawEvents,
} from '@timeline/db';
import { EVENT_VISIBILITIES, type EventVisibility } from '@timeline/db/contracts/workspace-access';
import { and, asc, count, eq, gt, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';

import { incompleteRebuilds, type RebuildMarkerStore } from '#src/workers/embed-rebuild-markers.js';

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

// Every audience the embed worker indexes. Rows stamped with the legacy
// `embedding_skipped_reason` visibility marker are deliberately not excluded:
// they were never indexed and the worker clears the marker on success.
function reembedRawEventConditions(teamId: string): SQL[] {
  return [
    eq(rawEvents.teamId, teamId),
    isNotNull(rawEvents.contentText),
    sql`COALESCE(${rawEvents.sourceMetadata} ->> 'billing_enrichment_deferred', '') <> 'true'`,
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
    sql`length(trim(${documentChunks.text})) > 0`,
  ];
}

function meetingChunkConditions(teamId: string): SQL[] {
  return [
    eq(meetingTranscriptChunks.teamId, teamId),
    sql`length(trim(${meetingTranscriptChunks.text})) > 0`,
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

/** Ids of the calendar events each audience should find indexed. */
export async function calendarEventIdsByAudience(
  db: Db,
  teamId: string,
): Promise<Record<EventVisibility, string[]>> {
  const rows = await db
    .select({ id: calendarEvents.id, audience: calendarEvents.visibility })
    .from(calendarEvents)
    .where(and(...calendarEventConditions(teamId)));
  const ids: Record<EventVisibility, string[]> = { team: [], private: [], specific_users: [] };
  for (const row of rows) ids[row.audience].push(row.id);
  return ids;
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

function audienceCounts(rows: { audience: EventVisibility; n: number }[]): AudienceCounts {
  const counts = emptyAudienceCounts();
  for (const row of rows) counts[row.audience] = row.n;
  return counts;
}

/**
 * Indexable calendar, document-chunk and meeting-chunk rows per audience —
 * the rows `reembed` enqueues for these kinds — for a per-audience
 * completeness check against a collection.
 */
export async function audienceSourceRowCounts(
  db: Db,
  teamId: string,
): Promise<Record<'calendar_event' | 'doc_chunk' | 'meeting_chunk', AudienceCounts>> {
  const [calendar, docs, meetingRows] = await Promise.all([
    db
      .select({ audience: calendarEvents.visibility, n: count() })
      .from(calendarEvents)
      .where(and(...calendarEventConditions(teamId)))
      .groupBy(calendarEvents.visibility),
    db
      .select({ audience: documents.visibility, n: count() })
      .from(documentChunks)
      .innerJoin(documents, eq(documents.id, documentChunks.documentId))
      .where(and(...docChunkConditions(teamId)))
      .groupBy(documents.visibility),
    db
      .select({ audience: meetings.defaultVisibility, n: count() })
      .from(meetingTranscriptChunks)
      .innerJoin(meetings, eq(meetings.id, meetingTranscriptChunks.meetingId))
      .where(and(...meetingChunkConditions(teamId)))
      .groupBy(meetings.defaultVisibility),
  ]);
  return {
    calendar_event: audienceCounts(calendar),
    doc_chunk: audienceCounts(docs),
    meeting_chunk: audienceCounts(meetingRows),
  };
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
