import { type agentSuggestionItems, entities } from '@timeline/db';
import { and, asc, eq, isNotNull, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { recordFromUnknown } from '#src/objects/row.js';
import { suggestedProjectIsUnusedCondition } from '#src/objects/suggested-projects.js';
import type { DbOrTx, SuggestionContext } from '#src/suggestions/context.js';
import { isCanonicalObjectNameConflict } from '#src/suggestions/errors.js';
import type { objectCreatePayload } from '#src/suggestions/kinds/object.js';

export async function archiveSuggestedProjectAfterFailure(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  project: { id: string; createdForSuggestion: boolean } | null,
): Promise<void> {
  if (!project?.createdForSuggestion) return;
  await ctx.objects.archiveSuggestedProjectIfUnused(project.id, item.id, {
    kind: 'agent',
    userId: null,
  });
}

export async function archiveOrphanedSuggestedProjects(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  client: DbOrTx = ctx.db,
  postCommitEffects?: (() => void)[],
): Promise<void> {
  const projectIds = await suggestedProjectCandidateIds(ctx, item, client);
  await archiveSuggestedProjectCandidates(ctx, item, projectIds, client, postCommitEffects);
}

export async function suggestedProjectCandidateIds(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  client: DbOrTx,
  lock = false,
): Promise<string[]> {
  const query = client
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        eq(entities.type, 'project'),
        isNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
        sql`${entities.metadata} ->> 'agent_suggestion_project_for_item_id' = ${item.id}`,
      ),
    )
    .orderBy(asc(entities.id));
  const candidates = lock ? await query.for('update') : await query;
  return candidates.map((candidate) => candidate.id);
}

export async function archiveSuggestedProjectCandidates(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  projectIds: string[],
  client: DbOrTx,
  postCommitEffects?: (() => void)[],
): Promise<void> {
  for (const projectId of projectIds) {
    await ctx.objects.archiveSuggestedProjectIfUnused(
      projectId,
      item.id,
      {
        kind: 'agent',
        userId: null,
      },
      {
        transactionClient: client,
        ...(postCommitEffects ? { postCommitEffects } : {}),
      },
    );
  }
}

export async function resolveSuggestedTaskProject(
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
