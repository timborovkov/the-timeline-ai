import { agentSuggestionItems, entities } from '@timeline/db';
import { and, eq, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';

import type { SuggestionContext } from '#src/suggestions/context.js';
import { normalizedLocalRef } from '#src/suggestions/pending-identity.js';

export function findRelationshipEndpointsByName(ctx: SuggestionContext, normalized: string) {
  return ctx.db
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        isNull(entities.mergedIntoId),
        isNull(entities.archivedAt),
        or(
          sql`lower(${entities.canonicalName}) = ${normalized}`,
          sql`EXISTS (
              SELECT 1
              FROM jsonb_array_elements_text(${entities.aliases}) AS alias(value)
              WHERE lower(alias.value) = ${normalized}
            )`,
        ),
      ),
    )
    .limit(2);
}

export async function uniqueActiveObjectByName(ctx: SuggestionContext, name: string) {
  await ctx.ensureMember();
  const rows = await ctx.db
    .select({ id: entities.id, name: entities.canonicalName, type: entities.type })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        isNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
        sql`lower(${entities.canonicalName}) = lower(${name.trim()})`,
      ),
    )
    .limit(2);
  return rows.length === 1 ? (rows[0] ?? null) : null;
}

export async function acceptedRelationshipEndpoint(
  ctx: SuggestionContext,
  suggestionId: string,
  id?: string,
  ref?: string,
) {
  if (id) return id;
  const localRef = normalizedLocalRef(ref);
  if (!localRef) return undefined;
  const siblings = await ctx.db
    .select({ id: agentSuggestionItems.resultId })
    .from(agentSuggestionItems)
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.suggestionId, suggestionId),
        eq(agentSuggestionItems.operation, 'create'),
        eq(agentSuggestionItems.status, 'accepted'),
        isNotNull(agentSuggestionItems.resolvedAt),
        isNotNull(agentSuggestionItems.resultId),
        inArray(agentSuggestionItems.targetKind, ['object', 'task']),
        sql`lower(${agentSuggestionItems.proposedPayload}->>'localRef') = ${localRef}`,
      ),
    )
    .limit(2);
  return siblings.length === 1 ? siblings[0]?.id : undefined;
}
