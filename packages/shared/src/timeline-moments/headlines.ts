import { type Db, rawEvents, timelineMomentEvents, timelineMoments, users } from '@timeline/db';
import { and, desc, eq, inArray } from 'drizzle-orm';

import { CONVERSATION_REVIEW_DEBOUNCE_MS } from '#src/conversation-review/index.js';
import type { TimelineMomentFamily } from '#src/timeline-moments/assignment.js';
import {
  buildTimelineMomentFromGroup,
  type TimelineMomentEvent,
} from '#src/timeline-moments/index.js';
import {
  generateTimelineMomentPresentation,
  timelineMomentPresentationEligibility,
  type GenerateTimelineMomentPresentationOptions,
} from '#src/timeline-moments/presentation.js';
import { rawEventIsActive } from '#src/visibility.js';

/** The newest events a headline reads; the prompt stays bounded on long rollups. */
const HEADLINE_EVENT_LIMIT = 50;
/** Work moments settle quickly; chat sessions wait out the conversation quiet window. */
const WORK_HEADLINE_DELAY_MS = 60_000;

/** Families whose deterministic titles already state the outcome exactly. */
const DETERMINISTIC_FAMILIES = new Set<TimelineMomentFamily>(['github_ci', 'github_commits']);

export function timelineMomentHeadlineDelayMs(family: TimelineMomentFamily): number | null {
  if (DETERMINISTIC_FAMILIES.has(family)) return null;
  return family === 'chat_session' || family === 'slack_thread'
    ? CONVERSATION_REVIEW_DEBOUNCE_MS
    : WORK_HEADLINE_DELAY_MS;
}

export type TimelineMomentHeadlineResult =
  { status: 'stored'; title: string } | { status: 'skipped'; reason: string };

/**
 * Writes an AI headline onto one materialized moment. The model reads only
 * the moment's own events, and a moment never spans audiences, so the
 * headline is visible to exactly the people who can read its sources.
 */
export async function generateTimelineMomentHeadline(
  db: Db,
  input: { teamId: string; momentId: string },
  options: Pick<GenerateTimelineMomentPresentationOptions, 'chatStructured' | 'model'> = {},
): Promise<TimelineMomentHeadlineResult> {
  const [moment] = await db
    .select()
    .from(timelineMoments)
    .where(and(eq(timelineMoments.teamId, input.teamId), eq(timelineMoments.id, input.momentId)))
    .limit(1);
  if (!moment) return { status: 'skipped', reason: 'moment_missing' };
  if (moment.aiSourceFingerprint === moment.sourceFingerprint) {
    return { status: 'skipped', reason: 'current' };
  }
  const family = (moment.metadata as { family?: TimelineMomentFamily } | null)?.family ?? 'other';
  if (DETERMINISTIC_FAMILIES.has(family)) return { status: 'skipped', reason: 'deterministic' };

  const rows = await db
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
  if (events.length === 0) return { status: 'skipped', reason: 'no_events' };
  const authorIds = [
    ...new Set(events.map((event) => event.authorUserId).filter((id): id is string => !!id)),
  ];
  const authorRows =
    authorIds.length > 0
      ? await db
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
  if (!built) return { status: 'skipped', reason: 'no_events' };
  const presented = {
    ...built,
    title: moment.deterministicTitle,
    preview: moment.deterministicPreview,
  };
  if (!timelineMomentPresentationEligibility(presented).eligible) {
    return { status: 'skipped', reason: 'not_eligible' };
  }
  const generated = await generateTimelineMomentPresentation(presented, {
    teamId: input.teamId,
    ...(options.model ? { model: options.model } : {}),
    ...(options.chatStructured ? { chatStructured: options.chatStructured } : {}),
  });
  if (generated.status === 'skipped') return { status: 'skipped', reason: generated.reason };
  // Stamp the fingerprint the headline was written from; a newer event makes it stale.
  await db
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
    );
  return { status: 'stored', title: generated.suggestion.title };
}
