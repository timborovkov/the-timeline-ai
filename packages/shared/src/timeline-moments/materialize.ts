import {
  type Db,
  rawEvents,
  teamCalendarSettings,
  teams,
  timelineMomentEvents,
  timelineMomentRefreshQueue,
  timelineMomentResetAliases,
  timelineMoments,
  users,
} from '@timeline/db';
import { DEFAULT_WORKSPACE_TIMEZONE } from '@timeline/db/contracts/workspace-time';
import { and, asc, count, desc, eq, gte, inArray, lte, max, min, sql } from 'drizzle-orm';

import { activeWorkspaceCondition, operatorContext } from '#src/platform-admin/runtime.js';
import {
  chatSessionKey,
  chooseChatSession,
  momentVisibilityScope,
  slackReplyRootAt,
  slackThreadRootKey,
  timelineMomentAssignment,
  type TimelineMomentAssignment,
  visibilityScopeToken,
  type MomentVisibilityScope,
  type TimelineMomentFamily,
} from '#src/timeline-moments/assignment.js';
import { timelineMomentHeadlineDelayMs } from '#src/timeline-moments/headline-schedule.js';
import {
  parentRawEventId,
  timelineLegacyMomentIds,
  timelineShortFingerprint,
  type TimelineMomentEvent,
} from '#src/timeline-moments/index.js';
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
/** Slack stamps a reply's thread with the root's send time; ingest clocks may drift slightly. */
const SLACK_ROOT_WINDOW_MS = 60_000;
/**
 * Queue generation of a reset marker: no drain consumes it, and while it is
 * queued the projection reads as incomplete, so pin cleanup waits until the
 * rebuilt moments have taken over the dropped moments' ids, and no headline
 * is written from moments the reset is about to replace.
 */
export const RESET_MARKER_GENERATION = -1;

/** Where a rebuild walk stopped: the last queued event's exact time and id. */
export interface TimelineMomentRebuildCursor {
  at: string;
  id: string;
}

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
  /** Moments that lost evidence; generated text may describe what left. */
  const shrunk = new Set<string>();
  /** Moments whose existing members changed at the source (not a rebuild replay). */
  const revised = new Set<string>();
  /** Events queued by a source change rather than a rebuild. */
  const sourceChanged = new Set<string>();

  function keep(momentId: string, eventId: string): void {
    dirty.add(momentId);
    if (sourceChanged.has(eventId)) revised.add(momentId);
  }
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
        occurredAt: timelineMomentEvents.occurredAt,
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
    shrunk.add(momentId);
  }

  async function attach(momentId: string, event: RawEventRow): Promise<void> {
    await tx
      .insert(timelineMomentEvents)
      .values({ teamId, momentId, rawEventId: event.id, occurredAt: event.occurredAt });
    // Keep the bounds current inside the batch: later events in the same
    // batch decide session membership from them before the full recompute.
    // Each event's old public ids are recorded as it joins; the recompute
    // reads only the newest members, so it cannot collect them all itself.
    const aliases = timelineLegacyMomentIds(toMomentEvent(event), timezone);
    await tx
      .update(timelineMoments)
      .set({
        ...(aliases.length > 0
          ? {
              legacyKeys: sql`ARRAY(SELECT DISTINCT unnest(${timelineMoments.legacyKeys} || ${sql.param(aliases)}::text[]))`,
            }
          : {}),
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
      .select({
        id: timelineMoments.id,
        key: timelineMoments.momentKey,
        legacyKeys: timelineMoments.legacyKeys,
      })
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
    // Pins on a merged session, or on anything it had absorbed, follow the survivor.
    const mergedKeys = merged.flatMap((row) => [`moment:${row.key}`, ...row.legacyKeys]);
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
    for (const id of mergedIds) {
      dirty.delete(id);
      shrunk.delete(id);
    }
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

  async function momentIdByKey(key: string): Promise<string | null> {
    const [row] = await tx
      .select({ id: timelineMoments.id })
      .from(timelineMoments)
      .where(and(eq(timelineMoments.teamId, teamId), eq(timelineMoments.momentKey, key)))
      .limit(1);
    return row?.id ?? null;
  }

  /** A Slack root joins its thread's moment once a same-day reply has opened it. */
  async function slackRootAssignment(
    event: TimelineMomentEvent,
  ): Promise<TimelineMomentAssignment | null> {
    const key = slackThreadRootKey(event, timezone);
    if (!key || !(await momentIdByKey(key))) return null;
    return { strategy: 'keyed', family: 'slack_thread', groupScope: key, key };
  }

  /** Pulls a reply's root into the thread moment when the root sits in the channel session. */
  async function adoptSlackRoot(reply: TimelineMomentEvent, threadKey: string): Promise<void> {
    const rootAt = slackReplyRootAt(reply);
    if (rootAt === null) return;
    const candidates = await tx
      .select()
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          eq(rawEvents.source, 'slack'),
          gte(rawEvents.occurredAt, new Date(rootAt - SLACK_ROOT_WINDOW_MS)),
          lte(rawEvents.occurredAt, new Date(rootAt + SLACK_ROOT_WINDOW_MS)),
        ),
      );
    for (const root of candidates) {
      if (slackThreadRootKey(toMomentEvent(root), timezone) !== threadKey) continue;
      const link = await currentLink(root.id);
      if (link?.momentKey === threadKey) continue;
      await assign(root);
      if (link) await followParent(root.id, link.momentId);
    }
  }

  /**
   * Reassigns the children a parent left behind in `fromMomentId`, such as a
   * Slack audio attachment. Each child rejoins its parent only when their
   * audiences match; otherwise it keeps its own moment.
   */
  async function followParent(parentId: string, fromMomentId: string): Promise<void> {
    const members = await tx
      .select({ event: rawEvents })
      .from(timelineMomentEvents)
      .innerJoin(rawEvents, eq(rawEvents.id, timelineMomentEvents.rawEventId))
      .where(
        and(
          eq(timelineMomentEvents.teamId, teamId),
          eq(timelineMomentEvents.momentId, fromMomentId),
          eq(rawEvents.teamId, teamId),
        ),
      );
    for (const { event } of members) {
      if (parentRawEventId(toMomentEvent(event)) === parentId) await assign(event);
    }
  }

  async function assign(event: RawEventRow): Promise<void> {
    const current = await currentLink(event.id);
    if (!isActive(event)) {
      if (current) await unlink(event.id, current.momentId);
      return;
    }
    // A moved timestamp can change the day or session an event belongs to, so
    // the event is placed again rather than kept where it was.
    const retimed = current !== null && current.occurredAt.getTime() !== event.occurredAt.getTime();
    const momentEvent = toMomentEvent(event);
    const scopeToken = visibilityScopeToken(momentVisibilityScope(momentEvent));
    const parent = await parentMoment(event, scopeToken);
    if (parent) {
      if (!retimed && current?.momentId === parent) {
        keep(parent, event.id);
        return;
      }
      if (current) await unlink(event.id, current.momentId);
      await attach(parent, event);
      recordMove(current?.momentId, parent);
      return;
    }
    const assignment =
      (await slackRootAssignment(momentEvent)) ?? timelineMomentAssignment(momentEvent, timezone);
    if (assignment.strategy === 'keyed') {
      if (!retimed && current?.momentKey === assignment.key) {
        keep(current.momentId, event.id);
        return;
      }
      if (current) await unlink(event.id, current.momentId);
      const momentId = await ensureMoment({ ...assignment, event });
      await attach(momentId, event);
      recordMove(current?.momentId, momentId);
      if (assignment.family === 'slack_thread') await adoptSlackRoot(momentEvent, assignment.key);
      return;
    }
    if (!retimed && current?.groupScope === assignment.groupScope) {
      keep(current.momentId, event.id);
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

  /**
   * A chat session that lost a message (deleted, moved to a thread) can be
   * left with a gap longer than a session allows. Its messages after the
   * first such gap are regrouped as new sessions.
   */
  async function splitSessionsAtGaps(): Promise<void> {
    for (const momentId of [...shrunk]) {
      const [moment] = await tx
        .select({ metadata: timelineMoments.metadata })
        .from(timelineMoments)
        .where(and(eq(timelineMoments.teamId, teamId), eq(timelineMoments.id, momentId)))
        .limit(1);
      const family = (moment?.metadata as Partial<MaterializedMomentMetadata> | null)?.family;
      if (family !== 'chat_session') continue;
      const members = await tx
        .select({ id: timelineMomentEvents.rawEventId, at: timelineMomentEvents.occurredAt })
        .from(timelineMomentEvents)
        .where(eq(timelineMomentEvents.momentId, momentId))
        .orderBy(asc(timelineMomentEvents.occurredAt), asc(timelineMomentEvents.rawEventId));
      const cut = members.findIndex(
        (member, index) =>
          index > 0 &&
          member.at.getTime() - (members[index - 1]?.at.getTime() ?? 0) > SESSION_GAP_SQL_MS,
      );
      if (cut < 0) continue;
      const kept = members.slice(0, cut);
      // Narrow the stored bounds first, or the moved messages would rejoin it.
      await tx
        .update(timelineMoments)
        .set({
          startedAt: kept[0]?.at,
          endedAt: kept[kept.length - 1]?.at,
          eventCount: kept.length,
        })
        .where(eq(timelineMoments.id, momentId));
      const moved = await tx
        .select()
        .from(rawEvents)
        .where(
          and(
            eq(rawEvents.teamId, teamId),
            inArray(
              rawEvents.id,
              members.slice(cut).map((member) => member.id),
            ),
          ),
        )
        .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id));
      for (const event of moved) {
        await unlink(event.id, momentId);
        await assign(event);
      }
    }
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
    // CI and pull-request titles count runs and reviews; a sample would undercount.
    const countedEvents =
      (family === 'github_ci' || family === 'github_pr') && aggregate.total > events.length
        ? (
            await tx
              .select({ event: rawEvents })
              .from(timelineMomentEvents)
              .innerJoin(rawEvents, eq(rawEvents.id, timelineMomentEvents.rawEventId))
              .where(eq(timelineMomentEvents.momentId, momentId))
          ).map((row) => toMomentEvent(row.event))
        : undefined;
    const presentation = presentMaterializedMoment({
      key: moment.momentKey,
      family,
      events,
      eventCount: aggregate.total,
      ...(countedEvents ? { countedEvents } : {}),
      authorMap: new Map(authorRows.map((row) => [row.id, row])),
      timezone,
      previousLegacyKeys: moment.legacyKeys,
    });
    if (!presentation) return null;
    // The presented sample cannot show every change (members outside it,
    // metadata), so each source edit or lost member advances the revision the
    // fingerprint includes. Generated text and in-flight headline jobs keyed
    // to older evidence then never match again, even if the member returns or
    // a rebuild replays.
    const evidenceRevision =
      moment.evidenceRevision + (revised.has(momentId) || shrunk.has(momentId) ? 1 : 0);
    const sourceFingerprint = timelineShortFingerprint(
      `${presentation.sourceFingerprint}:${evidenceRevision}`,
    );
    const changed = moment.sourceFingerprint !== sourceFingerprint;
    const headlineDelay = timelineMomentHeadlineDelayMs(family);
    await tx
      .update(timelineMoments)
      .set({
        // Generated text read evidence that has since left or changed (withdrawn,
        // deleted, edited, narrowed audience); drop it rather than show a stale summary.
        ...(shrunk.has(momentId) || revised.has(momentId)
          ? {
              aiTitle: null,
              aiSummary: null,
              aiTopicLabels: null,
              aiModel: null,
              aiPromptVersion: null,
              aiGeneratedAt: null,
              aiSourceFingerprint: null,
            }
          : {}),
        // Persisted so a drain on the read path cannot lose the headline request.
        ...(changed && headlineDelay !== null ? { headlineRequestedAt: new Date() } : {}),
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
        sourceFingerprint,
        evidenceRevision,
        metadata: presentation.metadata,
        updatedAt: new Date(),
      })
      .where(eq(timelineMoments.id, momentId));
    return changed
      ? { id: momentId, family, eventCount: aggregate.total, endedAt: aggregate.endedAt }
      : null;
  }

  return { assign, splitSessionsAtGaps, recompute, dirty, shrunk, sourceChanged };
}

function resultRows(result: unknown): Record<string, unknown>[] {
  return Array.isArray(result)
    ? (result as Record<string, unknown>[])
    : ((result as { rows?: Record<string, unknown>[] }).rows ?? []);
}

/**
 * Takes the team's drain lock: blocking with `wait`, for at most `waitMs`, or
 * only if it is free.
 */
async function acquireDrainLock(
  tx: DbTx,
  teamId: string,
  options: { wait?: boolean; waitMs?: number },
): Promise<boolean> {
  const key = sql`hashtextextended(${teamId}, 139)`;
  if (options.wait) {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${key})`);
    return true;
  }
  if (options.waitMs === undefined) {
    const rows = resultRows(
      await tx.execute(sql`SELECT pg_try_advisory_xact_lock(${key}) AS acquired`),
    );
    return rows[0]?.acquired === true;
  }
  const [previous] = resultRows(
    await tx.execute(sql`SELECT current_setting('lock_timeout') AS value`),
  );
  const timeout = `${String(Math.max(1, Math.round(options.waitMs)))}ms`;
  await tx.execute(sql`SELECT set_config('lock_timeout', ${timeout}, true)`);
  try {
    // A savepoint, so a timeout leaves the outer transaction usable.
    await tx.transaction(async (savepoint) => {
      await savepoint.execute(sql`SELECT pg_advisory_xact_lock(${key})`);
    });
    return true;
  } catch (err) {
    const coded = err as { code?: unknown; cause?: { code?: unknown } };
    if ((coded.code ?? coded.cause?.code) === '55P03') return false;
    throw err;
  } finally {
    await tx.execute(sql`SELECT set_config('lock_timeout', ${String(previous?.value)}, true)`);
  }
}

/**
 * Drains one team's refresh queue: assigns queued events in time order, then
 * recomputes every touched moment. Idempotent, and serialized per team by an
 * advisory lock so two drains cannot split one chat session.
 */
export async function materializeTeamTimelineMoments(
  db: Db,
  teamId: string,
  options: { limit?: number; wait?: boolean; waitMs?: number } = {},
): Promise<MaterializeTimelineMomentsResult> {
  const limit = Math.min(Math.max(options.limit ?? 500, 1), 5_000);
  // Suspended inspection is read-only: reads that drain on the way serve the
  // last projection instead of writing headers, links or headline requests.
  if ((await operatorContext())?.readOnly)
    return { locked: false, processed: 0, remaining: true, changed: [] };
  return db.transaction(async (tx) => {
    if (!(await acquireDrainLock(tx, teamId, options)))
      return { locked: false, processed: 0, remaining: true, changed: [] };
    if (!(await lockActiveTeam(tx, teamId)))
      return { locked: true, processed: 0, remaining: false, changed: [] };
    // Time order within a queueing wave keeps session keys stable across rebuilds.
    const queued = await tx
      .select({
        id: timelineMomentRefreshQueue.id,
        rawEventId: timelineMomentRefreshQueue.rawEventId,
        momentId: timelineMomentRefreshQueue.momentId,
        generation: timelineMomentRefreshQueue.generation,
      })
      .from(timelineMomentRefreshQueue)
      .leftJoin(
        rawEvents,
        and(
          eq(rawEvents.teamId, timelineMomentRefreshQueue.teamId),
          eq(rawEvents.id, timelineMomentRefreshQueue.rawEventId),
        ),
      )
      .where(
        and(
          eq(timelineMomentRefreshQueue.teamId, teamId),
          gte(timelineMomentRefreshQueue.generation, 0),
        ),
      )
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
    for (const row of batch) {
      if (!row.momentId) continue;
      // A queued moment lost a hard-deleted member.
      materializer.dirty.add(row.momentId);
      materializer.shrunk.add(row.momentId);
    }
    for (const row of batch) {
      if (row.rawEventId && row.generation > 0) materializer.sourceChanged.add(row.rawEventId);
    }
    for (const event of events) await materializer.assign(event);
    await materializer.splitSessionsAtGaps();
    const changed: ChangedTimelineMoment[] = [];
    for (const momentId of materializer.dirty) {
      const result = await materializer.recompute(momentId);
      if (result) changed.push(result);
    }
    // Acknowledge only the generation read: a change committed meanwhile stays queued.
    await tx.delete(timelineMomentRefreshQueue).where(
      sql`(${timelineMomentRefreshQueue.id}, ${timelineMomentRefreshQueue.generation}) IN (
          SELECT * FROM unnest(${sql.param(batch.map((row) => row.id))}::uuid[], ${sql.param(batch.map((row) => row.generation))}::int[])
        )`,
    );
    // A change that landed mid-drain survived the acknowledgement above.
    const remaining =
      queued.length > limit ||
      (
        await tx
          .select({ id: timelineMomentRefreshQueue.id })
          .from(timelineMomentRefreshQueue)
          .where(
            and(
              eq(timelineMomentRefreshQueue.teamId, teamId),
              gte(timelineMomentRefreshQueue.generation, 0),
            ),
          )
          .limit(1)
      ).length > 0;
    return { locked: true, processed: batch.length, remaining, changed };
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
    .where(
      and(
        gte(timelineMomentRefreshQueue.generation, 0),
        // Disabled, suspended or deleting workspaces keep their queue untouched.
        activeWorkspaceCondition(timelineMomentRefreshQueue.teamId),
      ),
    )
    .groupBy(timelineMomentRefreshQueue.teamId)
    .orderBy(asc(min(timelineMomentRefreshQueue.queuedAt)))
    .limit(limit);
  return rows.map((row) => row.teamId);
}

/** Teams whose reset was interrupted before its saved ids were restored. */
export async function listTeamsWithInterruptedTimelineMomentReset(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ teamId: timelineMomentRefreshQueue.teamId })
    .from(timelineMomentRefreshQueue)
    .where(eq(timelineMomentRefreshQueue.generation, RESET_MARKER_GENERATION));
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
  options: { after?: TimelineMomentRebuildCursor | null; limit?: number } = {},
): Promise<{ queued: number; next: TimelineMomentRebuildCursor | null; done: boolean }> {
  const limit = Math.min(Math.max(options.limit ?? 1_000, 1), 10_000);
  const after = options.after;
  return db.transaction(async (tx) => {
    if (!(await lockActiveTeam(tx, teamId))) return { queued: 0, next: null, done: true };
    const rows = await tx
      .select({
        id: rawEvents.id,
        // Text keeps the microseconds a JS Date drops.
        at: sql<string>`${rawEvents.occurredAt}::text`,
      })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          // The cursor carries its own position, so deleting the row it names
          // between pages cannot end the walk early.
          after
            ? sql`(${rawEvents.occurredAt}, ${rawEvents.id}) > (${after.at}::timestamptz, ${after.id}::uuid)`
            : undefined,
        ),
      )
      .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id))
      .limit(limit);
    if (rows.length > 0) {
      await tx
        .insert(timelineMomentRefreshQueue)
        // Generation 0 marks a rebuild rather than a source change, so reads keep
        // showing the current headers while it drains.
        .values(rows.map((row) => ({ teamId, rawEventId: row.id, generation: 0 })))
        .onConflictDoNothing();
    }
    const last = rows.at(-1);
    return {
      queued: rows.length,
      next: last ? { at: last.at, id: last.id } : null,
      done: rows.length < limit,
    };
  });
}

/**
 * Holds the workspace row until the transaction ends and reports whether the
 * workspace is active. Disabling or deleting it updates that row, so neither
 * starts while a projection write is in flight, and a write that starts after
 * either one sees it and writes nothing; a purge cannot be refilled.
 */
async function lockActiveTeam(tx: Executor, teamId: string): Promise<boolean> {
  const [row] = await tx
    .select({ id: teams.id })
    .from(teams)
    .where(and(eq(teams.id, teamId), activeWorkspaceCondition(teams.id)))
    .for('share')
    .limit(1);
  return !!row;
}

/** Waits for the team's materializer lock, held until the transaction ends. */
async function lockTeamMoments(tx: Executor, teamId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${teamId}, 139))`);
}

/**
 * Drops a team's projection; the next rebuild recreates it from `raw_events`.
 * The ids the dropped moments answered to are stored per event for
 * `restoreTimelineMomentAliases` once the rebuild has drained. Rerunning an
 * interrupted reset keeps the ids an earlier run stored. Returns this run's
 * reset marker; a later reset replaces it, so only the latest run finishes.
 */
export async function resetTeamTimelineMoments(db: Db, teamId: string): Promise<string> {
  return db.transaction(async (tx) => {
    await lockTeamMoments(tx, teamId);
    if (!(await lockActiveTeam(tx, teamId))) throw new Error('workspace is not active');
    await tx.execute(sql`
      INSERT INTO ${timelineMomentResetAliases} (team_id, raw_event_id, keys)
      SELECT link.team_id, link.raw_event_id,
        ARRAY['moment:' || moment.moment_key] || moment.legacy_keys
      FROM ${timelineMomentEvents} link
      JOIN ${timelineMoments} moment ON moment.id = link.moment_id
      WHERE link.team_id = ${teamId}
      ON CONFLICT (team_id, raw_event_id) DO UPDATE SET keys = ARRAY(
        SELECT DISTINCT unnest(${timelineMomentResetAliases}.keys || excluded.keys)
      )
    `);
    await tx
      .delete(timelineMomentRefreshQueue)
      .where(
        and(
          eq(timelineMomentRefreshQueue.teamId, teamId),
          eq(timelineMomentRefreshQueue.generation, RESET_MARKER_GENERATION),
        ),
      );
    const [marker] = await tx
      .insert(timelineMomentRefreshQueue)
      .values({ teamId, generation: RESET_MARKER_GENERATION })
      .returning({ id: timelineMomentRefreshQueue.id });
    await tx.delete(timelineMoments).where(eq(timelineMoments.teamId, teamId));
    if (!marker) throw new Error('reset marker was not stored');
    return marker.id;
  });
}

/**
 * Gives each rebuilt moment the ids of every dropped moment it took events
 * from, so pins and links saved before a reset keep resolving, then ends the
 * reset. Given the marker its reset returned, it returns null and changes
 * nothing once a later reset has replaced that marker: the later run's rows
 * may not be rebuilt yet, and it finishes the reset itself. It also returns
 * null for a workspace that is no longer active.
 */
export async function restoreTimelineMomentAliases(
  db: Db,
  teamId: string,
  marker?: string,
): Promise<number | null> {
  return db.transaction(async (tx) => {
    // Drains rewrite legacy keys from what they read; holding their lock keeps
    // one from overwriting or absorbing a moment mid-restore.
    await lockTeamMoments(tx, teamId);
    if (!(await lockActiveTeam(tx, teamId))) return null;
    if (marker) {
      const [current] = await tx
        .select({ id: timelineMomentRefreshQueue.id })
        .from(timelineMomentRefreshQueue)
        .where(
          and(
            eq(timelineMomentRefreshQueue.teamId, teamId),
            eq(timelineMomentRefreshQueue.id, marker),
          ),
        )
        .limit(1);
      if (!current) return null;
    }
    const links = await tx
      .select({
        momentId: timelineMomentEvents.momentId,
        key: timelineMoments.momentKey,
        saved: timelineMomentResetAliases.keys,
      })
      .from(timelineMomentEvents)
      .innerJoin(timelineMoments, eq(timelineMoments.id, timelineMomentEvents.momentId))
      .leftJoin(
        timelineMomentResetAliases,
        and(
          eq(timelineMomentResetAliases.teamId, timelineMomentEvents.teamId),
          eq(timelineMomentResetAliases.rawEventId, timelineMomentEvents.rawEventId),
        ),
      )
      .where(eq(timelineMomentEvents.teamId, teamId));
    // An id a rebuilt moment still owns stays its own; it is never an alias.
    const ownIds = new Set(links.map((link) => `moment:${link.key}`));
    const aliases = new Map<string, Set<string>>();
    for (const link of links) {
      if (!link.saved) continue;
      const target = aliases.get(link.momentId) ?? new Set<string>();
      for (const key of link.saved) if (!ownIds.has(key)) target.add(key);
      aliases.set(link.momentId, target);
    }
    for (const [momentId, keys] of aliases) {
      if (keys.size === 0) continue;
      await tx
        .update(timelineMoments)
        .set({
          legacyKeys: sql`ARRAY(SELECT DISTINCT unnest(${timelineMoments.legacyKeys} || ${sql.param([...keys])}::text[]))`,
        })
        .where(and(eq(timelineMoments.teamId, teamId), eq(timelineMoments.id, momentId)));
    }
    await tx
      .delete(timelineMomentResetAliases)
      .where(eq(timelineMomentResetAliases.teamId, teamId));
    await tx
      .delete(timelineMomentRefreshQueue)
      .where(
        and(
          eq(timelineMomentRefreshQueue.teamId, teamId),
          eq(timelineMomentRefreshQueue.generation, RESET_MARKER_GENERATION),
        ),
      );
    return aliases.size;
  });
}
