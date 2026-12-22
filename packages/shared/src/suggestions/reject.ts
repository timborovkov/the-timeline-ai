import { agentSuggestionItems, agentSuggestions } from '@timeline/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import type { SuggestionContext } from '#src/suggestions/context.js';
import { suggestionVisibilityPredicate } from '#src/suggestions/predicates.js';
import { writeProjectedOutputStatusForItem } from '#src/suggestions/projection.js';
import {
  type SuggestionRejectionReason,
  suggestionRejectionReason,
} from '#src/suggestions/rejection.js';
import {
  archiveRejectedSuggestionCreateResult,
  recoverInterruptedTaskCreateAcceptances,
  refreshBundleStatus,
  supersedeObjectDependents,
} from '#src/suggestions/resolution.js';
import { reconcileStaleActionableItemsBestEffort } from '#src/suggestions/stale.js';

export async function rejectSuggestionItem(
  ctx: SuggestionContext,
  itemId: string,
  reason?: SuggestionRejectionReason,
): Promise<boolean> {
  await ctx.ensureMember();
  const rejectionReason = suggestionRejectionReason.optional().parse(reason);
  await recoverInterruptedTaskCreateAcceptances(ctx);
  const rows = await ctx.db
    .select({ item: agentSuggestionItems, suggestion: agentSuggestions })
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
  if (!row) return false;
  const postCommitEffects: (() => void)[] = [];
  const rejected = await ctx.db.transaction(async (tx) => {
    const [updated] = await tx
      .update(agentSuggestionItems)
      .set({
        status: 'rejected',
        ...(rejectionReason
          ? {
              metadata: sql`coalesce(${agentSuggestionItems.metadata}, '{}'::jsonb) || ${JSON.stringify(
                {
                  rejection_reason: rejectionReason,
                },
              )}::jsonb`,
            }
          : {}),
        resolvedAt: new Date(),
        resolvedByUserId: ctx.userId,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agentSuggestionItems.id, itemId),
          isNull(agentSuggestionItems.resolvedAt),
          inArray(agentSuggestionItems.status, ['pending', 'failed']),
        ),
      )
      .returning({ id: agentSuggestionItems.id });
    if (!updated) return null;
    await archiveRejectedSuggestionCreateResult(ctx, row.item, tx, postCommitEffects);
    await writeProjectedOutputStatusForItem(ctx, tx, row.item, 'rejected');
    return updated;
  });
  if (!rejected) return false;
  for (const effect of postCommitEffects) effect();
  await supersedeObjectDependents(ctx, row.item);
  await refreshBundleStatus(ctx, row.suggestion.id, ctx.userId);
  await reconcileStaleActionableItemsBestEffort(ctx, {
    suggestionItemId: itemId,
    suggestionId: row.suggestion.id,
    op: 'reject',
  });
  return true;
}
