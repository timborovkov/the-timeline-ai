import { type agentSuggestionItems, entities } from '@timeline/db';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';

import type { DbOrTx, SuggestionContext } from '#src/suggestions/context.js';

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
