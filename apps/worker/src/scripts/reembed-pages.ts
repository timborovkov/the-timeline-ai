import { type Db, entities, facts, rawEvents } from '@timeline/db';
import { EVENT_VISIBILITIES, type EventVisibility } from '@timeline/db/contracts/workspace-access';
import { and, asc, count, eq, gt, isNotNull, isNull, or, type SQL, sql } from 'drizzle-orm';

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
  ) => Promise<{ id: string; updatedAt: Date }[]>;
  enqueueRow: (id: string) => Promise<void>;
}): Promise<{ scanned: number; enqueued: number }> {
  if (args.budget <= 0) return { scanned: 0, enqueued: 0 };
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
      if (enqueued >= args.budget) break;
    }
    const last = page[page.length - 1];
    if (!last) break;
    cursor = { updatedAt: last.updatedAt, id: last.id };
    if (page.length < PAGE_SIZE) break;
  }
  return { scanned, enqueued };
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
