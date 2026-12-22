import { randomUUID } from 'node:crypto';

import { agentSuggestionItems, agentSuggestions, objectChanges, teams } from '@timeline/db';
import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { NIL_UUID, UUID_RE } from '#src/identifiers.js';
import type { ObjectPatch } from '#src/objects/index.js';
import { acceptSuggestionItemWithOutcome } from '#src/suggestions/acceptance.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { ExpectedSuggestionApplyFailure } from '#src/suggestions/errors.js';
import { uuid } from '#src/suggestions/kinds/fields.js';
import { suggestionVisibilityPredicate } from '#src/suggestions/predicates.js';

export async function undoAutomaticTaskUpdate(
  ctx: SuggestionContext,
  itemId: string,
): Promise<boolean> {
  await ctx.ensureMember();
  if (!UUID_RE.test(itemId) || ctx.userId === NIL_UUID) return false;
  const entries = await ctx.db
    .select({
      changeId: objectChanges.id,
      entityId: objectChanges.entityId,
      field: objectChanges.field,
      previousValue: objectChanges.previousValue,
    })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .innerJoin(
      objectChanges,
      and(
        eq(objectChanges.approvalItemId, agentSuggestionItems.id),
        eq(objectChanges.teamId, ctx.teamId),
        eq(objectChanges.entityId, agentSuggestionItems.resultId),
      ),
    )
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.id, itemId),
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
        eq(agentSuggestionItems.status, 'accepted'),
        eq(objectChanges.status, 'applied'),
        sql`${agentSuggestionItems.metadata} ->> 'approval_decision' = 'automatic'`,
      ),
    )
    .limit(6);
  const entry = entries[0];
  if (!entry || entries.length > 5 || entries.some((row) => row.entityId !== entry.entityId))
    return false;
  const patch: ObjectPatch = {};
  const undoTaskFieldChanges: NonNullable<
    Parameters<typeof ctx.objects.updateObject>[3]
  >['undoTaskFieldChanges'] = {};
  for (const row of entries) {
    switch (row.field) {
      case 'canonicalName':
        patch.canonicalName = z.string().min(1).parse(row.previousValue);
        undoTaskFieldChanges.canonicalName = row.changeId;
        break;
      case 'plannedDate':
        patch.plannedDate = z.iso.date().nullable().parse(row.previousValue);
        undoTaskFieldChanges.plannedDate = row.changeId;
        break;
      case 'assigneeUserId':
        patch.assigneeUserId = uuid.nullable().parse(row.previousValue);
        undoTaskFieldChanges.assigneeUserId = row.changeId;
        break;
      case 'dueAt': {
        const previous = z.iso.datetime().nullable().parse(row.previousValue);
        patch.dueAt = previous === null ? null : new Date(previous);
        undoTaskFieldChanges.dueAt = row.changeId;
        break;
      }
      case 'status':
        patch.status = z.string().parse(row.previousValue);
        undoTaskFieldChanges.status = row.changeId;
        break;
      default:
        return false;
    }
  }
  const postCommitEffects: (() => void | Promise<void>)[] = [];
  await ctx.db.transaction(async (tx) => {
    await ctx.objects.updateObject(
      entry.entityId,
      patch,
      { kind: 'user', userId: ctx.userId },
      { requireActive: true, undoTaskFieldChanges, transactionClient: tx, postCommitEffects },
    );
    await tx
      .update(agentSuggestionItems)
      .set({
        metadata: sql`${agentSuggestionItems.metadata} || '{"task_update_undo_available":false,"task_update_undone":true}'::jsonb`,
      })
      .where(and(eq(agentSuggestionItems.teamId, ctx.teamId), eq(agentSuggestionItems.id, itemId)));
  });
  for (const effect of postCommitEffects) await effect();
  return true;
}

export async function getRecordMaintenancePolicy(ctx: SuggestionContext) {
  await ctx.ensureMember();
  const [workspace] = await ctx.db
    .select({ policy: teams.recordMaintenance })
    .from(teams)
    .where(eq(teams.id, ctx.teamId))
    .limit(1);
  if (!workspace) throw new Error('Workspace not found');
  return workspace.policy;
}

export async function setRecordMaintenancePolicy(
  ctx: SuggestionContext,
  input: {
    reviewManualValues: boolean;
    approveRemovals: boolean;
    approveMerges: boolean;
  },
) {
  if ((await ctx.ensureMember('admin')) === 'member') throw new Error('Admin access is required');
  const policy = {
    ...z
      .object({
        reviewManualValues: z.boolean(),
        approveRemovals: z.boolean(),
        approveMerges: z.boolean(),
      })
      .parse(input),
    revision: randomUUID(),
  };
  await ctx.db.update(teams).set({ recordMaintenance: policy }).where(eq(teams.id, ctx.teamId));
  return policy;
}

export async function applyPendingRecordMaintenance(
  ctx: SuggestionContext,
  itemIds?: readonly string[],
  trackerExternalId?: string,
): Promise<number> {
  if (!ctx.recordMaintenanceWorker || ctx.acceptance.kind !== 'root')
    throw new Error('Record maintenance requires the scoped worker capability');
  await ctx.ensureMember();
  if (itemIds?.length === 0) return 0;
  let count = 0;
  const dependentTaskIds: string[] = [];
  const relationshipIds: string[] = [];
  async function apply(id: string) {
    try {
      if ((await acceptSuggestionItemWithOutcome(ctx, id)) === 'accepted') count++;
    } catch (error) {
      if (!(error instanceof ExpectedSuggestionApplyFailure)) throw error;
    }
  }
  let cursor: string | undefined;
  for (;;) {
    const pending = await ctx.db
      .select({
        id: agentSuggestionItems.id,
        targetKind: agentSuggestionItems.targetKind,
        dependsOnProject: sql<boolean>`${agentSuggestionItems.operation} = 'create' AND ${agentSuggestionItems.proposedPayload} ? 'createProjectName'`,
        dependsOnReplacement: sql<boolean>`${agentSuggestionItems.operation} = 'update' AND ${agentSuggestionItems.proposedPayload} ? 'supersededByRef'`,
      })
      .from(agentSuggestionItems)
      .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
      .where(
        and(
          eq(agentSuggestionItems.teamId, ctx.teamId),
          eq(agentSuggestions.teamId, ctx.teamId),
          eq(agentSuggestions.visibility, 'team'),
          ne(agentSuggestions.confidence, 'low'),
          // Proposals with claims the verifier could not substantiate wait for a person.
          sql`NOT (${agentSuggestions.metadata} ? 'unverified_grounding')`,
          ...(cursor ? [gt(agentSuggestionItems.id, cursor)] : []),
          ...(itemIds ? [inArray(agentSuggestionItems.id, itemIds)] : []),
          eq(agentSuggestions.source, 'background'),
          eq(agentSuggestionItems.status, 'pending'),
          isNull(agentSuggestionItems.resolvedAt),
          inArray(agentSuggestionItems.targetKind, [
            'task',
            'object',
            'object_merge',
            'object_relationship',
          ]),
          inArray(agentSuggestionItems.operation, [
            'create',
            'update',
            'archive_or_cancel',
            'merge',
          ]),
          or(
            sql`${agentSuggestions.metadata} ->> 'suggestion_model_version' LIKE '%-communication-completeness-v%'`,
            sql`${agentSuggestions.metadata} ->> 'cleanup_kind' = 'merge'`,
            sql`${agentSuggestions.metadata} ->> 'kind' IN ('github_task_proposal', 'github_completed_task')`,
          ),
          trackerExternalId
            ? sql`${agentSuggestions.metadata} ->> 'github_external_id' = ${trackerExternalId}`
            : undefined,
        ),
      )
      .orderBy(asc(agentSuggestionItems.id))
      .limit(30);
    if (pending.length === 0) break;
    cursor = pending.at(-1)?.id;
    for (const item of pending) {
      if (item.targetKind === 'object_relationship' || item.dependsOnReplacement)
        relationshipIds.push(item.id);
      else if (item.dependsOnProject) dependentTaskIds.push(item.id);
      else await apply(item.id);
    }
  }
  for (const id of dependentTaskIds) await apply(id);
  for (const id of relationshipIds) await apply(id);
  return count;
}
