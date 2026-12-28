import { randomUUID } from 'node:crypto';

import { agentSuggestionItems, agentSuggestions, objectChanges } from '@timeline/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import { recordFromUnknown } from '#src/objects/row.js';
import type { AcceptanceOutcome } from '#src/suggestions/acceptance-transaction.js';
import { applyItem } from '#src/suggestions/apply/index.js';
import { automaticApprovalRevision } from '#src/suggestions/auto-approval.js';
import { reconcileObjectMerge } from '#src/suggestions/canonical-changes.js';
import { log, type SuggestionContext } from '#src/suggestions/context.js';
import {
  reconcileAcceptedItemBestEffort,
  retireOlderTaskVersion,
} from '#src/suggestions/dedupe.js';
import {
  applyFailureDetail,
  ExpectedSuggestionApplyFailure,
  isExpectedApplyFailure,
  suggestionApplyFailureReason,
  TransactionalSuggestionApplyFailure,
} from '#src/suggestions/errors.js';
import { itemEvidenceRawEventIds } from '#src/suggestions/evidence.js';
import { objectMergePayload } from '#src/suggestions/kinds/object.js';
import { resolveCurrentObjectId, resolveCurrentObjectIds } from '#src/suggestions/payload-refs.js';
import { suggestionVisibilityPredicate } from '#src/suggestions/predicates.js';
import { writeProjectedOutputStatusForItem } from '#src/suggestions/projection.js';
import { loadBundle } from '#src/suggestions/read.js';
import {
  ACCEPTANCE_ATTEMPT_METADATA_KEY,
  ACCEPTANCE_STARTED_AT_METADATA_KEY,
  archiveRejectedSuggestionCreateResult,
  recoverInterruptedTaskCreateAcceptances,
  refreshBundleStatus,
  supersedeItem,
} from '#src/suggestions/resolution.js';
import {
  reconcileStaleActionableItemsBestEffort,
  staleActionableItemReason,
  staleObjectTargetReason,
} from '#src/suggestions/stale.js';
import type { SuggestionItem } from '#src/suggestions/types.js';

const APPLY_FAILURE_METADATA_KEY = 'apply_failure';
const ACCEPTANCE_HEARTBEAT_INTERVAL_MS = 30 * 1000;

function activeAcceptanceAttempt(itemId: string, attemptId: string) {
  return and(
    eq(agentSuggestionItems.id, itemId),
    eq(agentSuggestionItems.status, 'accepted'),
    sql`${agentSuggestionItems.metadata} ->> ${ACCEPTANCE_ATTEMPT_METADATA_KEY} = ${attemptId}`,
  );
}

function startAcceptanceHeartbeat(
  ctx: SuggestionContext,
  itemId: string,
  attemptId: string,
): () => void {
  const timer = setInterval(() => {
    void ctx.db
      .update(agentSuggestionItems)
      .set({ updatedAt: new Date() })
      .where(activeAcceptanceAttempt(itemId, attemptId))
      .catch((error: unknown) => {
        log.warn({ err: error, itemId }, 'Suggestion acceptance heartbeat failed');
      });
  }, ACCEPTANCE_HEARTBEAT_INTERVAL_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return () => {
    clearInterval(timer);
  };
}

function acceptancePriority(item: SuggestionItem): number {
  // Explicit hubs must exist before a task resolves createProjectName. Otherwise
  // that task can create the same project and strand its sibling localRef.
  if (
    item.operation === 'create' &&
    item.targetKind === 'object' &&
    item.proposedPayload.type !== 'task'
  )
    return 0;
  if (item.operation === 'create' && (item.targetKind === 'task' || item.targetKind === 'object'))
    return 1;
  if (item.operation === 'create' && item.targetKind === 'object_note') return 2;
  return 3;
}

function orderSuggestionItemsForAcceptance(items: SuggestionItem[]): SuggestionItem[] {
  return [...items].sort((left, right) => {
    const priority = acceptancePriority(left) - acceptancePriority(right);
    if (priority !== 0) return priority;
    return left.id.localeCompare(right.id);
  });
}

export async function acceptSuggestionItemWithOutcome(
  ctx: SuggestionContext,
  itemId: string,
): Promise<AcceptanceOutcome> {
  await ctx.ensureMember();
  await recoverInterruptedTaskCreateAcceptances(ctx);
  const rows = await ctx.db
    .select({
      item: agentSuggestionItems,
      suggestion: agentSuggestions,
      // Rows written by PostgreSQL can have sub-millisecond precision.
      updatedAtVersion: sql<string>`${agentSuggestionItems.updatedAt}::text`,
    })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.id, itemId),
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
        isNull(agentSuggestionItems.resolvedAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const isPackBacked =
    typeof recordFromUnknown(row.suggestion.metadata).evidence_pack_fingerprint === 'string';
  const requiresTransactionalAcceptance =
    isPackBacked ||
    ctx.recordMaintenanceWorker === true ||
    itemEvidenceRawEventIds(row.item.metadata).length > 0 ||
    Object.hasOwn(recordFromUnknown(row.item.metadata), 'planned_date_evidence') ||
    Object.hasOwn(recordFromUnknown(row.item.metadata), 'task_field_evidence') ||
    (row.item.operation === 'update' &&
      (row.item.targetKind === 'task' || row.item.targetKind === 'object') &&
      recordFromUnknown(row.item.proposedPayload).parentObjectId !== undefined) ||
    typeof recordFromUnknown(row.suggestion.metadata).document_version_id === 'string' ||
    row.item.targetKind === 'board_membership';
  if (requiresTransactionalAcceptance && ctx.acceptance.kind === 'root') {
    await ctx.beforeApplyItem?.(itemId);
    try {
      return await ctx.acceptance.run(itemId);
    } catch (error) {
      if (!(error instanceof TransactionalSuggestionApplyFailure)) throw error;
      const outcome = await recordRolledBackApplyFailure(ctx, error);
      if (outcome === 'lost_race') return null;
      if (outcome === 'superseded') return 'superseded';
      if (isExpectedApplyFailure(error.applyError)) {
        throw new ExpectedSuggestionApplyFailure(error.failureReason, {
          cause: error.applyError,
        });
      }
      throw error.applyError;
    }
  }
  const automatic = ctx.recordMaintenanceWorker
    ? await automaticApprovalRevision(ctx, row.item, row.suggestion)
    : null;
  const automaticRevision = automatic?.revision ?? null;
  if (ctx.recordMaintenanceWorker && automaticRevision === null) return null;
  const resolutionActor = automaticRevision === null ? ctx.userId : null;
  const staleReason = await staleActionableItemReason(ctx, row.item);
  if (staleReason) {
    const superseded = await supersedeItem(ctx, itemId, null, staleReason);
    if (superseded) {
      await reconcileStaleActionableItemsBestEffort(ctx, {
        suggestionItemId: itemId,
        suggestionId: row.suggestion.id,
        op: 'accept_stale',
      });
    }
    return superseded ? 'superseded' : null;
  }
  const acceptanceAttemptId = randomUUID();
  const acceptanceStartedAt = new Date();
  const [claimed] = await ctx.db
    .update(agentSuggestionItems)
    .set({
      status: 'accepted',
      resolvedAt: acceptanceStartedAt,
      resolvedByUserId: resolutionActor,
      metadata: sql`(${agentSuggestionItems.metadata} - ${APPLY_FAILURE_METADATA_KEY}) || ${JSON.stringify(
        {
          approval_decision: automaticRevision === null ? 'human' : 'automatic',
          ...(automaticRevision !== null ? { approval_policy_revision: automaticRevision } : {}),
          [ACCEPTANCE_ATTEMPT_METADATA_KEY]: acceptanceAttemptId,
          [ACCEPTANCE_STARTED_AT_METADATA_KEY]: acceptanceStartedAt.toISOString(),
        },
      )}::jsonb`,
      updatedAt: acceptanceStartedAt,
      failureReason: null,
    })
    .where(
      and(
        eq(agentSuggestionItems.id, itemId),
        isNull(agentSuggestionItems.resolvedAt),
        inArray(agentSuggestionItems.status, ['pending', 'failed']),
        ...(ctx.acceptance.kind === 'transaction'
          ? [sql`${agentSuggestionItems.updatedAt}::text = ${row.updatedAtVersion}`]
          : []),
      ),
    )
    .returning();
  if (!claimed) return null;
  let resultId: string | null;
  const stopHeartbeat = startAcceptanceHeartbeat(ctx, itemId, acceptanceAttemptId);
  try {
    await ctx.beforeApplyItem?.(itemId);
    resultId = await applyItem(ctx, claimed, automatic);
  } catch (err) {
    const failureReason = suggestionApplyFailureReason(err);
    if (ctx.acceptance.kind === 'transaction') {
      throw new TransactionalSuggestionApplyFailure(
        claimed,
        row.updatedAtVersion,
        failureReason,
        err,
      );
    }
    const recordedFailure = await ctx.db.transaction(async (tx) => {
      const [failed] = await tx
        .update(agentSuggestionItems)
        .set({
          status: 'failed',
          failureReason,
          resolvedAt: null,
          resolvedByUserId: null,
          metadata: sql`(${agentSuggestionItems.metadata} - ${ACCEPTANCE_ATTEMPT_METADATA_KEY} - ${ACCEPTANCE_STARTED_AT_METADATA_KEY}) || ${JSON.stringify({ [APPLY_FAILURE_METADATA_KEY]: applyFailureDetail(err) })}::jsonb`,
          updatedAt: new Date(),
        })
        .where(activeAcceptanceAttempt(itemId, acceptanceAttemptId))
        .returning({ id: agentSuggestionItems.id });
      if (!failed) return false;
      await writeProjectedOutputStatusForItem(ctx, tx, claimed, 'failed', {
        projection_failure_reason: failureReason,
      });
      return true;
    });
    if (!recordedFailure) return null;
    await refreshBundleStatus(ctx, row.suggestion.id, resolutionActor);
    const staleReason = await staleActionableItemReason(ctx, { ...claimed, status: 'failed' });
    if (staleReason && (await supersedeItem(ctx, itemId, null, staleReason))) {
      await reconcileStaleActionableItemsBestEffort(ctx, {
        suggestionItemId: itemId,
        suggestionId: row.suggestion.id,
        op: 'accept_failure',
      });
      return 'superseded';
    }
    await reconcileStaleActionableItemsBestEffort(ctx, {
      suggestionItemId: itemId,
      suggestionId: row.suggestion.id,
      op: 'accept_failure',
    });
    if (isExpectedApplyFailure(err)) {
      throw new ExpectedSuggestionApplyFailure(failureReason, { cause: err });
    }
    throw err;
  } finally {
    stopHeartbeat();
  }
  const taskUpdateUndoAvailable =
    automaticRevision !== null &&
    row.item.operation === 'update' &&
    Boolean(
      (
        await ctx.db
          .select({ id: objectChanges.id })
          .from(objectChanges)
          .where(
            and(eq(objectChanges.teamId, ctx.teamId), eq(objectChanges.approvalItemId, itemId)),
          )
          .limit(1)
      )[0],
    );
  const finalized = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(agentSuggestionItems)
      .set({
        resultId,
        metadata: sql`(${agentSuggestionItems.metadata} - ${ACCEPTANCE_ATTEMPT_METADATA_KEY} - ${ACCEPTANCE_STARTED_AT_METADATA_KEY}) || ${JSON.stringify(taskUpdateUndoAvailable ? { task_update_undo_available: true } : {})}::jsonb`,
        updatedAt: new Date(),
        failureReason: null,
      })
      .where(activeAcceptanceAttempt(itemId, acceptanceAttemptId))
      .returning({ metadata: agentSuggestionItems.metadata });
    if (!updated) return null;
    await writeProjectedOutputStatusForItem(ctx, tx, claimed, 'applied', {
      projection_result_id: resultId,
    });
    return updated;
  });
  if (!finalized) {
    const [current] = await ctx.db
      .select({ status: agentSuggestionItems.status })
      .from(agentSuggestionItems)
      .where(and(eq(agentSuggestionItems.teamId, ctx.teamId), eq(agentSuggestionItems.id, itemId)))
      .limit(1);
    if (current?.status === 'rejected' || current?.status === 'superseded') {
      await archiveRejectedSuggestionCreateResult(ctx, claimed);
    }
    return null;
  }
  await refreshBundleStatus(ctx, row.suggestion.id, resolutionActor);
  const merged = recordFromUnknown(finalized.metadata).merged_into_existing === true;
  // A merge only fills gaps in the existing record, so pending updates to it still stand.
  await reconcileAcceptedItemBestEffort(ctx, { ...claimed, resultId: merged ? null : resultId });
  await reconcileStaleActionableItemsBestEffort(ctx, {
    suggestionItemId: itemId,
    suggestionId: row.suggestion.id,
    op: 'accept',
  });
  return merged ? 'merged' : 'accepted';
}

export async function acceptSuggestionItem(
  ctx: SuggestionContext,
  itemId: string,
): Promise<boolean> {
  return (await acceptSuggestionItemWithOutcome(ctx, itemId)) !== null;
}

async function recordRolledBackApplyFailure(
  ctx: SuggestionContext,
  failure: TransactionalSuggestionApplyFailure,
): Promise<'failed' | 'superseded' | 'lost_race'> {
  const attempted = recordFromUnknown(failure.claimedItem.metadata);
  const decision = {
    approval_decision: attempted.approval_decision,
    approval_policy_revision: attempted.approval_policy_revision,
    [APPLY_FAILURE_METADATA_KEY]: applyFailureDetail(failure.applyError),
  };
  const failed = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(agentSuggestionItems)
      .set({
        status: 'failed',
        failureReason: failure.failureReason,
        resolvedAt: null,
        resolvedByUserId: null,
        metadata: sql`(${agentSuggestionItems.metadata} - ${ACCEPTANCE_ATTEMPT_METADATA_KEY} - ${ACCEPTANCE_STARTED_AT_METADATA_KEY}) || ${JSON.stringify(decision)}::jsonb`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agentSuggestionItems.id, failure.claimedItem.id),
          eq(agentSuggestionItems.teamId, ctx.teamId),
          isNull(agentSuggestionItems.resolvedAt),
          inArray(agentSuggestionItems.status, ['pending', 'failed']),
          sql`${agentSuggestionItems.updatedAt}::text = ${failure.preClaimUpdatedAt}`,
        ),
      )
      .returning();
    if (!updated) return null;
    await writeProjectedOutputStatusForItem(ctx, tx, updated, 'failed', {
      projection_failure_reason: failure.failureReason,
    });
    return updated;
  });
  if (!failed) return 'lost_race';
  await refreshBundleStatus(
    ctx,
    failed.suggestionId,
    ctx.recordMaintenanceWorker ? null : ctx.userId,
  );
  const staleReason = await staleActionableItemReason(ctx, failed);
  if (staleReason && (await supersedeItem(ctx, failed.id, null, staleReason))) {
    await reconcileStaleActionableItemsBestEffort(ctx, {
      suggestionItemId: failed.id,
      suggestionId: failed.suggestionId,
      op: 'accept_failure',
    });
    return 'superseded';
  }
  await reconcileStaleActionableItemsBestEffort(ctx, {
    suggestionItemId: failed.id,
    suggestionId: failed.suggestionId,
    op: 'accept_failure',
  });
  return 'failed';
}

export async function acceptObjectMergeSuggestionItem(
  ctx: SuggestionContext,
  input: {
    itemId: string;
    survivorId: string;
    mergedIds: string[];
  },
): Promise<{ survivorId: string } | null> {
  await ctx.ensureMember();
  const rows = await ctx.db
    .select({ item: agentSuggestionItems, suggestion: agentSuggestions })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.id, input.itemId),
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
        isNull(agentSuggestionItems.resolvedAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.item.targetKind !== 'object_merge' || row.item.operation !== 'merge') {
    throw new Error('Suggestion item is not an object merge');
  }
  const payload = objectMergePayload.parse(row.item.proposedPayload);
  const expectedResolvedIds = await Promise.all(
    payload.objectIds.map((objectId) => resolveCurrentObjectId(ctx, objectId)),
  );
  if (expectedResolvedIds.some((objectId) => !objectId)) {
    throw new Error('One or more objects no longer exists');
  }
  const expectedObjectIds = [
    ...new Set(expectedResolvedIds.filter((objectId): objectId is string => Boolean(objectId))),
  ];
  if (expectedObjectIds.length < 2) {
    const superseded = await supersedeItem(
      ctx,
      row.item.id,
      null,
      'Objects in this merge suggestion were already merged.',
    );
    if (superseded) {
      await reconcileStaleActionableItemsBestEffort(ctx, {
        suggestionItemId: input.itemId,
        suggestionId: row.suggestion.id,
        op: 'accept_object_merge_stale',
      });
    }
    return null;
  }
  for (const objectId of expectedObjectIds) {
    const staleReason = await staleObjectTargetReason(ctx, objectId);
    if (!staleReason) continue;
    const superseded = await supersedeItem(ctx, row.item.id, null, staleReason);
    if (superseded) {
      await reconcileStaleActionableItemsBestEffort(ctx, {
        suggestionItemId: input.itemId,
        suggestionId: row.suggestion.id,
        op: 'accept_object_merge_stale',
      });
    }
    return null;
  }
  const inputSurvivorId = await resolveCurrentObjectId(ctx, input.survivorId);
  const inputMergedIds = await resolveCurrentObjectIds(ctx, input.mergedIds);
  if (!inputSurvivorId) throw new Error('Survivor object not found');
  const expectedIds = new Set(expectedObjectIds);
  const chosenIds = new Set([inputSurvivorId, ...inputMergedIds]);
  if (expectedIds.size !== chosenIds.size || [...expectedIds].some((id) => !chosenIds.has(id))) {
    throw new Error('Merge selection no longer matches this suggestion');
  }
  if (!expectedIds.has(inputSurvivorId)) {
    throw new Error('Survivor must be one of the suggested objects');
  }
  const mergedIds = expectedObjectIds.filter((id) => id !== inputSurvivorId);

  const [claimed] = await ctx.db
    .update(agentSuggestionItems)
    .set({
      status: 'accepted',
      resolvedAt: new Date(),
      resolvedByUserId: ctx.userId,
      updatedAt: new Date(),
      failureReason: null,
    })
    .where(
      and(
        eq(agentSuggestionItems.id, input.itemId),
        isNull(agentSuggestionItems.resolvedAt),
        inArray(agentSuggestionItems.status, ['pending', 'failed']),
      ),
    )
    .returning({ id: agentSuggestionItems.id });
  if (!claimed) return null;

  let survivorId: string;
  try {
    const result = await ctx.objects.mergeObjects({
      survivorId: inputSurvivorId,
      mergedIds,
      actor: { kind: 'user', userId: ctx.userId },
    });
    survivorId = result.survivor.id;
  } catch (err) {
    const failureReason = err instanceof Error ? err.message : 'Failed to apply merge suggestion';
    await ctx.db.transaction(async (tx) => {
      await tx
        .update(agentSuggestionItems)
        .set({
          status: 'failed',
          failureReason,
          resolvedAt: null,
          resolvedByUserId: null,
          updatedAt: new Date(),
        })
        .where(eq(agentSuggestionItems.id, input.itemId));
      await writeProjectedOutputStatusForItem(ctx, tx, row.item, 'failed', {
        projection_failure_reason: failureReason,
      });
    });
    await refreshBundleStatus(ctx, row.suggestion.id, ctx.userId);
    throw err;
  }
  await ctx.db.transaction(async (tx) => {
    await tx
      .update(agentSuggestionItems)
      .set({
        resultId: survivorId,
        updatedAt: new Date(),
        failureReason: null,
      })
      .where(eq(agentSuggestionItems.id, input.itemId));
    await writeProjectedOutputStatusForItem(ctx, tx, row.item, 'applied', {
      projection_result_id: survivorId,
    });
  });
  await refreshBundleStatus(ctx, row.suggestion.id, ctx.userId);
  await reconcileObjectMerge(ctx, {
    survivorId,
    mergedIds,
    reason: 'Objects were merged from another cleanup suggestion.',
  });
  await reconcileAcceptedItemBestEffort(ctx, { ...row.item, resultId: survivorId });
  await reconcileStaleActionableItemsBestEffort(ctx, {
    suggestionItemId: input.itemId,
    suggestionId: row.suggestion.id,
    op: 'accept_object_merge',
  });
  return { survivorId };
}

export interface BulkAcceptanceResult {
  accepted: number;
  /** Retired in favour of another version, or folded into a record that already exists. */
  merged: number;
  failed: number;
  failedItemIds: string[];
}

async function acceptItems(
  ctx: SuggestionContext,
  items: SuggestionItem[],
): Promise<BulkAcceptanceResult> {
  const result: BulkAcceptanceResult = { accepted: 0, merged: 0, failed: 0, failedItemIds: [] };
  for (const item of orderSuggestionItemsForAcceptance(items)) {
    let outcome: AcceptanceOutcome = null;
    try {
      outcome = (await retireOlderTaskVersion(ctx, item.id))
        ? 'superseded'
        : await acceptSuggestionItemWithOutcome(ctx, item.id);
    } catch {
      // The failure and its reason are already stored on the item.
      result.failedItemIds.push(item.id);
      continue;
    }
    if (outcome === null) {
      // Accepting an earlier item can settle this one before its turn.
      const [current] = await ctx.db
        .select({ status: agentSuggestionItems.status })
        .from(agentSuggestionItems)
        .where(
          and(eq(agentSuggestionItems.teamId, ctx.teamId), eq(agentSuggestionItems.id, item.id)),
        )
        .limit(1);
      if (current?.status === 'superseded') outcome = 'superseded';
      else if (current?.status === 'accepted' || current?.status === 'rejected') continue;
    }
    if (outcome === 'accepted') result.accepted += 1;
    else if (outcome === null) result.failedItemIds.push(item.id);
    else result.merged += 1;
  }
  result.failed = result.failedItemIds.length;
  return result;
}

function isBulkAcceptable(item: SuggestionItem): boolean {
  return (
    (item.status === 'pending' || item.status === 'failed') && item.targetKind !== 'object_merge'
  );
}

export async function acceptAll(
  ctx: SuggestionContext,
  suggestionId: string,
): Promise<BulkAcceptanceResult> {
  await recoverInterruptedTaskCreateAcceptances(ctx);
  const bundle = await loadBundle(ctx, suggestionId);
  return acceptItems(ctx, bundle?.items.filter(isBulkAcceptable) ?? []);
}

export async function acceptSelected(
  ctx: SuggestionContext,
  input: {
    suggestionId: string;
    itemIds: string[];
  },
): Promise<BulkAcceptanceResult> {
  const itemIds = [...new Set(input.itemIds)];
  await recoverInterruptedTaskCreateAcceptances(ctx);
  const bundle = await loadBundle(ctx, input.suggestionId);
  if (!bundle) return { accepted: 0, merged: 0, failed: itemIds.length, failedItemIds: itemIds };
  const itemsById = new Map(bundle.items.map((item) => [item.id, item]));
  const selected = itemIds.flatMap((id) => itemsById.get(id) ?? []);
  const result = await acceptItems(ctx, selected.filter(isBulkAcceptable));
  // Another version or another reviewer may have settled an item since the list loaded.
  result.merged += selected.filter((item) => item.status === 'superseded').length;
  result.failedItemIds.push(
    ...itemIds.filter((id) => {
      const item = itemsById.get(id);
      return !item || (item.targetKind === 'object_merge' && item.status !== 'accepted');
    }),
  );
  result.failed = result.failedItemIds.length;
  return result;
}
