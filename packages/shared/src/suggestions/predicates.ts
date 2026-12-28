import {
  agentSuggestionItems,
  agentSuggestions,
  rawEvents,
  reconciliationOutputs,
} from '@timeline/db';
import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import { and, eq, exists, inArray, or, sql } from 'drizzle-orm';

import { documentProposalEvidenceIsCurrent } from '#src/documents/visibility.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import type { TargetKind } from '#src/suggestions/types.js';
import { rawEventVisibleToUser } from '#src/visibility.js';

export function pendingItemExistsPredicate(targetKinds?: TargetKind[]) {
  return sql`EXISTS (
    SELECT 1 FROM ${agentSuggestionItems}
    WHERE ${agentSuggestionItems.suggestionId} = ${agentSuggestions.id}
      AND ${agentSuggestionItems.status} = 'pending'
      ${targetKinds ? sql`AND ${inArray(agentSuggestionItems.targetKind, targetKinds)}` : sql``}
  )`;
}

export function failedItemExistsPredicate() {
  return sql`EXISTS (
    SELECT 1 FROM ${agentSuggestionItems}
    WHERE ${agentSuggestionItems.suggestionId} = ${agentSuggestions.id}
      AND ${agentSuggestionItems.status} = 'failed'
  )`;
}

export function nonFailedItemExistsPredicate() {
  return sql`EXISTS (
    SELECT 1 FROM ${agentSuggestionItems}
    WHERE ${agentSuggestionItems.suggestionId} = ${agentSuggestions.id}
      AND ${agentSuggestionItems.status} <> 'failed'
  )`;
}

export function suggestionVisibilityPredicate(teamId: string, userId: string) {
  return and(
    documentProposalEvidenceIsCurrent(teamId, agentSuggestions.metadata),
    eq(agentSuggestions.teamId, teamId),
    or(
      eq(agentSuggestions.visibility, 'team'),
      and(
        eq(agentSuggestions.visibility, 'private'),
        eq(agentSuggestions.visibilityOwnerUserId, userId),
      ),
      and(
        eq(agentSuggestions.visibility, 'specific_users'),
        sql`${userId}::uuid = ANY(${agentSuggestions.visibilityUserIds})`,
      ),
    ),
  );
}

export function rawEventVisibilityPredicate(teamId: string, userId: string) {
  return and(eq(rawEvents.teamId, teamId), rawEventVisibleToUser(userId));
}

export function rawEventSupportsAudience(
  event: {
    visibility: EventVisibility;
    authorUserId: string | null;
    visibilityOwnerUserId: string | null;
    visibilityUserIds: string[] | null;
  },
  audience: {
    visibility: EventVisibility;
    visibilityOwnerUserId: string | null;
    visibilityUserIds: string[] | null;
  },
): boolean {
  if (audience.visibility === 'team') return event.visibility === 'team';
  const audienceUserIds =
    audience.visibility === 'private'
      ? audience.visibilityOwnerUserId
        ? [audience.visibilityOwnerUserId]
        : []
      : (audience.visibilityUserIds ?? []);
  if (audienceUserIds.length === 0) return false;
  if (event.visibility === 'team') return true;
  const eventUserIds =
    event.visibility === 'private'
      ? [event.authorUserId, event.visibilityOwnerUserId].filter((id): id is string => !!id)
      : (event.visibilityUserIds ?? []);
  return audienceUserIds.every((id) => eventUserIds.includes(id));
}

export function reconciliationOutputVisibilityPredicate(teamId: string, userId: string) {
  const visibleEnvelope = or(
    eq(reconciliationOutputs.visibility, 'team'),
    and(
      eq(reconciliationOutputs.visibility, 'private'),
      eq(reconciliationOutputs.visibilityOwnerUserId, userId),
    ),
    and(
      eq(reconciliationOutputs.visibility, 'specific_users'),
      sql`${userId}::uuid = ANY(${reconciliationOutputs.visibilityUserIds})`,
    ),
  );
  const visibleFloor = or(
    eq(reconciliationOutputs.visibilityFloor, 'team'),
    and(
      eq(reconciliationOutputs.visibilityFloor, 'private'),
      eq(reconciliationOutputs.visibilityFloorOwnerUserId, userId),
    ),
    and(
      eq(reconciliationOutputs.visibilityFloor, 'specific_users'),
      sql`${userId}::uuid = ANY(${reconciliationOutputs.visibilityFloorUserIds})`,
    ),
  );
  return and(eq(reconciliationOutputs.teamId, teamId), visibleEnvelope, visibleFloor);
}

export function captureItemsPredicate(ctx: SuggestionContext, itemIds: string[]) {
  if (itemIds.length === 0) return sql`false`;
  return exists(
    ctx.db
      .select({ id: agentSuggestionItems.id })
      .from(agentSuggestionItems)
      .where(
        and(
          eq(agentSuggestionItems.teamId, ctx.teamId),
          eq(agentSuggestionItems.suggestionId, agentSuggestions.id),
          inArray(agentSuggestionItems.id, itemIds),
        ),
      ),
  );
}
