import {
  type Db,
  rawEvents,
  teamCalendarSettings,
  timelineMomentEvents,
  timelineMomentRefreshQueue,
  timelineMoments,
  users,
} from '@timeline/db';
import { DEFAULT_WORKSPACE_TIMEZONE } from '@timeline/db/contracts/workspace-time';
import { and, asc, count, desc, eq, gte, inArray, lte, max, min, sql } from 'drizzle-orm';

import {
  chatSessionKey,
  chooseChatSession,
  momentVisibilityScope,
  timelineMomentAssignment,
  visibilityScopeToken,
  type MomentVisibilityScope,
  type TimelineMomentFamily,
} from '#src/timeline-moments/assignment.js';
import { parentRawEventId, type TimelineMomentEvent } from '#src/timeline-moments/index.js';
import {
  presentMaterializedMoment,
  type MaterializedMomentMetadata,
} from '#src/timeline-moments/materialized.js';

type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Executor = Db | DbTx;
type RawEventRow = typeof rawEvents.$inferSelect;

/** Presentation reads only the newest members of a very large moment. */
const PRESENTATION_EVENT_LIMIT = 200;
const SESSION_GAP_SQL_MS = 10 * 60 * 1000;

export interface ChangedTimelineMoment {
  id: string;
  family: TimelineMomentFamily;
  eventCount: number;
  endedAt: Date;
}

export interface MaterializeTimelineMomentsResult {
  /** False when another materializer held the team lock; nothing was processed. */
  locked: boolean;
  processed: number;
  remaining: boolean;
  changed: ChangedTimelineMoment[];
}

function isActive(event: Pick<RawEventRow, 'sourceMetadata'>): boolean {
  const deleted = (event.sourceMetadata as Record<string, unknown> | null)?.deleted;
  return deleted !== true && deleted !== 'true';
}

function toMomentEvent(row: RawEventRow): TimelineMomentEvent {
  return {
    id: row.id,
    teamId: row.teamId,
    authorUserId: row.authorUserId,
    contentText: row.contentText,
    contentAudioUrl: row.contentAudioUrl,
    occurredAt: row.occurredAt,
    createdAt: row.createdAt,
    visibility: row.visibility,
    visibilityUserIds: row.visibilityUserIds,
    visibilityOwnerUserId: row.visibilityOwnerUserId,
    sourceMetadata: row.sourceMetadata,
    source: row.source,
  };
}

function scopeOfMoment(row: {
  visibility: MomentVisibilityScope['visibility'];
  visibilityOwnerUserId: string | null;
  visibilityAuthorUserId: string | null;
  visibilityUserIds: string[] | null;
}): MomentVisibilityScope {
  return {
    visibility: row.visibility,
    visibilityOwnerUserId: row.visibilityOwnerUserId,
    visibilityAuthorUserId: row.visibilityAuthorUserId,
    visibilityUserIds: row.visibilityUserIds ? [...row.visibilityUserIds].sort() : null,
  };
}

async function teamTimezone(tx: Executor, teamId: string): Promise<string> {
  const [row] = await tx
    .select({ timezone: teamCalendarSettings.defaultTimezone })
    .from(teamCalendarSettings)
    .where(eq(teamCalendarSettings.teamId, teamId))
    .limit(1);
  return row?.timezone ?? DEFAULT_WORKSPACE_TIMEZONE;
}

function createMaterializer(tx: Executor, teamId: string, timezone: string) {
  const dirty = new Set<string>();
  /** Where events left each moment for; an emptied moment hands its keys on. */
  const movedTo = new Map<string, Set<string>>();

  function recordMove(from: string | undefined, to: string): void {
    if (!from || from === to) return;
    const targets = movedTo.get(from) ?? new Set<string>();
    targets.add(to);
    movedTo.set(from, targets);
  }

  async function currentLink(eventId: string) {
    const [row] = await tx
      .select({
        momentId: timelineMomentEvents.momentId,
        momentKey: timelineMoments.momentKey,
        groupScope: timelineMoments.groupScope,
      })
      .from(timelineMomentEvents)
      .innerJoin(timelineMoments, eq(timelineMoments.id, timelineMomentEvents.momentId))
      .where(
        and(eq(timelineMomentEvents.teamId, teamId), eq(timelineMomentEvents.rawEventId, eventId)),
      )
      .limit(1);
    return row ?? null;
  }

  async function unlink(eventId: string, momentId: string): Promise<void> {
    await tx
      .delete(timelineMomentEvents)
      .where(
        and(eq(timelineMomentEvents.teamId, teamId), eq(timelineMomentEvents.rawEventId, eventId)),
      );
    dirty.add(momentId);
  }

  async function attach(momentId: string, event: RawEventRow): Promise<void> {
    await tx
      .insert(timelineMomentEvents)
      .values({ teamId, momentId, rawEventId: event.id, occurredAt: event.occurredAt });
    // Keep the bounds current inside the batch: later events in the same
    // batch decide session membership from them before the full recompute.
    await tx
      .update(timelineMoments)
      .set({
        startedAt: sql`LEAST(${timelineMoments.startedAt}, ${event.occurredAt.toISOString()}::timestamptz)`,
        endedAt: sql`GREATEST(${timelineMoments.endedAt}, ${event.occurredAt.toISOString()}::timestamptz)`,
        eventCount: sql`${timelineMoments.eventCount} + 1`,
      })
      .where(eq(timelineMoments.id, momentId));
    dirty.add(momentId);
  }

  async function ensureMoment(input: {
    key: string;
    groupScope: string;
    family: TimelineMomentFamily;
    event: RawEventRow;
  }): Promise<string> {
    const scope = momentVisibilityScope(toMomentEvent(input.event));
    await tx
      .insert(timelineMoments)
      .values({
        teamId,
        momentKey: input.key,
        groupScope: input.groupScope,
        kind: 'note',
        eventClass: 'pulse',
        visualWeight: 'pulse',
        ...scope,
        source: input.event.source,
        sourceLabel: '',
        actorLabel: '',
        contextLabel: '',
        startedAt: input.event.occurredAt,
        endedAt: input.event.occurredAt,
        eventCount: 0,
        deterministicTitle: '',
        sourceFingerprint: '',
        metadata: { family: input.family },
      })
      .onConflictDoNothing({ target: [timelineMoments.teamId, timelineMoments.momentKey] });
    const [row] = await tx
      .select({ id: timelineMoments.id })
      .from(timelineMoments)
      .where(and(eq(timelineMoments.teamId, teamId), eq(timelineMoments.momentKey, input.key)))
      .limit(1);
    if (!row) throw new Error('Timeline moment upsert failed');
    return row.id;
  }

  async function mergeSessions(survivorId: string, mergedIds: string[]): Promise<void> {
    if (mergedIds.length === 0) return;
    const merged = await tx
      .select({ id: timelineMoments.id, key: timelineMoments.momentKey })
      .from(timelineMoments)
      .where(and(eq(timelineMoments.teamId, teamId), inArray(timelineMoments.id, mergedIds)));
    await tx
      .update(timelineMomentEvents)
      .set({ momentId: survivorId })
      .where(
        and(
          eq(timelineMomentEvents.teamId, teamId),
          inArray(timelineMomentEvents.momentId, mergedIds),
        ),
      );
    const mergedKeys = merged.map((row) => `moment:${row.key}`);
    await tx
      .update(timelineMoments)
      .set({
        legacyKeys: sql`ARRAY(SELECT DISTINCT unnest(${timelineMoments.legacyKeys} || ${sql.param(mergedKeys)}::text[]))`,
        startedAt: sql`(SELECT MIN(occurred_at) FROM timeline_moment_events WHERE moment_id = ${survivorId}::uuid)`,
        endedAt: sql`(SELECT MAX(occurred_at) FROM timeline_moment_events WHERE moment_id = ${survivorId}::uuid)`,
        eventCount: sql`(SELECT COUNT(*)::int FROM timeline_moment_events WHERE moment_id = ${survivorId}::uuid)`,
      })
      .where(eq(timelineMoments.id, survivorId));
    await tx
      .delete(timelineMoments)
      .where(and(eq(timelineMoments.teamId, teamId), inArray(timelineMoments.id, mergedIds)));
    for (const id of mergedIds) dirty.delete(id);
    dirty.add(survivorId);
  }

  async function parentMoment(event: RawEventRow, scopeToken: string): Promise<string | null> {
    const parentId = parentRawEventId(toMomentEvent(event));
    if (!parentId) return null;
    const [row] = await tx
      .select({
        id: timelineMoments.id,
        visibility: timelineMoments.visibility,
        visibilityOwnerUserId: timelineMoments.visibilityOwnerUserId,
        visibilityAuthorUserId: timelineMoments.visibilityAuthorUserId,
        visibilityUserIds: timelineMoments.visibilityUserIds,
      })
      .from(timelineMomentEvents)
      .innerJoin(timelineMoments, eq(timelineMoments.id, timelineMomentEvents.momentId))
      .where(
        and(eq(timelineMomentEvents.teamId, teamId), eq(timelineMomentEvents.rawEventId, parentId)),
      )
      .limit(1);
    // A reply only joins its parent's moment when both share one audience.
    return row && visibilityScopeToken(scopeOfMoment(row)) === scopeToken ? row.id : null;
  }

  async function assign(event: RawEventRow): Promise<void> {
    const current = await currentLink(event.id);
    if (!isActive(event)) {
      if (current) await unlink(event.id, current.momentId);
      return;
    }
    const momentEvent = toMomentEvent(event);
    const scopeToken = visibilityScopeToken(momentVisibilityScope(momentEvent));
    const parent = await parentMoment(event, scopeToken);
    if (parent) {
      if (current?.momentId === parent) {
        dirty.add(parent);
        return;
      }
      if (current) await unlink(event.id, current.momentId);
      await attach(parent, event);
      recordMove(current?.momentId, parent);
      return;
    }
    const assignment = timelineMomentAssignment(momentEvent, timezone);
    if (assignment.strategy === 'keyed') {
      if (current?.momentKey === assignment.key) {
        dirty.add(current.momentId);
        return;
      }
      if (current) await unlink(event.id, current.momentId);
      const momentId = await ensureMoment({ ...assignment, event });
      await attach(momentId, event);
      recordMove(current?.momentId, momentId);
      return;
    }
    if (current?.groupScope === assignment.groupScope) {
      dirty.add(current.momentId);
      return;
    }
    if (current) await unlink(event.id, current.momentId);
    const occurredAt = event.occurredAt.getTime();
    const candidates = await tx
      .select({
        id: timelineMoments.id,
        startedAt: timelineMoments.startedAt,
        endedAt: timelineMoments.endedAt,
        eventCount: timelineMoments.eventCount,
      })
      .from(timelineMoments)
      .where(
        and(
          eq(timelineMoments.teamId, teamId),
          eq(timelineMoments.groupScope, assignment.groupScope),
          gte(timelineMoments.endedAt, new Date(occurredAt - SESSION_GAP_SQL_MS)),
          lte(timelineMoments.startedAt, new Date(occurredAt + SESSION_GAP_SQL_MS)),
        ),
      )
      .orderBy(asc(timelineMoments.startedAt));
    const chosen = chooseChatSession(event.occurredAt, candidates);
    const [survivor, ...merged] = chosen;
    if (!survivor) {
      const momentId = await ensureMoment({
        key: chatSessionKey(assignment.groupScope, event.id),
        groupScope: assignment.groupScope,
        family: assignment.family,
        event,
      });
      await attach(momentId, event);
      recordMove(current?.momentId, momentId);
      return;
    }
    await mergeSessions(
      survivor.id,
      merged.map((item) => item.id),
    );
    await attach(survivor.id, event);
    recordMove(current?.momentId, survivor.id);
  }

  async function recompute(momentId: string): Promise<ChangedTimelineMoment | null> {
    const [moment] = await tx
      .select()
      .from(timelineMoments)
      .where(and(eq(timelineMoments.teamId, teamId), eq(timelineMoments.id, momentId)))
      .limit(1);
    if (!moment) return null;
    const [aggregate] = await tx
      .select({
        total: count(),
        startedAt: min(timelineMomentEvents.occurredAt),
        endedAt: max(timelineMomentEvents.occurredAt),
      })
      .from(timelineMomentEvents)
      .where(eq(timelineMomentEvents.momentId, momentId));
    if (!aggregate || aggregate.total === 0 || !aggregate.startedAt || !aggregate.endedAt) {
      // Links and pins saved against an emptied moment follow its events.
      const targets = [...(movedTo.get(momentId) ?? [])];
      if (targets.length > 0) {
        const keys = [`moment:${moment.momentKey}`, ...moment.legacyKeys];
        await tx
          .update(timelineMoments)
          .set({
            legacyKeys: sql`ARRAY(SELECT DISTINCT unnest(${timelineMoments.legacyKeys} || ${sql.param(keys)}::text[]))`,
          })
          .where(and(eq(timelineMoments.teamId, teamId), inArray(timelineMoments.id, targets)));
      }
      await tx.delete(timelineMoments).where(eq(timelineMoments.id, momentId));
      return null;
    }
    const members = await tx
      .select({ event: rawEvents })
      .from(timelineMomentEvents)
      .innerJoin(rawEvents, eq(rawEvents.id, timelineMomentEvents.rawEventId))
      .where(eq(timelineMomentEvents.momentId, momentId))
      .orderBy(desc(timelineMomentEvents.occurredAt), desc(timelineMomentEvents.rawEventId))
      .limit(PRESENTATION_EVENT_LIMIT);
    const events = members.map((row) => toMomentEvent(row.event));
    const lead = events[0];
    if (!lead) return null;
    const authorIds = [
      ...new Set(events.map((event) => event.authorUserId).filter((id): id is string => !!id)),
    ];
    const authorRows =
      authorIds.length > 0
        ? await tx
            .select({ id: users.id, name: users.name, email: users.email })
            .from(users)
            .where(inArray(users.id, authorIds))
        : [];
    const family =
      (moment.metadata as Partial<MaterializedMomentMetadata> | null)?.family ??
      timelineMomentAssignment(lead, timezone).family;
    const presentation = presentMaterializedMoment({
      key: moment.momentKey,
      family,
      events,
      eventCount: aggregate.total,
      authorMap: new Map(authorRows.map((row) => [row.id, row])),
      timezone,
      previousLegacyKeys: moment.legacyKeys,
    });
    if (!presentation) return null;
    await tx
      .update(timelineMoments)
      .set({
        ...momentVisibilityScope(lead),
        legacyKeys: presentation.legacyKeys,
        kind: presentation.kind,
        eventClass: presentation.eventClass,
        visualWeight: presentation.visualWeight,
        source: presentation.source,
        sourceLabel: presentation.sourceLabel,
        actorLabel: presentation.actorLabel,
        contextLabel: presentation.contextLabel,
        startedAt: aggregate.startedAt,
        endedAt: aggregate.endedAt,
        eventCount: aggregate.total,
        deterministicTitle: presentation.title,
        deterministicSubtitle: presentation.subtitle,
        deterministicPreview: presentation.preview,
        sourceFingerprint: presentation.sourceFingerprint,
        metadata: presentation.metadata,
        updatedAt: new Date(),
      })
      .where(eq(timelineMoments.id, momentId));
    return moment.sourceFingerprint === presentation.sourceFingerprint
      ? null
      : { id: momentId, family, eventCount: aggregate.total, endedAt: aggregate.endedAt };
  }

  return { assign, recompute, dirty };
}

/**
 * Drains one team's refresh queue: assigns queued events in time order, then
 * recomputes every touched moment. Idempotent, and serialized per team by an
 * advisory lock so two drains cannot split one chat session.
 */
export async function materializeTeamTimelineMoments(
  db: Db,
  teamId: string,
  options: { limit?: number; wait?: boolean } = {},
): Promise<MaterializeTimelineMomentsResult> {
  const limit = Math.min(Math.max(options.limit ?? 500, 1), 5_000);
  return db.transaction(async (tx) => {
    const lockSql = options.wait
      ? sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 139)) IS NOT NULL AS acquired`
      : sql`SELECT pg_try_advisory_xact_lock(hashtextextended(${teamId}, 139)) AS acquired`;
    const lockResult = await tx.execute(lockSql);
    const lockRows = Array.isArray(lockResult)
      ? (lockResult as Record<string, unknown>[])
      : ((lockResult as { rows?: Record<string, unknown>[] }).rows ?? []);
    if (!lockRows[0]?.acquired)
      return { locked: false, processed: 0, remaining: true, changed: [] };
    // Time order within a queueing wave keeps session keys stable across rebuilds.
    const queued = await tx
      .select({
        id: timelineMomentRefreshQueue.id,
        rawEventId: timelineMomentRefreshQueue.rawEventId,
        momentId: timelineMomentRefreshQueue.momentId,
      })
      .from(timelineMomentRefreshQueue)
      .leftJoin(
        rawEvents,
        and(
          eq(rawEvents.teamId, timelineMomentRefreshQueue.teamId),
          eq(rawEvents.id, timelineMomentRefreshQueue.rawEventId),
        ),
      )
      .where(eq(timelineMomentRefreshQueue.teamId, teamId))
      .orderBy(
        asc(timelineMomentRefreshQueue.queuedAt),
        asc(rawEvents.occurredAt),
        asc(timelineMomentRefreshQueue.id),
      )
      .limit(limit + 1);
    const batch = queued.slice(0, limit);
    if (batch.length === 0) return { locked: true, processed: 0, remaining: false, changed: [] };
    const timezone = await teamTimezone(tx, teamId);
    const materializer = createMaterializer(tx, teamId, timezone);
    const eventIds = batch.flatMap((row) => (row.rawEventId ? [row.rawEventId] : []));
    const events =
      eventIds.length > 0
        ? await tx
            .select()
            .from(rawEvents)
            .where(and(eq(rawEvents.teamId, teamId), inArray(rawEvents.id, eventIds)))
        : [];
    events.sort(
      (a, b) => a.occurredAt.getTime() - b.occurredAt.getTime() || a.id.localeCompare(b.id),
    );
    for (const row of batch) if (row.momentId) materializer.dirty.add(row.momentId);
    for (const event of events) await materializer.assign(event);
    const changed: ChangedTimelineMoment[] = [];
    for (const momentId of materializer.dirty) {
      const result = await materializer.recompute(momentId);
      if (result) changed.push(result);
    }
    await tx.delete(timelineMomentRefreshQueue).where(
      inArray(
        timelineMomentRefreshQueue.id,
        batch.map((row) => row.id),
      ),
    );
    return { locked: true, processed: batch.length, remaining: queued.length > limit, changed };
  });
}

/** Teams with queued work, oldest first; the worker drains them one by one. */
export async function listTeamsWithPendingTimelineMoments(db: Db, limit = 25): Promise<string[]> {
  const rows = await db
    .select({
      teamId: timelineMomentRefreshQueue.teamId,
      oldest: min(timelineMomentRefreshQueue.queuedAt),
    })
    .from(timelineMomentRefreshQueue)
    .groupBy(timelineMomentRefreshQueue.teamId)
    .orderBy(asc(min(timelineMomentRefreshQueue.queuedAt)))
    .limit(limit);
  return rows.map((row) => row.teamId);
}

/**
 * Requeues one page of a team's events, oldest first, so the projection
 * rebuilds from `raw_events`. Call it until `done`; each page is its own
 * queueing wave, which keeps the rebuild chronological.
 */
export async function queueTeamTimelineMomentRebuild(
  db: Db,
  teamId: string,
  options: { afterId?: string | null; limit?: number } = {},
): Promise<{ queued: number; lastId: string | null; done: boolean }> {
  const limit = Math.min(Math.max(options.limit ?? 1_000, 1), 10_000);
  const afterId = options.afterId;
  const rows = await db
    .select({ id: rawEvents.id })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        // Compare against the stored row: a JS Date drops microseconds.
        afterId
          ? sql`(${rawEvents.occurredAt}, ${rawEvents.id}) > (
              SELECT cursor_event.occurred_at, cursor_event.id FROM raw_events AS cursor_event
              WHERE cursor_event.team_id = ${teamId}::uuid AND cursor_event.id = ${afterId}::uuid
            )`
          : undefined,
      ),
    )
    .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id))
    .limit(limit);
  if (rows.length > 0) {
    await db
      .insert(timelineMomentRefreshQueue)
      .values(rows.map((row) => ({ teamId, rawEventId: row.id })))
      .onConflictDoNothing();
  }
  return { queued: rows.length, lastId: rows.at(-1)?.id ?? null, done: rows.length < limit };
}

/** Drops a team's projection; the next rebuild recreates it from `raw_events`. */
export async function resetTeamTimelineMoments(db: Db, teamId: string): Promise<void> {
  await db.delete(timelineMoments).where(eq(timelineMoments.teamId, teamId));
}
