import { conversationReviews, rawEvents } from '@timeline/db';
import { conversationReview, type reconciliation, suggestions } from '@timeline/shared';
import { and, eq, inArray, sql } from 'drizzle-orm';

import {
  makeModelVersion,
  type RawEventRow,
  recordFromUnknown,
  truncate,
} from '#src/workers/suggestions/common.js';
import type { SuggestionDeps, SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { runSuggestionExtraction } from '#src/workers/suggestions/extraction.js';
import { RequiredEvidenceBudgetError } from '#src/workers/suggestions/prompt.js';
import {
  conversationWindowSourceRef,
  isConversationReviewCurrent,
  markReviewComplete,
} from '#src/workers/suggestions/review-state.js';
import { conversationSource } from '#src/workers/suggestions/sources/conversation.js';
import type { EmailThreadStatement } from '#src/workers/suggestions/sources/types.js';

// Each page is up to a conversation window of emails and several model calls.
// A long thread continues in a follow-up job from the review checkpoint, so one
// job's run time and spend stay bounded while every email is still reviewed.
const EMAIL_THREAD_PAGES_PER_JOB = 4;
/** Later thread messages are context for stale changes, never proposal evidence. */
const EMAIL_THREAD_STATEMENT_CHARS = 600;
/** The newest statements decide what is stale; older ones give way on a long thread. */
const EMAIL_THREAD_LOOKAHEAD_STATEMENTS = 40;

export async function processEmailThreadPages(
  deps: SuggestionDeps,
  args: {
    review: typeof conversationReviews.$inferSelect;
    last: typeof rawEvents.$inferSelect;
    identity: conversationReview.ConversationIdentity;
    state: SuggestionJobState;
    modelId: string;
  },
): Promise<void> {
  const { review, last, identity, state, modelId } = args;
  const modelVersion = makeModelVersion(modelId);
  let sourceRefs: reconciliation.SourceRef[] = [];
  const metadata = recordFromUnknown(review.metadata);
  let hasProposal =
    metadata.email_page_anchor_id === last.id && metadata.email_page_has_proposal === true;
  const thread = { teamId: review.teamId, identity, through: last };
  // A newer envelope can contain an older dated assertion. Scan the thread
  // through the fixed anchor once independently of the model context.
  let threadChronology: EmailThreadStatement[] | undefined;
  const laterThan = (
    event: Pick<RawEventRow, 'id' | 'occurredAt'>,
    anchor: Pick<RawEventRow, 'id' | 'occurredAt'>,
  ) =>
    event.occurredAt > anchor.occurredAt ||
    (event.occurredAt.getTime() === anchor.occurredAt.getTime() && event.id > anchor.id);
  let pagesReviewed = 0;
  while (await isConversationReviewCurrent(deps.db, review.id, last.id, review.quietUntil)) {
    let pending = await conversationReview.listEmailThreadEvents(deps.db, {
      ...thread,
      unreviewedBy: review.id,
    });
    if (!pending.length) {
      await markReviewComplete(deps.db, review.id, last, hasProposal ? 'proposal' : 'no_action', {
        ...(sourceRefs.length ? { sourceRefs } : {}),
        expectedQuietUntil: review.quietUntil,
      });
      return;
    }
    if (pagesReviewed >= EMAIL_THREAD_PAGES_PER_JOB) {
      const checkpoint = pending[0]?.id ?? last.id;
      await deps.queue.enqueue(
        { scope: 'conversation_review', conversationReviewId: review.id, teamId: review.teamId },
        { jobIdSuffix: `${review.quietUntil.toISOString()}:email-page:${checkpoint}` },
      );
      return;
    }
    pagesReviewed++;
    if (!threadChronology) {
      threadChronology = [];
      const seenStatements = new Set<string>();
      let after: RawEventRow | undefined;
      while (!after || laterThan(last, after)) {
        const events = await conversationReview.listEmailThreadEvents(deps.db, {
          ...thread,
          ...(after ? { after } : {}),
        });
        const tail = events.at(-1);
        if (!tail) break;
        for (const { id, occurredAt, contentText } of events) {
          for (const { quoted, ...statement } of emailThreadStatements({
            id,
            occurredAt,
            contentText: contentText ?? '',
          })) {
            // Quoted history repeats bodies the thread already holds. An email's own
            // message is kept even when it repeats earlier wording.
            const body = statement.contentText.replace(/\s+/g, ' ').toLowerCase();
            if (quoted && seenStatements.has(body)) continue;
            seenStatements.add(body);
            threadChronology.push(statement);
          }
        }
        after = tail;
      }
    }

    let pageAnchor: typeof rawEvents.$inferSelect;
    let pageProposals: number;
    // Required evidence never truncates an unreviewed email. Split the page
    // before inference if the complete set cannot fit in one input.
    for (;;) {
      const anchor = pending.at(-1);
      if (!anchor) throw new Error('Email thread page has no anchor');
      pageAnchor = anchor;
      const completeEmailIds = new Set(pending.map((event) => event.id));
      const reviewedLaterEmailIds = new Set<string>();
      const context = await conversationReview.buildConversationEvidenceWindow(deps.db, {
        teamId: review.teamId,
        identity,
        anchorOccurredAt: last.occurredAt,
      });
      const relevantContext = context.filter((event) => {
        if (completeEmailIds.has(event.id)) return false;
        if (!laterThan(event, anchor)) return true;
        // Keep later decisions available for chronology without making
        // already-reviewed bodies part of the pending page's required budget.
        const reviewed =
          recordFromUnknown(event.sourceMetadata).email_thread_review_id === review.id;
        if (reviewed) reviewedLaterEmailIds.add(event.id);
        return reviewed;
      });
      const window = [
        ...relevantContext,
        ...pending.map((event) => ({ ...event, contentText: event.contentText?.trim() ?? '' })),
      ].sort(
        (first, second) =>
          first.occurredAt.getTime() - second.occurredAt.getTime() ||
          first.id.localeCompare(second.id),
      );
      const linkedContext = await conversationReview.buildLinkedContextWindow(deps.db, {
        teamId: review.teamId,
        identity,
        evidenceWindow: window,
      });
      if (!(await isConversationReviewCurrent(deps.db, review.id, last.id, review.quietUntil)))
        return;
      try {
        pageProposals = await runSuggestionExtraction(
          deps,
          conversationSource(
            { anchor, teamId: review.teamId, modelVersion, modelId },
            {
              reviewId: review.id,
              key: review.conversationKey,
              window,
              linkedContext,
              completeEmailIds,
              reviewedLaterEmailIds,
              emailChronologyLookahead: threadChronology
                .filter(({ id }) => !completeEmailIds.has(id) && !reviewedLaterEmailIds.has(id))
                .slice(-EMAIL_THREAD_LOOKAHEAD_STATEMENTS),
              reviewAnchorRawEventId: last.id,
              reviewAnchorQuietUntil: review.quietUntil,
            },
          ),
          state,
        );
        break;
      } catch (error) {
        if (!(error instanceof RequiredEvidenceBudgetError) || pending.length === 1) throw error;
        pending = pending.slice(0, Math.ceil(pending.length / 2));
      }
    }
    hasProposal ||= pageProposals > 0;
    const advanced = await deps.db.transaction(async (tx) => {
      const [current] = await tx
        .update(conversationReviews)
        .set({
          reviewedThroughRawEventId: sql`CASE WHEN (${conversationReviews.reviewedThroughOccurredAt}, ${conversationReviews.reviewedThroughRawEventId}) > (${pageAnchor.occurredAt.toISOString()}::timestamptz, ${pageAnchor.id}::uuid) THEN ${conversationReviews.reviewedThroughRawEventId} ELSE ${pageAnchor.id}::uuid END`,
          reviewedThroughOccurredAt: sql`GREATEST(${conversationReviews.reviewedThroughOccurredAt}, ${pageAnchor.occurredAt.toISOString()}::timestamptz)`,
          metadata: sql`${conversationReviews.metadata} || ${JSON.stringify({
            email_page_anchor_id: last.id,
            email_page_has_proposal: hasProposal,
          })}::jsonb`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(conversationReviews.id, review.id),
            eq(conversationReviews.status, 'pending'),
            eq(conversationReviews.lastRawEventId, last.id),
            eq(conversationReviews.quietUntil, review.quietUntil),
          ),
        )
        .returning({ id: conversationReviews.id });
      if (!current) return false;
      await tx
        .update(rawEvents)
        .set({
          sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${JSON.stringify(
            {
              email_thread_review_id: review.id,
            },
          )}::jsonb`,
        })
        .where(
          and(
            eq(rawEvents.teamId, review.teamId),
            inArray(
              rawEvents.id,
              pending.map((event) => event.id),
            ),
          ),
        );
      return true;
    });
    if (!advanced) return;
    sourceRefs = pending.map((event) =>
      conversationWindowSourceRef(identity.source, {
        ...event,
        contentText: event.contentText?.trim() ?? '',
      }),
    );
  }
}

/** Each message of an email, split from its quoted history, at its original time. */
function emailThreadStatements(
  event: Pick<RawEventRow, 'id' | 'occurredAt'> & { contentText: string },
): (EmailThreadStatement & { quoted: boolean })[] {
  // The email's own message comes last; a quoted date the parser cannot read falls
  // back to the email's time, so position, not time, tells them apart.
  return suggestions
    .chronologicalLifecycleEvidence([{ ...event, source: 'email' }])
    .flatMap((part, index, parts) =>
      part.contentText.trim()
        ? [
            {
              id: event.id,
              contentText: truncate(part.contentText.trim(), EMAIL_THREAD_STATEMENT_CHARS),
              occurredAt: part.occurredAt ?? event.occurredAt,
              quoted: index < parts.length - 1,
            },
          ]
        : [],
    );
}
