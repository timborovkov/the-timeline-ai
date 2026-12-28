import { agentSuggestionItems, agentSuggestions, type Db } from '@timeline/db';
import { and, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';

import { activeWorkspaceCondition } from '#src/platform-admin/runtime.js';
import type { DbOrTx, SuggestionContext } from '#src/suggestions/context.js';
import { normalizedLocalRef } from '#src/suggestions/pending-identity.js';
import { writeProjectedOutputStatusForItem } from '#src/suggestions/projection.js';
import { ACTIONABLE_ITEM_STATUSES } from '#src/suggestions/status.js';
import {
  archiveSuggestedProjectCandidates,
  suggestedProjectCandidateIds,
} from '#src/suggestions/suggested-projects.js';
import type { SuggestionStatus } from '#src/suggestions/types.js';

const INTERRUPTED_TASK_CREATE_ACCEPTANCE_MIN_AGE_MS = 5 * 60 * 1000;

export const ACCEPTANCE_ATTEMPT_METADATA_KEY = 'acceptance_attempt_id';
export const ACCEPTANCE_STARTED_AT_METADATA_KEY = 'acceptance_started_at';

export async function refreshBundleStatus(
  ctx: SuggestionContext,
  suggestionId: string,
  resolvedByUserId?: string | null,
  client: DbOrTx = ctx.db,
) {
  const items = await client
    .select({ status: agentSuggestionItems.status })
    .from(agentSuggestionItems)
    .where(eq(agentSuggestionItems.suggestionId, suggestionId));
  const actionable = items.filter((i) => ACTIONABLE_ITEM_STATUSES.includes(i.status)).length;
  const accepted = items.filter((i) => i.status === 'accepted').length;
  const rejected = items.filter((i) => i.status === 'rejected').length;
  const superseded = items.filter((i) => i.status === 'superseded').length;
  const status: SuggestionStatus =
    actionable > 0
      ? accepted > 0 || rejected > 0 || superseded > 0
        ? 'partially_resolved'
        : 'pending'
      : superseded > 0 && accepted === 0 && rejected === 0
        ? 'superseded'
        : accepted > 0 && rejected === 0 && superseded === 0
          ? 'accepted'
          : rejected > 0 && accepted === 0 && superseded === 0
            ? 'rejected'
            : 'partially_resolved';
  await client
    .update(agentSuggestions)
    .set({
      status,
      updatedAt: new Date(),
      ...(actionable === 0
        ? { resolvedAt: new Date(), resolvedByUserId: resolvedByUserId ?? null }
        : { resolvedAt: null, resolvedByUserId: null }),
    })
    .where(eq(agentSuggestions.id, suggestionId));
}

export async function archiveRejectedSuggestionCreateResult(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  client: DbOrTx = ctx.db,
  postCommitEffects?: (() => void)[],
): Promise<void> {
  if (item.operation !== 'create' || (item.targetKind !== 'task' && item.targetKind !== 'object')) {
    return;
  }
  const effects = postCommitEffects ?? [];
  const runsOwnPostCommitEffects = postCommitEffects === undefined;
  await client.transaction(async (tx) => {
    const projectIds = await suggestedProjectCandidateIds(ctx, item, tx, true);
    await ctx.objects.archiveSuggestionCreatedObjectIfUnadopted(
      item.id,
      { kind: 'agent', userId: null },
      { transactionClient: tx, postCommitEffects: effects },
    );
    await archiveSuggestedProjectCandidates(ctx, item, projectIds, tx, effects);
  });
  if (runsOwnPostCommitEffects) {
    for (const effect of effects) effect();
  }
}

function interruptedTaskCreateAcceptance() {
  return and(
    eq(agentSuggestionItems.status, 'accepted'),
    or(
      eq(agentSuggestionItems.targetKind, 'task'),
      and(
        eq(agentSuggestionItems.targetKind, 'object'),
        sql`btrim(${agentSuggestionItems.proposedPayload} ->> 'type') = 'task'`,
      ),
    ),
    eq(agentSuggestionItems.operation, 'create'),
    isNull(agentSuggestionItems.resultId),
    lt(
      agentSuggestionItems.updatedAt,
      new Date(Date.now() - INTERRUPTED_TASK_CREATE_ACCEPTANCE_MIN_AGE_MS),
    ),
  );
}

export async function listTeamsWithInterruptedTaskCreateAcceptances(db: Db): Promise<string[]> {
  const rows = await db
    .selectDistinct({ teamId: agentSuggestionItems.teamId })
    .from(agentSuggestionItems)
    .where(
      and(interruptedTaskCreateAcceptance(), activeWorkspaceCondition(agentSuggestionItems.teamId)),
    );
  return rows.map((row) => row.teamId);
}

/**
 * Returns acceptances a crash left half-finished to the failed list so they can
 * be retried. The janitor sweeps them; accept and reject also run it first.
 */
export async function recoverInterruptedTaskCreateAcceptances(
  ctx: SuggestionContext,
): Promise<number> {
  return ctx.db.transaction(async (tx) => {
    const recoveredItems = await tx
      .update(agentSuggestionItems)
      .set({
        status: 'failed',
        failureReason:
          'Acceptance was interrupted before the task was finalized. Retry to finish it.',
        resolvedAt: null,
        resolvedByUserId: null,
        metadata: sql`${agentSuggestionItems.metadata} - ${ACCEPTANCE_ATTEMPT_METADATA_KEY} - ${ACCEPTANCE_STARTED_AT_METADATA_KEY}`,
        updatedAt: new Date(),
      })
      .where(and(eq(agentSuggestionItems.teamId, ctx.teamId), interruptedTaskCreateAcceptance()))
      .returning();
    if (recoveredItems.length === 0) return 0;

    for (const item of recoveredItems) {
      await writeProjectedOutputStatusForItem(ctx, tx, item, 'failed', {
        projection_failure_reason: item.failureReason,
      });
    }
    for (const suggestionId of new Set(recoveredItems.map((item) => item.suggestionId))) {
      await refreshBundleStatus(ctx, suggestionId, undefined, tx);
    }
    return recoveredItems.length;
  });
}

export async function supersedeItem(
  ctx: SuggestionContext,
  itemId: string,
  supersededByItemId: string | null,
  reason: string,
): Promise<boolean> {
  const row = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(agentSuggestionItems)
      .set({
        status: 'superseded',
        supersededByItemId,
        supersededReason: reason,
        resolvedAt: new Date(),
        resolvedByUserId: null,
        updatedAt: new Date(),
        failureReason: null,
      })
      .where(
        and(
          eq(agentSuggestionItems.id, itemId),
          inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
        ),
      )
      .returning();
    if (!updated) return null;
    await writeProjectedOutputStatusForItem(
      ctx,
      tx,
      updated,
      'superseded',
      {
        projection_superseded_reason: reason,
        superseded_by_item_id: supersededByItemId,
      },
      'superseded',
    );
    return updated;
  });
  if (!row) return false;
  await supersedeObjectDependents(ctx, row);
  await refreshBundleStatus(ctx, row.suggestionId);
  return true;
}

export async function supersedeObjectDependents(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<void> {
  const payload =
    item.proposedPayload &&
    typeof item.proposedPayload === 'object' &&
    !Array.isArray(item.proposedPayload)
      ? (item.proposedPayload as Record<string, unknown>)
      : {};
  const ref = typeof payload.localRef === 'string' ? payload.localRef : null;
  const normalizedRef = normalizedLocalRef(ref);
  if (!normalizedRef || (item.targetKind !== 'object' && item.targetKind !== 'task')) return;
  const dependents = await ctx.db
    .select({ id: agentSuggestionItems.id, targetKind: agentSuggestionItems.targetKind })
    .from(agentSuggestionItems)
    .where(
      and(
        eq(agentSuggestionItems.suggestionId, item.suggestionId),
        inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
        or(
          and(
            eq(agentSuggestionItems.targetKind, 'object_relationship'),
            or(
              sql`lower(${agentSuggestionItems.proposedPayload} ->> 'fromRef') = ${normalizedRef}`,
              sql`lower(${agentSuggestionItems.proposedPayload} ->> 'toRef') = ${normalizedRef}`,
            ),
          ),
          and(
            eq(agentSuggestionItems.targetKind, 'identity_facet'),
            sql`lower(${agentSuggestionItems.proposedPayload} ->> 'entityRef') = ${normalizedRef}`,
          ),
          // A revision's replacement decision lives in another bundle, so closing the old
          // decision from this one could never be accepted. A rejected replacement keeps
          // the closing item, which explains why it cannot apply.
          item.status === 'superseded'
            ? sql`lower(${agentSuggestionItems.proposedPayload} ->> 'supersededByRef') = ${normalizedRef}`
            : undefined,
        ),
      ),
    );
  for (const dependent of dependents) {
    await supersedeItem(
      ctx,
      dependent.id,
      null,
      dependent.targetKind === 'object_relationship'
        ? `Relationship endpoint "${ref}" was rejected or superseded.`
        : `Referenced object "${ref}" was rejected or superseded.`,
    );
  }
}
