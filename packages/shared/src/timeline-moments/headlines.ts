import {
  type Db,
  rawEvents,
  timelineMomentEvents,
  timelineMomentRefreshQueue,
  timelineMoments,
  users,
} from '@timeline/db';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  not,
  notInArray,
  or,
  sql,
  type SQLWrapper,
} from 'drizzle-orm';

import { activeWorkspaceCondition } from '#src/platform-admin/runtime.js';
import {
  momentVisibilityScope,
  visibilityScopeToken,
  type TimelineMomentFamily,
} from '#src/timeline-moments/assignment.js';
import { timelineMomentHeadlineDelayMs } from '#src/timeline-moments/headline-schedule.js';
import {
  buildTimelineMomentFromGroup,
  type TimelineMomentEvent,
} from '#src/timeline-moments/index.js';
import { RESET_MARKER_GENERATION } from '#src/timeline-moments/materialize.js';
import {
  generateTimelineMomentPresentation,
  timelineMomentPresentationEligibility,
  type GenerateTimelineMomentPresentationOptions,
} from '#src/timeline-moments/presentation.js';
import { rawEventIsActive } from '#src/visibility.js';

/** The newest events a headline reads; the prompt stays bounded on long rollups. */
const HEADLINE_EVENT_LIMIT = 50;
export interface DueTimelineMomentHeadline {
  teamId: string;
  momentId: string;
  requestedAt: Date;
}

/**
 * Moments whose last evidence change has waited out its family's delay. A
 * later change pushes `headline_requested_at` forward, which debounces
 * busy conversations.
 */
export async function listDueTimelineMomentHeadlines(
  db: Db,
  options: { now?: Date; limit?: number; excludeTeamIds?: readonly string[] } = {},
): Promise<DueTimelineMomentHeadline[]> {
  const now = (options.now ?? new Date()).getTime();
  const conversationDue = new Date(now - (timelineMomentHeadlineDelayMs('chat_session') ?? 0));
  const workDue = new Date(now - (timelineMomentHeadlineDelayMs('other') ?? 0));
  const rows = await db
    .select({
      teamId: timelineMoments.teamId,
      momentId: timelineMoments.id,
      requestedAt: timelineMoments.headlineRequestedAt,
    })
    .from(timelineMoments)
    .where(
      and(
        isNotNull(timelineMoments.headlineRequestedAt),
        lte(timelineMoments.headlineRequestedAt, workDue),
        sql`(${timelineMoments.metadata}->>'family' NOT IN ('chat_session', 'slack_thread')
          OR ${timelineMoments.headlineRequestedAt} <= ${conversationDue.toISOString()}::timestamptz)`,
        // Requests wait out a reset and are delivered once it completes.
        not(resetPending(timelineMoments.teamId)),
        // A paused workspace keeps its requests until it is active again.
        activeWorkspaceCondition(timelineMoments.teamId),
        // Requests waiting on paused usage stay on the moment until it returns.
        options.excludeTeamIds?.length
          ? notInArray(timelineMoments.teamId, [...options.excludeTeamIds])
          : undefined,
      ),
    )
    .orderBy(asc(timelineMoments.headlineRequestedAt))
    .limit(options.limit ?? 200);
  return rows.flatMap((row) => (row.requestedAt ? [{ ...row, requestedAt: row.requestedAt }] : []));
}

/** Clears a delivered request unless newer evidence asked again meanwhile. */
export async function clearTimelineMomentHeadlineRequest(
  db: Db,
  request: DueTimelineMomentHeadline,
): Promise<void> {
  await db
    .update(timelineMoments)
    .set({ headlineRequestedAt: null })
    .where(
      and(
        eq(timelineMoments.teamId, request.teamId),
        eq(timelineMoments.id, request.momentId),
        lte(timelineMoments.headlineRequestedAt, request.requestedAt),
      ),
    );
}

/**
 * Puts back a request whose job billing refused, so the headline waits for
 * usage to return instead of being lost. A newer request is left as it is.
 */
export async function restoreTimelineMomentHeadlineRequest(
  db: Db,
  request: DueTimelineMomentHeadline,
): Promise<void> {
  await db
    .update(timelineMoments)
    .set({ headlineRequestedAt: request.requestedAt })
    .where(
      and(
        eq(timelineMoments.teamId, request.teamId),
        eq(timelineMoments.id, request.momentId),
        isNull(timelineMoments.headlineRequestedAt),
      ),
    );
}

/** Workspaces holding a headline request older than `before`. */
export async function listTeamsWithHeadlineRequestsBefore(db: Db, before: Date): Promise<string[]> {
  const rows = await db
    .selectDistinct({ teamId: timelineMoments.teamId })
    .from(timelineMoments)
    .where(
      and(
        lt(timelineMoments.headlineRequestedAt, before),
        activeWorkspaceCondition(timelineMoments.teamId),
      ),
    );
  return rows.map((row) => row.teamId);
}

/** Gives up one workspace's headline requests older than `before`; the moments keep their plain titles. */
export async function expireTimelineMomentHeadlineRequests(
  db: Db,
  teamId: string,
  before: Date,
): Promise<number> {
  const expired = await db
    .update(timelineMoments)
    .set({ headlineRequestedAt: null })
    .where(and(eq(timelineMoments.teamId, teamId), lt(timelineMoments.headlineRequestedAt, before)))
    .returning({ id: timelineMoments.id });
  return expired.length;
}

export type TimelineMomentHeadlineResult =
  { status: 'stored'; title: string } | { status: 'skipped'; reason: string };

function skipped(reason: string): { status: 'skipped'; reason: string } {
  return { status: 'skipped', reason };
}

/** A team whose reset has not finished: its moments are about to be replaced. */
function resetPending(teamId: SQLWrapper) {
  return sql`EXISTS (
    SELECT 1 FROM ${timelineMomentRefreshQueue} AS marker
    WHERE marker.team_id = ${teamId} AND marker.generation = ${RESET_MARKER_GENERATION}
  )`;
}

/**
 * Writes an AI headline onto one materialized moment. The model reads only
 * the moment's own events, and a moment never spans audiences, so the
 * headline is visible to exactly the people who can read its sources.
 */
export async function generateTimelineMomentHeadline(
  db: Db,
  input: { teamId: string; momentId: string; requestedAt?: Date },
  options: Pick<GenerateTimelineMomentPresentationOptions, 'chatStructured' | 'model'> = {},
): Promise<TimelineMomentHeadlineResult> {
  // The header, its members and the refresh queue are read from one snapshot,
  // so the prompt (preview included) is built only from evidence that passed
  // the audience and pending-change checks.
  const prepared = await db.transaction(
    async (tx) => {
      const [moment] = await tx
        .select()
        .from(timelineMoments)
        .where(
          and(eq(timelineMoments.teamId, input.teamId), eq(timelineMoments.id, input.momentId)),
        )
        .limit(1);
      if (!moment) return skipped('moment_missing');
      // Stored text may predate edits that were never queued (an application
      // rollback drops the triggers); a reset rebuilds it before any prompt.
      const [pendingReset] = await tx
        .select({ id: timelineMomentRefreshQueue.id })
        .from(timelineMomentRefreshQueue)
        .where(
          and(
            eq(timelineMomentRefreshQueue.teamId, input.teamId),
            eq(timelineMomentRefreshQueue.generation, RESET_MARKER_GENERATION),
          ),
        )
        .limit(1);
      if (pendingReset) return skipped('pending_reset');
      if (moment.aiSourceFingerprint === moment.sourceFingerprint) {
        return skipped('current');
      }
      const family =
        (moment.metadata as { family?: TimelineMomentFamily } | null)?.family ?? 'other';
      const delay = timelineMomentHeadlineDelayMs(family);
      if (delay === null) return skipped('deterministic');
      // Evidence that arrived after this job was queued asked again; that
      // request runs once the conversation has been quiet long enough.
      const newer = moment.headlineRequestedAt;
      if (
        input.requestedAt &&
        newer &&
        newer > input.requestedAt &&
        newer.getTime() > Date.now() - delay
      ) {
        return skipped('not_due');
      }

      const rows = await tx
        .select({ event: rawEvents })
        .from(timelineMomentEvents)
        .innerJoin(rawEvents, eq(rawEvents.id, timelineMomentEvents.rawEventId))
        .where(
          and(
            eq(timelineMomentEvents.teamId, input.teamId),
            eq(timelineMomentEvents.momentId, input.momentId),
            eq(rawEvents.teamId, input.teamId),
            rawEventIsActive(),
          ),
        )
        .orderBy(desc(timelineMomentEvents.occurredAt))
        .limit(HEADLINE_EVENT_LIMIT);
      const events: TimelineMomentEvent[] = rows.map((row) => row.event);
      if (events.length === 0) return skipped('no_events');
      // A withdrawn member still linked means the projection is behind: the
      // stored title or preview may still quote it.
      const [withdrawn] = await tx
        .select({ id: rawEvents.id })
        .from(timelineMomentEvents)
        .innerJoin(rawEvents, eq(rawEvents.id, timelineMomentEvents.rawEventId))
        .where(
          and(
            eq(timelineMomentEvents.teamId, input.teamId),
            eq(timelineMomentEvents.momentId, input.momentId),
            not(rawEventIsActive()),
          ),
        )
        .limit(1);
      if (withdrawn) return skipped('pending_refresh');
      // Only text the moment's own audience may read goes to the model. A member
      // whose audience changed, or a queued change to a member, means the
      // projection is behind; the refresh requests a new headline once it lands.
      const audience = visibilityScopeToken({
        visibility: moment.visibility,
        visibilityOwnerUserId: moment.visibilityOwnerUserId,
        visibilityAuthorUserId: moment.visibilityAuthorUserId,
        visibilityUserIds: moment.visibilityUserIds ? [...moment.visibilityUserIds].sort() : null,
      });
      if (events.some((event) => visibilityScopeToken(momentVisibilityScope(event)) !== audience)) {
        return skipped('pending_refresh');
      }
      const [pending] = await tx
        .select({ id: timelineMomentRefreshQueue.id })
        .from(timelineMomentRefreshQueue)
        .where(
          and(
            eq(timelineMomentRefreshQueue.teamId, input.teamId),
            or(
              eq(timelineMomentRefreshQueue.momentId, input.momentId),
              and(
                gt(timelineMomentRefreshQueue.generation, 0),
                // Every linked member, sampled or not, active or withdrawn.
                inArray(
                  timelineMomentRefreshQueue.rawEventId,
                  tx
                    .select({ id: timelineMomentEvents.rawEventId })
                    .from(timelineMomentEvents)
                    .where(eq(timelineMomentEvents.momentId, input.momentId)),
                ),
              ),
            ),
          ),
        )
        .limit(1);
      if (pending) return skipped('pending_refresh');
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
      const built = buildTimelineMomentFromGroup(
        moment.momentKey,
        events,
        new Map(authorRows.map((row) => [row.id, row])),
        {
          now: new Date(),
          hydrated: {},
          artifactClustersByEventId: {},
          timezone: undefined,
          groupingMode: 'moments',
          hasAuthoritativeHydration: false,
        },
      );
      if (!built) return skipped('no_events');
      const presented = {
        ...built,
        title: moment.deterministicTitle,
        preview: moment.deterministicPreview,
      };
      const eligibility = timelineMomentPresentationEligibility(presented);
      // A chat earns a headline from its evidence alone; a weak title does not
      // make one short message worth a model call.
      const chat = presented.rawEvents.some(
        (event) => event.source === 'telegram' || event.source === 'slack',
      );
      const chatEvidence = eligibility.reasons.some(
        (reason) => reason === 'multi_message_chat' || reason === 'long_chat_message',
      );
      if (!eligibility.eligible || (chat && !chatEvidence)) return skipped('not_eligible');
      return { status: 'ready', moment, presented } as const;
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  if (prepared.status !== 'ready') return prepared;
  const { moment, presented } = prepared;
  const generated = await generateTimelineMomentPresentation(presented, {
    teamId: input.teamId,
    ...(options.model ? { model: options.model } : {}),
    ...(options.chatStructured ? { chatStructured: options.chatStructured } : {}),
  });
  if (generated.status === 'skipped') return { status: 'skipped', reason: generated.reason };
  // Stamp the fingerprint the headline was written from; evidence that
  // changed while it was generated leaves the row unmatched and the text unused.
  const written = await db
    .update(timelineMoments)
    .set({
      aiTitle: generated.suggestion.title,
      aiSummary: generated.suggestion.summary,
      aiTopicLabels: generated.suggestion.topicLabels,
      aiModel: generated.model,
      aiPromptVersion: generated.promptVersion,
      aiGeneratedAt: new Date(),
      aiSourceFingerprint: moment.sourceFingerprint,
    })
    .where(
      and(
        eq(timelineMoments.teamId, input.teamId),
        eq(timelineMoments.id, input.momentId),
        eq(timelineMoments.sourceFingerprint, moment.sourceFingerprint),
      ),
    )
    .returning({ id: timelineMoments.id });
  if (written.length === 0) return { status: 'skipped', reason: 'stale' };
  return { status: 'stored', title: generated.suggestion.title };
}
