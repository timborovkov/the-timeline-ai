import { type agentSuggestionItems, entities, objectChanges } from '@timeline/db';
import { and, eq, gt, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { StaleWorkspaceStateError } from '#src/mutation-errors.js';
import type { CreateObjectInput, ObjectPatch } from '#src/objects/index.js';
import { recordFromUnknown } from '#src/objects/row.js';
import { suggestedProjectIsUnusedCondition } from '#src/objects/suggested-projects.js';
import { maintainedRecordFields } from '#src/objects/types.js';
import { acceptedProjectSibling } from '#src/suggestions/apply/results.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { isCanonicalObjectNameConflict } from '#src/suggestions/errors.js';
import { stringArrayFromUnknown } from '#src/suggestions/evidence.js';
import { objectCreatePayload } from '#src/suggestions/kinds/object.js';
import {
  mergeAliases,
  normalizeSuggestionSourceEventPayload,
  objectTypeFromValue,
} from '#src/suggestions/lifecycle-payload.js';
import { lockAcceptanceProject } from '#src/suggestions/locks.js';
import { resolvePayloadMemberRefs } from '#src/suggestions/payload-refs.js';
import { recordApprovalProof } from '#src/suggestions/projection.js';
import {
  archiveOrphanedSuggestedProjects,
  archiveSuggestedProjectAfterFailure,
} from '#src/suggestions/suggested-projects.js';
import { getPlannedDateEvidence, getTaskFieldEvidence } from '#src/suggestions/task-evidence.js';
import type { AutomaticApproval } from '#src/suggestions/types.js';
import { TASK_CATEGORY_TAXONOMY_VERSION } from '#src/task-categories/types.js';

export async function applyObjectCreateItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
  automatic: AutomaticApproval | null,
): Promise<string> {
  const parsed = objectCreatePayload.parse(
    await resolvePayloadMemberRefs(ctx, normalizeSuggestionSourceEventPayload(payload), {
      requireUnique: true,
    }),
  );
  const canonicalName =
    parsed.canonicalName !== undefined && parsed.canonicalName.length > 0
      ? parsed.canonicalName
      : item.title;
  const type = item.targetKind === 'task' ? 'task' : (objectTypeFromValue(parsed.type) ?? 'other');
  const approvedProject =
    ctx.recordMaintenanceWorker && parsed.createProjectName
      ? await acceptedProjectSibling(ctx, item.suggestionId, parsed.createProjectName)
      : null;
  if (ctx.recordMaintenanceWorker && parsed.createProjectName && !approvedProject)
    throw new StaleWorkspaceStateError();
  const project =
    approvedProject ??
    (type === 'task' ? await resolveSuggestedTaskProject(ctx, item, parsed) : null);
  const legacyParentId =
    type === 'task' && parsed.parentObjectId && !project ? parsed.parentObjectId : null;
  const precomputedTaskCategory =
    type === 'task' &&
    parsed.taskCategory &&
    parsed.taskCategoryMode !== 'manual' &&
    parsed.taskCategoryConfidence !== undefined &&
    parsed.taskCategoryModel &&
    parsed.taskCategoryInputHash &&
    parsed.taskCategoryTaxonomyVersion
      ? {
          category: parsed.taskCategory,
          confidence: parsed.taskCategoryConfidence,
          model: parsed.taskCategoryModel,
          inputHash: parsed.taskCategoryInputHash,
          taxonomyVersion: parsed.taskCategoryTaxonomyVersion,
        }
      : null;
  const initialManualTaskCategory =
    type === 'task' && parsed.taskCategory && parsed.taskCategoryMode === 'manual'
      ? { category: parsed.taskCategory, actorUserId: ctx.userId }
      : null;
  const input: CreateObjectInput = {
    type,
    canonicalName,
    actor: { kind: 'agent', userId: null },
    approvalProof: recordApprovalProof(item),
  };
  if (parsed.aliases !== undefined) input.aliases = parsed.aliases;
  if (parsed.status !== undefined) input.status = parsed.status;
  else if (type === 'task' || type === 'follow_up') input.status = 'todo';
  else if (type === 'project') input.status = 'planning';
  if (parsed.stage !== undefined) input.stage = parsed.stage;
  if (parsed.priority !== undefined) input.priority = parsed.priority;
  if (parsed.ownerUserId !== undefined) input.ownerUserId = parsed.ownerUserId;
  if (parsed.assigneeUserId !== undefined) input.assigneeUserId = parsed.assigneeUserId;
  if (parsed.dueAt !== undefined) input.dueAt = parsed.dueAt ? new Date(parsed.dueAt) : null;
  if (parsed.plannedDate !== undefined) {
    input.plannedDate = parsed.plannedDate;
    const evidence = await getPlannedDateEvidence(ctx, item, parsed.plannedDate);
    if (evidence) input.plannedDateEvidence = evidence;
  }
  if (maintainedRecordFields(type).length)
    input.taskFieldEvidence = automatic?.nativeStatus
      ? { status: automatic.nativeStatus }
      : await getTaskFieldEvidence(ctx, item, parsed);
  if (project) input.parentObjectId = project.id;
  if (precomputedTaskCategory) input.precomputedTaskCategory = precomputedTaskCategory;
  if (initialManualTaskCategory) input.initialManualTaskCategory = initialManualTaskCategory;
  input.metadata = {
    ...(parsed.metadata ?? {}),
    agent_suggestion_item_id: item.id,
  };

  const existingIdentity = sql`${entities.metadata} ->> 'agent_suggestion_item_id' = ${item.id}`;
  const existingRows = await ctx.db
    .select()
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        eq(entities.type, type),
        isNull(entities.mergedIntoId),
        isNull(entities.archivedAt),
        existingIdentity,
      ),
    )
    .limit(1);
  const existing = existingRows[0];
  if (!existing) {
    try {
      const created = await ctx.objects.createObject(input);
      if (legacyParentId) {
        await ensureLegacySuggestedTaskRelationship(ctx, item, created.id, legacyParentId);
      }
      if (type === 'task' && !precomputedTaskCategory && !initialManualTaskCategory) {
        await applyProposedTaskCategory(ctx, created.id, parsed);
      }
      if (type === 'task') await archiveOrphanedSuggestedProjects(ctx, item);
      return created.id;
    } catch (error) {
      await archiveSuggestedProjectAfterFailure(ctx, item, project);
      throw error;
    }
  }

  const userOverrides =
    type === 'task'
      ? await taskProposalFieldsChangedByUser(ctx, item, existing.id)
      : new Set<string>();
  const patch: ObjectPatch = {};
  if (
    !userOverrides.has('canonicalName') &&
    parsed.canonicalName !== undefined &&
    parsed.canonicalName !== existing.canonicalName
  ) {
    patch.canonicalName = canonicalName;
  }
  if (!userOverrides.has('status') && parsed.status !== undefined) patch.status = parsed.status;
  if (!userOverrides.has('stage') && parsed.stage !== undefined) patch.stage = parsed.stage;
  if (!userOverrides.has('priority') && parsed.priority !== undefined) {
    patch.priority = parsed.priority;
  }
  if (!userOverrides.has('ownerUserId') && parsed.ownerUserId !== undefined) {
    patch.ownerUserId = parsed.ownerUserId;
  }
  if (!userOverrides.has('assigneeUserId') && parsed.assigneeUserId !== undefined) {
    patch.assigneeUserId = parsed.assigneeUserId;
  }
  if (!userOverrides.has('dueAt') && parsed.dueAt !== undefined) {
    patch.dueAt = parsed.dueAt ? new Date(parsed.dueAt) : null;
  }
  if (!userOverrides.has('plannedDate') && parsed.plannedDate !== undefined) {
    patch.plannedDate = parsed.plannedDate;
  }
  if (!userOverrides.has('aliases') && parsed.aliases !== undefined) {
    patch.aliases = mergeAliases(stringArrayFromUnknown(existing.aliases), parsed.aliases);
  }
  if (!userOverrides.has('metadata')) {
    patch.metadata = {
      ...recordFromUnknown(existing.metadata),
      ...(parsed.metadata ?? {}),
      agent_suggestion_item_id: item.id,
    };
  }
  try {
    if (type === 'task') await lockAcceptanceProject(ctx, project?.id);
    const plannedDateEvidence = await getPlannedDateEvidence(ctx, item, patch.plannedDate);
    await ctx.objects.updateObject(
      existing.id,
      patch,
      { kind: 'agent', userId: null },
      {
        approvalProof: recordApprovalProof(item),
        ...(plannedDateEvidence ? { plannedDateEvidence } : {}),
        taskFieldEvidence: await getTaskFieldEvidence(ctx, item, {
          canonicalName: patch.canonicalName,
          assigneeUserId: patch.assigneeUserId,
          status: patch.status,
          dueAt: patch.dueAt?.toISOString() ?? (patch.dueAt as null | undefined),
        }),
      },
    );

    if (type === 'task') {
      await ctx.objects.setTaskProject(
        existing.id,
        project?.id ?? null,
        { kind: 'agent', userId: null },
        { preserveUserChangesAfter: taskProposalFieldRevisionBoundary(item, 'primaryProjectId') },
      );
      if (legacyParentId) {
        await ensureLegacySuggestedTaskRelationship(ctx, item, existing.id, legacyParentId);
      }
      await archiveOrphanedSuggestedProjects(ctx, item);
      if (!userOverrides.has('taskCategory')) {
        await applyProposedTaskCategory(ctx, existing.id, parsed);
      }
    }
    return existing.id;
  } catch (error) {
    await archiveSuggestedProjectAfterFailure(ctx, item, project);
    throw error;
  }
}

async function taskProposalFieldsChangedByUser(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  taskId: string,
): Promise<Set<string>> {
  const rows = await ctx.db
    .select({ field: objectChanges.field, changedAt: objectChanges.changedAt })
    .from(objectChanges)
    .where(
      and(
        eq(objectChanges.teamId, ctx.teamId),
        eq(objectChanges.entityId, taskId),
        eq(objectChanges.actorKind, 'user'),
        eq(objectChanges.status, 'applied'),
        inArray(objectChanges.field, [
          'canonicalName',
          'status',
          'stage',
          'priority',
          'ownerUserId',
          'assigneeUserId',
          'dueAt',
          'plannedDate',
          'aliases',
          'metadata',
          'primaryProjectId',
          'taskCategory',
        ]),
        gt(objectChanges.changedAt, item.createdAt),
      ),
    );
  return new Set(
    rows.flatMap((row) => {
      const boundary = taskProposalFieldRevisionBoundary(item, row.field);
      return row.changedAt > boundary ? [row.field] : [];
    }),
  );
}

export function taskProposalFieldRevisionBoundary(
  item: typeof agentSuggestionItems.$inferSelect,
  field: string,
): Date {
  const metadata = recordFromUnknown(item.metadata);
  const key =
    field === 'primaryProjectId'
      ? 'proposal_project_edited_at'
      : field === 'taskCategory'
        ? 'proposal_category_edited_at'
        : null;
  if (!key) return item.createdAt;
  const value = metadata[key];
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
    ? new Date(value)
    : item.createdAt;
}

async function resolveSuggestedTaskProject(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: z.infer<typeof objectCreatePayload>,
): Promise<{ id: string; name: string; createdForSuggestion: boolean } | null> {
  if (payload.parentObjectId) {
    const [parent] = await ctx.db
      .select({ id: entities.id, name: entities.canonicalName, type: entities.type })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, ctx.teamId),
          eq(entities.id, payload.parentObjectId),
          isNull(entities.archivedAt),
          isNull(entities.mergedIntoId),
        ),
      )
      .limit(1);
    if (!parent) throw new Error('Proposed task relation is no longer available');
    return parent.type === 'project' ? { ...parent, createdForSuggestion: false } : null;
  }
  if (!payload.createProjectName) return null;

  const [createdForSuggestion] = await ctx.db
    .select({
      id: entities.id,
      name: entities.canonicalName,
      archivedAt: entities.archivedAt,
    })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        eq(entities.type, 'project'),
        isNull(entities.mergedIntoId),
        sql`${entities.metadata} ->> 'agent_suggestion_project_for_item_id' = ${item.id}`,
      ),
    )
    .limit(1);
  if (createdForSuggestion?.name.toLowerCase() === payload.createProjectName.toLowerCase()) {
    const projectName = createdForSuggestion.archivedAt
      ? (
          await ctx.objects.unarchiveObject(createdForSuggestion.id, {
            kind: 'agent',
            userId: null,
          })
        ).canonicalName
      : createdForSuggestion.name;
    return {
      id: createdForSuggestion.id,
      name: projectName,
      createdForSuggestion: true,
    };
  }

  const normalizedProjectName = payload.createProjectName.toLowerCase();
  const findMatchingProjects = () =>
    ctx.db
      .select({ id: entities.id, name: entities.canonicalName })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, ctx.teamId),
          eq(entities.type, 'project'),
          isNull(entities.archivedAt),
          isNull(entities.mergedIntoId),
          or(
            sql`lower(${entities.canonicalName}) = ${normalizedProjectName}`,
            sql`EXISTS (
                SELECT 1
                FROM jsonb_array_elements_text(${entities.aliases}) AS alias(value)
                WHERE lower(alias.value) = ${normalizedProjectName}
              )`,
          ),
        ),
      )
      .limit(2);
  const matchingProjects = await findMatchingProjects();
  if (matchingProjects.length > 1) throw new Error('Proposed project name is ambiguous');
  if (matchingProjects[0]) return { ...matchingProjects[0], createdForSuggestion: false };

  const archivedSuggestedProjects = await ctx.db
    .select({ id: entities.id, name: entities.canonicalName, metadata: entities.metadata })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        eq(entities.type, 'project'),
        isNotNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
        sql`lower(${entities.canonicalName}) = ${normalizedProjectName}`,
        sql`COALESCE(${entities.metadata} ->> 'agent_suggestion_project_for_item_id', '') <> ''`,
        suggestedProjectIsUnusedCondition(ctx.teamId, entities.id),
      ),
    )
    .limit(2);
  if (archivedSuggestedProjects.length > 1) {
    throw new Error('Proposed project name is ambiguous');
  }
  if (archivedSuggestedProjects[0]) {
    const archivedProject = archivedSuggestedProjects[0];
    const project = await ctx.objects.unarchiveObject(archivedProject.id, {
      kind: 'agent',
      userId: null,
    });
    try {
      const updated = await ctx.objects.updateObject(
        project.id,
        {
          metadata: {
            ...recordFromUnknown(archivedProject.metadata),
            agent_suggestion_project_for_item_id: item.id,
          },
        },
        { kind: 'agent', userId: null },
      );
      return {
        id: updated.object.id,
        name: updated.object.canonicalName,
        createdForSuggestion: true,
      };
    } catch (error) {
      await ctx.objects.archiveObject(project.id, { kind: 'agent', userId: null });
      throw error;
    }
  }

  try {
    const project = await ctx.objects.createObject({
      type: 'project',
      canonicalName: payload.createProjectName,
      status: 'planning',
      metadata: { agent_suggestion_project_for_item_id: item.id },
      actor: { kind: 'agent', userId: null },
    });
    return { id: project.id, name: project.canonicalName, createdForSuggestion: true };
  } catch (error) {
    if (!isCanonicalObjectNameConflict(error)) throw error;
    const concurrentProjects = await findMatchingProjects();
    if (concurrentProjects.length > 1) throw new Error('Proposed project name is ambiguous');
    if (concurrentProjects[0]) {
      return { ...concurrentProjects[0], createdForSuggestion: false };
    }
    throw error;
  }
}

async function ensureLegacySuggestedTaskRelationship(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  taskId: string,
  parentId: string,
): Promise<void> {
  await ctx.objects.addRelationship({
    fromEntityId: taskId,
    toEntityId: parentId,
    kind: 'child',
    actorUserId: null,
    actor: { kind: 'agent', userId: null },
    metadata: {
      agent_suggestion_item_id: item.id,
      legacy_task_parent: true,
    },
  });
}

async function applyProposedTaskCategory(
  ctx: SuggestionContext,
  taskId: string,
  payload: z.infer<typeof objectCreatePayload>,
): Promise<void> {
  if (!payload.taskCategory) return;
  if (payload.taskCategoryMode === 'manual') {
    await ctx.objects.setTaskCategory(taskId, payload.taskCategory, {
      kind: 'user',
      userId: ctx.userId,
    });
    return;
  }
  if (
    payload.taskCategoryTaxonomyVersion !== TASK_CATEGORY_TAXONOMY_VERSION ||
    !payload.taskCategoryInputHash ||
    !payload.taskCategoryModel ||
    payload.taskCategoryConfidence === undefined
  ) {
    return;
  }
  const input = await ctx.objects.getTaskCategoryClassificationInput(taskId);
  if (
    input?.requestedInputHash !== payload.taskCategoryInputHash ||
    input.inputHash !== payload.taskCategoryInputHash
  ) {
    return;
  }
  await ctx.objects.applyTaskCategoryClassification({
    taskId,
    inputHash: payload.taskCategoryInputHash,
    category: payload.taskCategory,
    confidence: payload.taskCategoryConfidence,
    model: payload.taskCategoryModel,
    latencyMs: 0,
  });
}
