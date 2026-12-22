import { agentSuggestionItems, entities } from '@timeline/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';

import type { ObjectPatch } from '#src/objects/index.js';
import {
  applyObjectCreateItem,
  taskProposalFieldRevisionBoundary,
} from '#src/suggestions/apply/object-create.js';
import { withResolvedPayload } from '#src/suggestions/apply/payload.js';
import { resolveLocalRef } from '#src/suggestions/apply/results.js';
import { reconcileObjectMerge } from '#src/suggestions/canonical-changes.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { objectMergePayload, objectUpdatePayload } from '#src/suggestions/kinds/object.js';
import { normalizeLifecyclePayload } from '#src/suggestions/lifecycle-payload.js';
import { lockAcceptanceProject } from '#src/suggestions/locks.js';
import { objectTypeForTarget } from '#src/suggestions/payload-refs.js';
import { recordApprovalProof } from '#src/suggestions/projection.js';
import { getPlannedDateEvidence, getTaskFieldEvidence } from '#src/suggestions/task-evidence.js';
import type { AutomaticApproval } from '#src/suggestions/types.js';

/**
 * A decision proposal can only become superseded together with the decision
 * that replaced it. Accepting the replacement through its localRef follows the
 * same sibling rule as relationship endpoints; a rejected replacement fails
 * this item and leaves the old decision unchanged.
 */
async function resolveDecisionReplacement(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  targetId: string,
  parsed: z.infer<typeof objectUpdatePayload>,
): Promise<string | null> {
  if (parsed.status !== 'superseded') return null;
  if ((await objectTypeForTarget(ctx, targetId)) !== 'decision') return null;
  let replacementId: string;
  if (parsed.supersededById) replacementId = parsed.supersededById;
  else if (parsed.supersededByRef) {
    try {
      replacementId = await resolveLocalRef(ctx, item, parsed.supersededByRef);
    } catch (error) {
      throw new Error(
        `Replacement decision was not accepted: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  } else throw new Error('A superseded decision needs its replacement decision');
  if (replacementId === targetId) throw new Error('A decision cannot supersede itself');
  const [replacement] = await ctx.db
    .select({ id: entities.id, status: entities.status })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        eq(entities.id, replacementId),
        eq(entities.type, 'decision'),
        isNull(entities.mergedIntoId),
        isNull(entities.archivedAt),
      ),
    )
    .limit(1);
  if (!replacement || ['superseded', 'rejected'].includes(replacement.status.toLowerCase()))
    throw new Error('Replacement decision is not an active decision');
  return replacement.id;
}

export async function applyObjectMergeItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  if (!ctx.recordMaintenanceWorker)
    throw new Error('Merge suggestions must be reviewed from the merge preview');
  const merge = objectMergePayload.parse(item.proposedPayload);
  const result = await ctx.objects.mergeObjects({
    survivorId: merge.survivorId,
    mergedIds: merge.objectIds.filter((id) => id !== merge.survivorId),
    actor: { kind: 'agent', userId: null },
  });
  await reconcileObjectMerge(ctx, {
    survivorId: result.survivor.id,
    mergedIds: result.mergedIds,
    reason: 'Exact provider-identity records were merged under workspace policy.',
  });
  return result.survivor.id;
}

export async function applyObjectItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  automatic: AutomaticApproval | null,
): Promise<string | null> {
  if (item.operation === 'create') {
    return applyObjectCreateItem(ctx, item, normalizeLifecyclePayload(item), automatic);
  }
  return withResolvedPayload(applyObjectChangeItem)(ctx, item, automatic);
}

async function applyObjectChangeItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
  automatic: AutomaticApproval | null,
): Promise<string | null> {
  const targetId = item.targetId;
  if (!targetId) throw new Error('Target id is required');
  if (item.operation === 'update') {
    const parsed = objectUpdatePayload.parse(payload);
    const patch: ObjectPatch = {};
    if (parsed.canonicalName !== undefined) patch.canonicalName = parsed.canonicalName;
    if (parsed.status !== undefined) patch.status = parsed.status;
    if (parsed.stage !== undefined) patch.stage = parsed.stage;
    if (parsed.priority !== undefined) patch.priority = parsed.priority;
    if (parsed.ownerUserId !== undefined) patch.ownerUserId = parsed.ownerUserId;
    if (parsed.assigneeUserId !== undefined) patch.assigneeUserId = parsed.assigneeUserId;
    if (parsed.dueAt !== undefined) patch.dueAt = parsed.dueAt ? new Date(parsed.dueAt) : null;
    if (parsed.plannedDate !== undefined) patch.plannedDate = parsed.plannedDate;
    if (parsed.aliases !== undefined) patch.aliases = parsed.aliases;
    if (parsed.metadata !== undefined) patch.metadata = parsed.metadata;
    const replacementDecisionId = await resolveDecisionReplacement(ctx, item, targetId, parsed);
    await lockAcceptanceProject(ctx, parsed.parentObjectId);
    const mutationOptions =
      ctx.acceptance.kind === 'transaction'
        ? { postCommitEffects: ctx.acceptance.postCommitEffects }
        : {};
    const applied = await ctx.objects.updateObject(
      targetId,
      patch,
      { kind: 'agent', userId: null },
      {
        requireActive: true,
        approvalProof: recordApprovalProof(item),
        ...mutationOptions,
        taskFieldEvidence: automatic?.nativeStatus
          ? { status: automatic.nativeStatus }
          : await getTaskFieldEvidence(ctx, item, parsed),
        ...(!automatic?.nativeStatus &&
        ctx.recordMaintenanceWorker &&
        (await objectTypeForTarget(ctx, targetId)) === 'task'
          ? { taskFieldApprovalItemId: item.id }
          : {}),
        ...(parsed.plannedDate !== undefined
          ? { plannedDateEvidence: await getPlannedDateEvidence(ctx, item, parsed.plannedDate) }
          : {}),
      },
    );
    if (ctx.recordMaintenanceWorker) {
      const proposed = Object.keys(patch) as (keyof typeof patch)[];
      const appliedFields = applied.changedFields;
      const skippedFields = proposed.filter((field) => {
        if (appliedFields.includes(field)) return false;
        const requested = patch[field];
        const current = applied.object[field as keyof typeof applied.object];
        return requested instanceof Date && current instanceof Date
          ? requested.getTime() !== current.getTime()
          : requested !== current;
      });
      await ctx.db
        .update(agentSuggestionItems)
        .set({
          metadata: sql`${agentSuggestionItems.metadata} || ${JSON.stringify({
            applied_task_fields: appliedFields,
            skipped_task_fields: skippedFields,
          })}::jsonb`,
        })
        .where(
          and(eq(agentSuggestionItems.teamId, ctx.teamId), eq(agentSuggestionItems.id, item.id)),
        );
    }
    if (parsed.parentObjectId !== undefined)
      await ctx.objects.setTaskProject(
        targetId,
        parsed.parentObjectId,
        { kind: 'agent', userId: null },
        {
          ...mutationOptions,
          preserveUserChangesAfter: taskProposalFieldRevisionBoundary(item, 'primaryProjectId'),
        },
      );
    if (replacementDecisionId && applied.object.status === 'superseded')
      await ctx.objects.addRelationship({
        fromEntityId: replacementDecisionId,
        toEntityId: targetId,
        kind: 'related',
        actorUserId: null,
        actor: { kind: 'agent', userId: null },
        metadata: { agent_suggestion_item_id: item.id, supersedes: true },
      });
    return targetId;
  }
  await ctx.objects.archiveObject(targetId, { kind: 'agent', userId: null });
  return targetId;
}
