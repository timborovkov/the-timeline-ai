import {
  conversationReviews,
  type Db,
  type rawEvents,
  reconciliationOutputs,
  reconciliationRuns,
} from '@timeline/db';
import { type conversationReview, reconciliation } from '@timeline/shared';
import { and, eq, isNull, sql } from 'drizzle-orm';

const CONVERSATION_NO_ACTION_RECONCILIATION_VERSION = 'conversation-no-action-2026-06';

export async function isConversationReviewCurrent(
  db: Db,
  reviewId: string,
  lastRawEventId: string,
  expectedQuietUntil?: Date,
): Promise<boolean> {
  const [review] = await db
    .select({ id: conversationReviews.id })
    .from(conversationReviews)
    .where(
      and(
        eq(conversationReviews.id, reviewId),
        eq(conversationReviews.status, 'pending'),
        eq(conversationReviews.lastRawEventId, lastRawEventId),
        expectedQuietUntil ? eq(conversationReviews.quietUntil, expectedQuietUntil) : undefined,
      ),
    )
    .limit(1);
  return Boolean(review);
}

export async function markReviewMissingAnchor(db: Db, reviewId: string): Promise<void> {
  await db
    .update(conversationReviews)
    .set({
      status: 'completed',
      metadata: sql`${conversationReviews.metadata} || ${JSON.stringify({
        review_outcome: 'anchor_missing',
        reviewed_at: new Date().toISOString(),
      })}::jsonb`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conversationReviews.id, reviewId),
        eq(conversationReviews.status, 'pending'),
        isNull(conversationReviews.lastRawEventId),
      ),
    );
}

export async function markReviewComplete(
  db: Db,
  reviewId: string,
  last: typeof rawEvents.$inferSelect,
  outcome = 'no_action',
  opts: { sourceRefs?: reconciliation.SourceRef[]; expectedQuietUntil?: Date } = {},
): Promise<void> {
  const reviewedAt = new Date();
  await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(conversationReviews)
      .set({
        status: 'completed',
        reviewedThroughRawEventId: last.id,
        reviewedThroughOccurredAt: last.occurredAt,
        metadata: sql`${conversationReviews.metadata} || ${JSON.stringify({
          review_outcome: outcome,
          reviewed_at: reviewedAt.toISOString(),
        })}::jsonb`,
        updatedAt: reviewedAt,
      })
      .where(
        and(
          eq(conversationReviews.id, reviewId),
          eq(conversationReviews.status, 'pending'),
          eq(conversationReviews.lastRawEventId, last.id),
          opts.expectedQuietUntil
            ? eq(conversationReviews.quietUntil, opts.expectedQuietUntil)
            : undefined,
        ),
      )
      .returning({
        id: conversationReviews.id,
        teamId: conversationReviews.teamId,
        conversationKey: conversationReviews.conversationKey,
      });

    if (!updated || outcome !== 'no_action') return;
    await writeConversationNoActionOutput(tx, updated, last, reviewedAt, opts.sourceRefs);
  });
}

async function writeConversationNoActionOutput(
  tx: Parameters<Parameters<Db['transaction']>[0]>[0],
  review: { id: string; teamId: string; conversationKey: string },
  last: typeof rawEvents.$inferSelect,
  now: Date,
  sourceRefsOverride?: reconciliation.SourceRef[],
): Promise<void> {
  const fallbackSourceRef = rawEventSourceRef(last);
  const sourceRefs =
    sourceRefsOverride && sourceRefsOverride.length > 0
      ? uniqueSourceRefs(sourceRefsOverride)
      : [fallbackSourceRef];
  const sourcePayloadRefs = sourceRefs
    .map((ref) => ref.sourcePayloadRef)
    .filter((value): value is string => typeof value === 'string' && value.length > 0);
  const [run] = await tx
    .insert(reconciliationRuns)
    .values({
      teamId: review.teamId,
      trigger: 'raw_event',
      scope: 'conversation_review:no_action',
      status: 'completed',
      inputFingerprint: reconciliation.reconciliationDedupeKey('conversation-no-action-run', {
        teamId: review.teamId,
        reviewId: review.id,
        conversationKey: review.conversationKey,
        rawEventId: last.id,
        sourceRefs,
      }),
      engineVersion: CONVERSATION_NO_ACTION_RECONCILIATION_VERSION,
      completedAt: now,
      metrics: { no_action_count: 1, source_ref_count: sourceRefs.length },
    })
    .onConflictDoUpdate({
      target: [
        reconciliationRuns.teamId,
        reconciliationRuns.inputFingerprint,
        reconciliationRuns.engineVersion,
      ],
      set: {
        status: 'completed',
        completedAt: now,
        metrics: { no_action_count: 1, source_ref_count: sourceRefs.length },
      },
    })
    .returning({ id: reconciliationRuns.id });
  if (!run) throw new Error('Failed to create conversation no-action reconciliation run');

  const dedupeKey = reconciliation.buildOutputDedupeKey({
    teamId: review.teamId,
    clusterId: null,
    targetKind: 'cluster_identity',
    operation: 'noop',
    targetId: null,
    targetIdentity: review.conversationKey,
    sourceRefs,
    authorityPolicyVersion: CONVERSATION_NO_ACTION_RECONCILIATION_VERSION,
    plannerVersion: CONVERSATION_NO_ACTION_RECONCILIATION_VERSION,
  });

  await tx
    .insert(reconciliationOutputs)
    .values({
      teamId: review.teamId,
      runId: run.id,
      outputKind: 'no_action',
      targetKind: 'cluster_identity',
      operation: 'noop',
      targetId: null,
      payload: {
        planner: 'conversation_review',
        review_id: review.id,
        conversation_key: review.conversationKey,
        raw_event_id: last.id,
        outcome: 'no_action',
        reason: 'conversation_review_completed_without_proposals',
      },
      authorityDecision: {
        decision: 'blocked',
        reason: 'no_action',
        policy_version: CONVERSATION_NO_ACTION_RECONCILIATION_VERSION,
      },
      confidence: 'medium',
      requiresApproval: false,
      sourceRefs,
      sourcePayloadRefs,
      visibility: last.visibility,
      visibilityOwnerUserId: last.visibilityOwnerUserId,
      visibilityUserIds: last.visibilityUserIds,
      visibilityFloor: last.visibility,
      visibilityFloorOwnerUserId: last.visibilityOwnerUserId,
      visibilityFloorUserIds: last.visibilityUserIds,
      dedupeKey,
      status: 'applied',
    })
    .onConflictDoUpdate({
      target: [reconciliationOutputs.teamId, reconciliationOutputs.dedupeKey],
      set: {
        runId: run.id,
        payload: {
          planner: 'conversation_review',
          review_id: review.id,
          conversation_key: review.conversationKey,
          raw_event_id: last.id,
          outcome: 'no_action',
          reason: 'conversation_review_completed_without_proposals',
        },
        authorityDecision: {
          decision: 'blocked',
          reason: 'no_action',
          policy_version: CONVERSATION_NO_ACTION_RECONCILIATION_VERSION,
        },
        sourceRefs,
        sourcePayloadRefs,
        visibility: last.visibility,
        visibilityOwnerUserId: last.visibilityOwnerUserId,
        visibilityUserIds: last.visibilityUserIds,
        visibilityFloor: last.visibility,
        visibilityFloorOwnerUserId: last.visibilityOwnerUserId,
        visibilityFloorUserIds: last.visibilityUserIds,
        status: 'applied',
        updatedAt: now,
      },
    });
}

export function conversationWindowSourceRef(
  source: string,
  event: conversationReview.ConversationEvidenceEvent,
): reconciliation.SourceRef {
  const sourceRef: reconciliation.SourceRef = {
    source,
    rawEventId: event.id,
  };
  const sourcePayloadRef = reconciliation.sourcePayloadRefFromMetadata(event.sourceMetadata);
  if (sourcePayloadRef) sourceRef.sourcePayloadRef = sourcePayloadRef;
  return sourceRef;
}

function rawEventSourceRef(row: typeof rawEvents.$inferSelect): reconciliation.SourceRef {
  const sourceRef: reconciliation.SourceRef = {
    source: row.source,
    rawEventId: row.id,
  };
  const sourcePayloadRef = sourcePayloadRefFromRawEvent(row);
  if (sourcePayloadRef) sourceRef.sourcePayloadRef = sourcePayloadRef;
  return sourceRef;
}

function uniqueSourceRefs(sourceRefs: reconciliation.SourceRef[]): reconciliation.SourceRef[] {
  const seen = new Set<string>();
  return sourceRefs.filter((ref) => {
    const key = `${ref.source}:${ref.rawEventId ?? ''}:${ref.sourcePayloadRef ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function sourcePayloadRefFromRawEvent(row: typeof rawEvents.$inferSelect): string | null {
  return reconciliation.sourcePayloadRefFromMetadata(row.sourceMetadata);
}
