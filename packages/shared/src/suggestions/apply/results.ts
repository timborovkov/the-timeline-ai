import {
  agentSuggestionItems,
  calendarEvents,
  entities,
  objectIdentityFacets,
  rawEvents,
} from '@timeline/db';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';

import type { SuggestionContext } from '#src/suggestions/context.js';
import { normalizedLocalRef } from '#src/suggestions/pending-identity.js';

export async function existingResultForItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  if (item.operation !== 'create') return null;
  if (item.targetKind === 'task' || item.targetKind === 'object') {
    const rows = await ctx.db
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, ctx.teamId),
          sql`${entities.metadata} ->> 'agent_suggestion_item_id' = ${item.id}`,
        ),
      )
      .limit(1);
    return rows[0]?.id ?? null;
  }
  if (item.targetKind === 'identity_facet') {
    const rows = await ctx.db
      .select({ id: objectIdentityFacets.id })
      .from(objectIdentityFacets)
      .where(
        and(
          eq(objectIdentityFacets.teamId, ctx.teamId),
          sql`${objectIdentityFacets.metadata} ->> 'agent_suggestion_item_id' = ${item.id}`,
        ),
      )
      .limit(1);
    return rows[0]?.id ?? null;
  }
  if (item.targetKind === 'object_note') {
    const rows = await ctx.db
      .select({ id: sql<string | null>`${rawEvents.sourceMetadata} ->> 'note_id'` })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, ctx.teamId),
          eq(rawEvents.source, 'system'),
          sql`${rawEvents.sourceMetadata} ->> 'kind' in ('object_note_create', 'object_note_update')`,
          sql`${rawEvents.sourceMetadata} ->> 'agent_suggestion_item_id' = ${item.id}`,
        ),
      )
      .limit(1);
    return rows[0]?.id ?? null;
  }
  if (item.targetKind === 'object_relationship') {
    const rows = await ctx.db
      .select({ id: sql<string | null>`${rawEvents.sourceMetadata} ->> 'relationship_id'` })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, ctx.teamId),
          eq(rawEvents.source, 'system'),
          sql`${rawEvents.sourceMetadata} ->> 'kind' = 'relationship_create'`,
          sql`${rawEvents.sourceMetadata} ->> 'agent_suggestion_item_id' = ${item.id}`,
        ),
      )
      .limit(1);
    return rows[0]?.id ?? null;
  }
  const rows = await ctx.db
    .select({ id: calendarEvents.id })
    .from(calendarEvents)
    .where(
      and(
        eq(calendarEvents.teamId, ctx.teamId),
        sql`${calendarEvents.metadata} ->> 'agent_suggestion_item_id' = ${item.id}`,
      ),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

export async function acceptedLocalRefSibling(
  ctx: SuggestionContext,
  suggestionId: string,
  ref: string,
): Promise<boolean> {
  const normalizedRef = normalizedLocalRef(ref);
  if (!normalizedRef) return false;
  const rows = await ctx.db
    .select({ status: agentSuggestionItems.status, resultId: agentSuggestionItems.resultId })
    .from(agentSuggestionItems)
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.suggestionId, suggestionId),
        inArray(agentSuggestionItems.targetKind, ['object', 'task']),
        eq(agentSuggestionItems.operation, 'create'),
        sql`lower(${agentSuggestionItems.proposedPayload} ->> 'localRef') = ${normalizedRef}`,
      ),
    )
    .limit(2);
  return rows.length === 1 && rows[0]?.status === 'accepted' && Boolean(rows[0].resultId);
}

export async function acceptedProjectSibling(
  ctx: SuggestionContext,
  suggestionId: string,
  name: string,
) {
  const matches = await ctx.db
    .select({ id: entities.id, name: entities.canonicalName })
    .from(agentSuggestionItems)
    .innerJoin(
      entities,
      and(
        eq(entities.teamId, ctx.teamId),
        eq(entities.id, agentSuggestionItems.resultId),
        eq(entities.type, 'project'),
        isNull(entities.mergedIntoId),
        isNull(entities.archivedAt),
      ),
    )
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.suggestionId, suggestionId),
        eq(agentSuggestionItems.operation, 'create'),
        eq(agentSuggestionItems.status, 'accepted'),
        sql`lower(${entities.canonicalName}) = lower(${name})`,
      ),
    )
    .limit(2)
    .for('update', { of: entities });
  const match = matches.length === 1 ? matches[0] : undefined;
  return match ? { ...match, createdForSuggestion: false } : null;
}

export async function acceptedResultFromSibling(
  ctx: SuggestionContext,
  sibling: typeof agentSuggestionItems.$inferSelect,
  errors: {
    missingResult: string;
    notAcceptable: string;
    acceptFailed: string;
  },
): Promise<string> {
  const existing = sibling.resultId ?? (await existingResultForItem(ctx, sibling));
  if (existing) return existing;
  if (sibling.status === 'accepted') {
    throw new Error(errors.missingResult);
  }
  if (sibling.status !== 'pending' && sibling.status !== 'failed') {
    throw new Error(errors.notAcceptable);
  }
  const accepted = await ctx.acceptSiblingItem(sibling.id);
  if (!accepted) throw new Error(errors.acceptFailed);
  const [resolved] = await ctx.db
    .select({ resultId: agentSuggestionItems.resultId })
    .from(agentSuggestionItems)
    .where(
      and(eq(agentSuggestionItems.teamId, ctx.teamId), eq(agentSuggestionItems.id, sibling.id)),
    )
    .limit(1);
  if (!resolved?.resultId) throw new Error(errors.missingResult);
  return resolved.resultId;
}

export async function resolveLocalRef(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  ref: string,
): Promise<string> {
  const normalizedRef = normalizedLocalRef(ref);
  if (!normalizedRef) throw new Error('Relationship endpoint ref was empty');
  const rows = await ctx.db
    .select()
    .from(agentSuggestionItems)
    .where(
      and(
        eq(agentSuggestionItems.suggestionId, item.suggestionId),
        inArray(agentSuggestionItems.targetKind, ['object', 'task']),
        eq(agentSuggestionItems.operation, 'create'),
        sql`lower(${agentSuggestionItems.proposedPayload} ->> 'localRef') = ${normalizedRef}`,
      ),
    )
    .limit(2);
  const sibling = rows[0];
  if (!sibling || rows.length !== 1) {
    throw new Error(
      rows.length === 0
        ? `Relationship endpoint ref "${ref}" was not found`
        : `Relationship endpoint ref "${ref}" was not uniquely matched`,
    );
  }
  return acceptedResultFromSibling(ctx, sibling, {
    missingResult: 'Relationship endpoint sibling object has no accepted result',
    notAcceptable: `Relationship endpoint ref "${ref}" has not been accepted yet`,
    acceptFailed: 'Relationship endpoint sibling object could not be accepted',
  });
}
