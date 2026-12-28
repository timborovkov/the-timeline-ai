import { agentSuggestionItems, entities, entityRelationships } from '@timeline/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import type { z } from 'zod';

import type { ObjectPatch } from '#src/objects/index.js';
import { recordFromUnknown } from '#src/objects/row.js';
import { CLOSED_OBJECT_STATUSES } from '#src/objects/types.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { SuggestionNeedsReviewError } from '#src/suggestions/errors.js';
import { stringArrayFromUnknown } from '#src/suggestions/evidence.js';
import { identityMatchReason } from '#src/suggestions/identity-resolution.js';
import type { objectCreatePayload } from '#src/suggestions/kinds/object.js';
import { mergeAliases } from '#src/suggestions/lifecycle-payload.js';
import { lockAcceptanceProject } from '#src/suggestions/locks.js';
import { recordApprovalProof } from '#src/suggestions/projection.js';
import {
  archiveOrphanedSuggestedProjects,
  archiveSuggestedProjectAfterFailure,
  resolveSuggestedTaskProject,
} from '#src/suggestions/suggested-projects.js';
import { getPlannedDateEvidence, getTaskFieldEvidence } from '#src/suggestions/task-evidence.js';

type Item = typeof agentSuggestionItems.$inferSelect;
type Task = typeof entities.$inferSelect;
type Payload = z.infer<typeof objectCreatePayload>;

/** Statuses every new task starts from; proposing one says nothing about an existing task. */
const STARTING_STATUSES = new Set(['todo', 'open', 'proposed', 'suggested', 'backlog']);

/** The team's task with this exact name. The database allows one, archived tasks included. */
export async function taskHoldingName(
  ctx: SuggestionContext,
  item: Item,
  name: string,
): Promise<Task | null> {
  const [task] = await ctx.db
    .select()
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        eq(entities.type, 'task'),
        isNull(entities.mergedIntoId),
        sql`lower(${entities.canonicalName}) = lower(${name})`,
        // A retry of this proposal finds its own task, which the create path finishes.
        sql`${entities.metadata} ->> 'agent_suggestion_item_id' IS DISTINCT FROM ${item.id}`,
      ),
    )
    .limit(1);
  return task ?? null;
}

async function currentProject(
  ctx: SuggestionContext,
  taskId: string,
): Promise<{ id: string; name: string } | null> {
  const project = alias(entities, 'existing_task_project');
  const [row] = await ctx.db
    .select({ id: project.id, name: project.canonicalName })
    .from(entityRelationships)
    .innerJoin(
      project,
      and(eq(project.id, entityRelationships.toEntityId), eq(project.teamId, ctx.teamId)),
    )
    .where(
      and(
        eq(entityRelationships.teamId, ctx.teamId),
        eq(entityRelationships.fromEntityId, taskId),
        eq(entityRelationships.kind, 'child'),
        eq(project.type, 'project'),
        isNull(project.archivedAt),
        isNull(project.mergedIntoId),
      ),
    )
    .limit(1);
  return row ?? null;
}

function sameValue(left: unknown, right: unknown): boolean {
  return left instanceof Date && right instanceof Date
    ? left.getTime() === right.getTime()
    : left === right;
}

/**
 * Accepting a task that already exists must not create a second one or quietly change
 * what the team recorded. It fills empty fields. A different value needs the reviewer.
 */
export async function mergeIntoExistingTask(
  ctx: SuggestionContext,
  item: Item,
  parsed: Payload,
  existing: Task,
): Promise<string> {
  if (existing.archivedAt)
    throw new SuggestionNeedsReviewError(
      'An archived task already has this name. Restore that task, or change the name of this proposal.',
      { kind: 'review' },
    );
  if (CLOSED_OBJECT_STATUSES.includes(existing.status.toLowerCase()))
    throw new SuggestionNeedsReviewError(
      'A closed task already has this name. Reopen that task, or change the name of this proposal.',
      { kind: 'review' },
    );
  if (
    !identityMatchReason(
      {
        id: item.id,
        type: 'task',
        canonicalName: existing.canonicalName,
        metadata: parsed.metadata,
      },
      existing,
    )
  )
    throw new SuggestionNeedsReviewError(
      'Another task already has this name, and one of them comes from a connected tool. Change the name of this proposal to keep both.',
      { kind: 'review' },
    );

  const confirmed = recordFromUnknown(item.metadata).update_existing_record_id === existing.id;
  const proposed: ObjectPatch = {
    assigneeUserId: parsed.assigneeUserId,
    ownerUserId: parsed.ownerUserId,
    priority: parsed.priority,
    stage: parsed.stage,
    dueAt: parsed.dueAt ? new Date(parsed.dueAt) : undefined,
    plannedDate: parsed.plannedDate,
    status:
      parsed.status && !STARTING_STATUSES.has(parsed.status.toLowerCase())
        ? parsed.status
        : undefined,
  } as ObjectPatch;
  const labels: Record<string, string> = {
    assigneeUserId: 'assignee',
    ownerUserId: 'owner',
    priority: 'priority',
    stage: 'stage',
    dueAt: 'due date',
    plannedDate: 'planned date',
    status: 'status',
  };
  const patch: Record<string, unknown> = {};
  const differences: string[] = [];
  for (const [field, value] of Object.entries(proposed)) {
    const current = existing[field as keyof Task];
    if (value === undefined || value === null || sameValue(current, value)) continue;
    if (current !== null && !confirmed) differences.push(labels[field] ?? field);
    patch[field] = value;
  }
  const project = await currentProject(ctx, existing.id);
  const proposesProject = Boolean(parsed.parentObjectId ?? parsed.createProjectName);
  const sameProject =
    project !== null &&
    (parsed.parentObjectId === project.id ||
      parsed.createProjectName?.toLowerCase() === project.name.toLowerCase());
  const changesProject = proposesProject && !sameProject;
  if (changesProject && project && !confirmed) differences.push('project');
  if (differences.length > 0)
    throw new SuggestionNeedsReviewError(
      `A task with this name already exists with a different ${differences.join(' and ')}.`,
      { kind: 'existing_record', recordId: existing.id },
    );

  if (parsed.aliases?.length)
    patch.aliases = mergeAliases(stringArrayFromUnknown(existing.aliases), parsed.aliases);
  const description = parsed.metadata?.description;
  const existingMetadata = recordFromUnknown(existing.metadata);
  if (typeof description === 'string' && description && !existingMetadata.description)
    patch.metadata = { ...existingMetadata, description };

  const newProject = changesProject ? await resolveSuggestedTaskProject(ctx, item, parsed) : null;
  try {
    if (Object.keys(patch).length > 0) {
      const plannedDate = patch.plannedDate as string | undefined;
      const plannedDateEvidence = await getPlannedDateEvidence(ctx, item, plannedDate);
      await ctx.objects.updateObject(
        existing.id,
        patch,
        { kind: 'agent', userId: null },
        {
          requireActive: true,
          // Another change since the comparison above must be compared again, not overwritten.
          expectedUpdatedAt: existing.updatedAt.toISOString(),
          approvalProof: recordApprovalProof(item),
          ...(plannedDateEvidence ? { plannedDateEvidence } : {}),
          taskFieldEvidence: await getTaskFieldEvidence(ctx, item, {
            assigneeUserId: patch.assigneeUserId as string | undefined,
            status: patch.status as string | undefined,
            dueAt: patch.dueAt instanceof Date ? patch.dueAt.toISOString() : undefined,
          }),
        },
      );
    }
    if (newProject) {
      await lockAcceptanceProject(ctx, newProject.id);
      await ctx.objects.setTaskProject(existing.id, newProject.id, { kind: 'agent', userId: null });
    }
    await archiveOrphanedSuggestedProjects(ctx, item);
  } catch (error) {
    await archiveSuggestedProjectAfterFailure(ctx, item, newProject);
    throw error;
  }
  await ctx.db
    .update(agentSuggestionItems)
    .set({
      metadata: sql`${agentSuggestionItems.metadata} || '{"merged_into_existing": true}'::jsonb`,
    })
    .where(and(eq(agentSuggestionItems.teamId, ctx.teamId), eq(agentSuggestionItems.id, item.id)));
  return existing.id;
}
