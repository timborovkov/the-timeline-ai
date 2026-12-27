import { conversationReviews, type Db, rawEvents } from '@timeline/db';
import type { queue } from '@timeline/shared';
import { conversationReview } from '@timeline/shared';
import { setModelCallEventSource } from '@timeline/shared/billing';
import { UnrecoverableError } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';

import {
  AGENT_REPORT_SOURCE,
  processAgentReportReview,
} from '#src/workers/suggestions/agent-reports.js';
import { makeModelVersion } from '#src/workers/suggestions/common.js';
import type { SuggestionDeps, SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { processEmailThreadPages } from '#src/workers/suggestions/email-thread.js';
import { runSuggestionExtraction } from '#src/workers/suggestions/extraction.js';
import {
  conversationWindowSourceRef,
  isConversationReviewCurrent,
  markReviewComplete,
  markReviewMissingAnchor,
} from '#src/workers/suggestions/review-state.js';
import { conversationSource } from '#src/workers/suggestions/sources/conversation.js';

export async function scheduleConversationReview(
  deps: SuggestionDeps,
  row: typeof rawEvents.$inferSelect,
  identity: conversationReview.ConversationIdentity,
): Promise<void> {
  const quietUntil = conversationReview.quietUntilFor();
  const anchorMetadata = {
    kind: identity.kind,
    last_anchor_raw_event_id: row.id,
    last_anchor_occurred_at: row.occurredAt.toISOString(),
  };
  const isNewerAnchor = sql`(
          COALESCE(
            (SELECT ${rawEvents.occurredAt} FROM ${rawEvents} WHERE ${rawEvents.id} = ${conversationReviews.lastRawEventId}),
            (${conversationReviews.metadata} ->> 'last_anchor_occurred_at')::timestamptz
          ) IS NULL OR (
            COALESCE(
              (SELECT ${rawEvents.occurredAt} FROM ${rawEvents} WHERE ${rawEvents.id} = ${conversationReviews.lastRawEventId}),
              (${conversationReviews.metadata} ->> 'last_anchor_occurred_at')::timestamptz
            ),
            COALESCE(
              ${conversationReviews.lastRawEventId},
              (${conversationReviews.metadata} ->> 'last_anchor_raw_event_id')::uuid
            )
          ) < (${row.occurredAt.toISOString()}::timestamptz, ${row.id}::uuid)
        )`;
  const [review] = await deps.db
    .insert(conversationReviews)
    .values({
      teamId: row.teamId,
      conversationKey: identity.key,
      source: identity.source,
      status: 'pending',
      lastRawEventId: row.id,
      quietUntil,
      metadata: anchorMetadata,
    })
    .onConflictDoUpdate({
      target: [conversationReviews.teamId, conversationReviews.conversationKey],
      set: {
        status: 'pending',
        lastRawEventId: sql`CASE WHEN ${isNewerAnchor} THEN ${row.id}::uuid ELSE COALESCE(${conversationReviews.lastRawEventId}, ${row.id}::uuid) END`,
        quietUntil,
        // A newer anchor opens a fresh review, so a prior outcome (including a
        // thread-review supersession of an older parent) no longer applies.
        metadata: sql`CASE WHEN ${isNewerAnchor} THEN (${conversationReviews.metadata} - 'review_outcome' - 'superseded_by_conversation_key') || ${JSON.stringify(anchorMetadata)}::jsonb ELSE ${conversationReviews.metadata} END`,
        updatedAt: new Date(),
      },
      // Supersession only covers the parent anchor it was recorded for; a
      // replayed or older anchor must not reopen it, a newer one always may.
      setWhere: sql`${isNewerAnchor} OR ${identity.source === 'email'}`,
    })
    .returning({
      id: conversationReviews.id,
      teamId: conversationReviews.teamId,
      status: conversationReviews.status,
      quietUntil: conversationReviews.quietUntil,
    });
  const scheduledReview =
    review ?? (await loadPendingConversationReview(deps.db, row.teamId, identity.key));
  if (scheduledReview?.status !== 'pending') return;
  const delayMs = Math.max(0, scheduledReview.quietUntil.getTime() - Date.now());
  await deps.queue.enqueue(
    {
      scope: 'conversation_review',
      conversationReviewId: scheduledReview.id,
      teamId: scheduledReview.teamId,
    },
    { delayMs, jobIdSuffix: scheduledReview.quietUntil.toISOString() },
  );
  await supersedePendingSlackChannelReviewForThreadReply(deps.db, row);
}

async function loadPendingConversationReview(
  db: Db,
  teamId: string,
  conversationKey: string,
): Promise<{
  id: string;
  teamId: string;
  status: string;
  quietUntil: Date;
} | null> {
  const [review] = await db
    .select({
      id: conversationReviews.id,
      teamId: conversationReviews.teamId,
      status: conversationReviews.status,
      quietUntil: conversationReviews.quietUntil,
    })
    .from(conversationReviews)
    .where(
      and(
        eq(conversationReviews.teamId, teamId),
        eq(conversationReviews.conversationKey, conversationKey),
      ),
    )
    .limit(1);
  return review ?? null;
}

export async function processConversationReviewJob(
  deps: SuggestionDeps,
  data: queue.SuggestionConversationReviewJobData,
  state: SuggestionJobState,
  modelId: string,
): Promise<void> {
  const modelVersion = makeModelVersion(modelId);
  const rows = await deps.db
    .select({ review: conversationReviews, last: rawEvents })
    .from(conversationReviews)
    .leftJoin(rawEvents, eq(rawEvents.id, conversationReviews.lastRawEventId))
    .where(eq(conversationReviews.id, data.conversationReviewId))
    .limit(1);
  const hit = rows[0];
  if (!hit) {
    throw new UnrecoverableError(`conversation review ${data.conversationReviewId} not found`);
  }
  const review = hit.review;
  const last = hit.last;
  if (review.teamId !== data.teamId) {
    throw new UnrecoverableError(`conversation review ${data.conversationReviewId} team mismatch`);
  }
  setModelCallEventSource({ source: review.source });
  if (review.status !== 'pending') return;
  if (review.source === AGENT_REPORT_SOURCE) {
    await processAgentReportReview(deps, review, state, modelId);
    return;
  }
  if (!last) {
    await markReviewMissingAnchor(deps.db, review.id);
    return;
  }
  const now = new Date();
  if (review.quietUntil > now) {
    await deps.queue.enqueue(
      { scope: 'conversation_review', conversationReviewId: review.id, teamId: review.teamId },
      {
        delayMs: review.quietUntil.getTime() - now.getTime(),
        jobIdSuffix: review.quietUntil.toISOString(),
      },
    );
    return;
  }
  if (last.source !== 'email' && review.reviewedThroughRawEventId === last.id) return;

  const identity = conversationReview.conversationIdentityForRawEvent(last);
  if (!identity) {
    await markReviewComplete(deps.db, review.id, last, 'identity_missing');
    return;
  }
  if (identity.source === 'email') {
    await processEmailThreadPages(deps, { review, last, identity, state, modelId });
    return;
  }
  const window = await conversationReview.buildConversationEvidenceWindow(deps.db, {
    teamId: review.teamId,
    identity,
    anchorOccurredAt: last.occurredAt,
  });
  if (window.length === 0) {
    await markReviewComplete(deps.db, review.id, last);
    return;
  }
  // A root with a team-visible reply belongs to its thread review, which sees
  // the replies that may correct or withdraw it. The channel review anchors on
  // its latest remaining top-level message instead; the review still completes
  // through the root.
  let anchor = last;
  if (
    identity.kind === 'slack_conversation' &&
    (await conversationReview.isSlackThreadOwnedRoot(deps.db, last))
  ) {
    const latest = window.at(-1);
    // Messages through the review's checkpoint were already extracted; with
    // nothing newer left, the review only records the root as covered.
    const alreadyReviewed =
      latest &&
      review.reviewedThroughOccurredAt &&
      review.reviewedThroughRawEventId &&
      (latest.occurredAt < review.reviewedThroughOccurredAt ||
        (latest.occurredAt.getTime() === review.reviewedThroughOccurredAt.getTime() &&
          latest.id <= review.reviewedThroughRawEventId));
    const [replacement] =
      latest && !alreadyReviewed
        ? await deps.db
            .select()
            .from(rawEvents)
            .where(and(eq(rawEvents.teamId, review.teamId), eq(rawEvents.id, latest.id)))
            .limit(1)
        : [];
    if (!replacement) {
      await markReviewComplete(deps.db, review.id, last);
      return;
    }
    anchor = replacement;
  }
  const linkedContext = await conversationReview.buildLinkedContextWindow(deps.db, {
    teamId: review.teamId,
    identity,
    evidenceWindow: window,
  });
  if (!(await isConversationReviewCurrent(deps.db, review.id, last.id))) return;

  const proposalsCreated = await runSuggestionExtraction(
    deps,
    conversationSource(
      { anchor, teamId: review.teamId, modelVersion, modelId },
      {
        reviewId: review.id,
        key: review.conversationKey,
        window,
        linkedContext,
        reviewAnchorRawEventId: last.id,
      },
    ),
    state,
  );
  await markReviewComplete(
    deps.db,
    review.id,
    last,
    proposalsCreated > 0 ? 'proposal' : 'no_action',
    proposalsCreated > 0
      ? undefined
      : {
          sourceRefs: window.map((event) => conversationWindowSourceRef(identity.source, event)),
        },
  );
}

async function supersedePendingSlackChannelReviewForThreadReply(
  db: Db,
  row: typeof rawEvents.$inferSelect,
): Promise<void> {
  const thread = conversationReview.slackThreadInfoForRawEvent(row);
  if (!thread) return;

  const channelKey = conversationReview.slackChannelConversationKey({
    teamId: row.teamId,
    workspaceId: thread.workspaceId,
    channelId: thread.channelId,
  });
  const threadKey = `slack:${row.teamId}:${thread.workspaceId}:${thread.channelId}:thread:${thread.threadTs}`;

  const topLevelInChannel = sql`${rawEvents.teamId} = ${row.teamId}
            AND ${rawEvents.source} = 'slack'
            AND ${rawEvents.sourceMetadata} ->> 'slack_workspace_id' = ${thread.workspaceId}
            AND ${rawEvents.sourceMetadata} ->> 'slack_channel_id' = ${thread.channelId}
            AND ${rawEvents.sourceMetadata} ->> 'slack_thread_ts' IS NULL
            AND ${rawEvents.visibility} = 'team'
            AND COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'
            AND ${rawEvents.contentText} ~ '\\S'`;
  // Only messages the channel review would read count: a private, deleted or
  // blank one leaves nothing for it to review.
  // The thread review covers its root, so a pending channel review is only
  // redundant when that root is the sole top-level message it has not yet
  // reviewed. Any other unreviewed top-level message keeps the channel review.
  await db
    .update(conversationReviews)
    .set({
      status: 'completed',
      reviewedThroughRawEventId: sql`${conversationReviews.lastRawEventId}`,
      reviewedThroughOccurredAt: sql`(SELECT parent.occurred_at FROM raw_events AS parent WHERE parent.id = ${conversationReviews.lastRawEventId})`,
      metadata: sql`${conversationReviews.metadata} || ${JSON.stringify({
        review_outcome: 'superseded_by_thread_review',
        superseded_by_conversation_key: threadKey,
        reviewed_at: new Date().toISOString(),
      })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conversationReviews.teamId, row.teamId),
        eq(conversationReviews.conversationKey, channelKey),
        eq(conversationReviews.status, 'pending'),
        sql`EXISTS (
          SELECT 1
          FROM raw_events AS parent
          WHERE parent.id = ${conversationReviews.lastRawEventId}
            AND parent.team_id = ${row.teamId}
            AND parent.source = 'slack'
            AND parent.source_metadata ->> 'slack_workspace_id' = ${thread.workspaceId}
            AND parent.source_metadata ->> 'slack_channel_id' = ${thread.channelId}
            AND parent.source_metadata ->> 'slack_thread_ts' IS NULL
            AND parent.source_metadata ->> 'slack_message_ts' = ${thread.threadTs}
            AND NOT EXISTS (
              SELECT 1
              FROM ${rawEvents}
              WHERE ${topLevelInChannel}
                AND ${rawEvents.id} <> parent.id
                AND COALESCE(${rawEvents.sourceMetadata} ->> 'slack_message_ts', '') <> ${thread.threadTs}
                AND (${rawEvents.occurredAt}, ${rawEvents.id}) <= (parent.occurred_at, parent.id)
                AND CASE
                  WHEN ${conversationReviews.reviewedThroughRawEventId} IS NULL
                    OR ${conversationReviews.reviewedThroughOccurredAt} IS NULL
                  THEN ${rawEvents.occurredAt} > parent.occurred_at - ${sql.raw(`interval '${conversationReview.CONVERSATION_WINDOW_DAYS} days'`)}
                  ELSE (${rawEvents.occurredAt}, ${rawEvents.id}) > (${conversationReviews.reviewedThroughOccurredAt}, ${conversationReviews.reviewedThroughRawEventId})
                END
            )
        )`,
      ),
    );
}
