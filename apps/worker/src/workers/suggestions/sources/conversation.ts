import { suggestions } from '@timeline/shared';

import { stampSuggestionMetadata } from '#src/workers/suggestions/common.js';
import { isConversationReviewCurrent } from '#src/workers/suggestions/review-state.js';
import type {
  ConversationEvidence,
  ExtractionRun,
  ExtractionSource,
} from '#src/workers/suggestions/sources/types.js';

/**
 * A reviewed conversation window: a Slack or Telegram conversation, or one page
 * of an email thread. Email pages also carry which emails are new on this page
 * and which later emails the thread has already reviewed.
 */
export function conversationSource(
  run: ExtractionRun,
  review: ConversationEvidence & {
    reviewId: string;
    key: string;
    reviewAnchorRawEventId?: string;
    reviewAnchorQuietUntil?: Date;
  },
): ExtractionSource {
  const { reviewId, key, reviewAnchorRawEventId, reviewAnchorQuietUntil, ...conversation } = review;
  return {
    ...run,
    conversation,
    singleEvent: false,
    focusObjectId: null,
    alreadyExtracted: () => false,
    explicitMerge: { continueAfterMerge: conversation.window.length !== 1 },
    pendingAmendments: true,
    packInput: () => ({}),
    anchorPackId: run.anchor.id,
    draftInstructions: '',
    preservePersonEmails: false,
    isCurrent: (db) =>
      isConversationReviewCurrent(
        db,
        reviewId,
        reviewAnchorRawEventId ?? run.anchor.id,
        reviewAnchorQuietUntil,
      ),
    dedupe: { documentChunkId: null, rawEventId: null, conversationKey: key, includeItems: false },
    proposalMetadata: {
      conversation_review_id: reviewId,
      conversation_key: key,
      evidence_window_hash: suggestions.suggestionDedupeKey(conversation.window.map((ev) => ev.id)),
      review_outcome: 'proposal',
    },
    settle: (db, proposalsCreated, modelVersion) =>
      stampSuggestionMetadata(db, run.anchor.id, {
        conversation_reviewed_at: new Date().toISOString(),
        conversation_review_id: reviewId,
        conversation_key: key,
        suggestion_model_version: modelVersion,
        ...(proposalsCreated === 0
          ? { cross_source_evidence_no_action_reason: 'model_no_action' }
          : {}),
      }),
  };
}
