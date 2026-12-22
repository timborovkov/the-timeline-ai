import { agentSuggestionItems, agentSuggestions } from '@timeline/db';
import { and, asc, eq, inArray } from 'drizzle-orm';

import type { SuggestionContext } from '#src/suggestions/context.js';
import { stableStringify } from '#src/suggestions/dedupe-key.js';
import { isOlderPendingItem } from '#src/suggestions/dedupe.js';
import { objectMergePayload } from '#src/suggestions/kinds/object.js';
import { resolveCurrentObjectId, resolveCurrentObjectIds } from '#src/suggestions/payload-refs.js';
import { itemPayloadKeys } from '#src/suggestions/pending-identity.js';
import { refreshBundleStatus, supersedeItem } from '#src/suggestions/resolution.js';
import { ACTIONABLE_ITEM_STATUSES } from '#src/suggestions/status.js';
import type { Operation, TargetKind } from '#src/suggestions/types.js';

export async function reconcileCanonicalChange(
  ctx: SuggestionContext,
  input: {
    targetKind: Extract<TargetKind, 'object' | 'task' | 'calendar_event'>;
    targetId: string;
    operation?: Extract<Operation, 'update' | 'archive_or_cancel'>;
    patch?: Record<string, unknown>;
    reason?: string;
  },
): Promise<number> {
  await ctx.ensureMember();
  const operation = input.operation ?? 'update';
  const patchKeys = new Set(Object.keys(input.patch ?? {}));
  const candidateRows = await ctx.db
    .select({ item: agentSuggestionItems, suggestion: agentSuggestions })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.targetKind, input.targetKind),
        eq(agentSuggestionItems.targetId, input.targetId),
        inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
      ),
    );

  let superseded = 0;
  for (const candidate of candidateRows) {
    const candidateKeys = itemPayloadKeys(candidate.item);
    const conflicts =
      operation === 'archive_or_cancel' ||
      candidate.item.operation === 'archive_or_cancel' ||
      patchKeys.size === 0 ||
      candidateKeys.size === 0 ||
      [...patchKeys].some((key) => candidateKeys.has(key));
    if (!conflicts) continue;
    if (
      await supersedeItem(
        ctx,
        candidate.item.id,
        null,
        input.reason ?? 'Canonical state changed outside this pending approval.',
      )
    ) {
      superseded += 1;
    }
  }
  return superseded;
}

export async function reconcileObjectMerge(
  ctx: SuggestionContext,
  input: {
    survivorId: string;
    mergedIds: string[];
    reason?: string;
  },
): Promise<number> {
  await ctx.ensureMember();
  const affectedIds = new Set([input.survivorId, ...input.mergedIds]);
  const candidateRows = await ctx.db
    .select({ item: agentSuggestionItems, suggestion: agentSuggestions })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.targetKind, 'object_merge'),
        inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
      ),
    )
    .orderBy(asc(agentSuggestionItems.createdAt), asc(agentSuggestionItems.id));

  let changed = 0;
  const survivingItemByPairKey = new Map<string, typeof agentSuggestionItems.$inferSelect>();
  const refreshIds = new Set<string>();
  for (const candidate of candidateRows) {
    const parsed = objectMergePayload.safeParse(candidate.item.proposedPayload);
    if (!parsed.success) continue;
    const mentionsMergedObject = parsed.data.objectIds.some((id) => affectedIds.has(id));
    if (!mentionsMergedObject) {
      const key = stableStringify([...parsed.data.objectIds].sort());
      const duplicateItem = survivingItemByPairKey.get(key);
      if (!duplicateItem) {
        survivingItemByPairKey.set(key, candidate.item);
      } else if (isOlderPendingItem(duplicateItem, candidate.item)) {
        if (
          await supersedeItem(
            ctx,
            duplicateItem.id,
            candidate.item.id,
            'Replaced by an identical pending object cleanup suggestion.',
          )
        ) {
          changed += 1;
        }
        survivingItemByPairKey.set(key, candidate.item);
      } else if (
        await supersedeItem(
          ctx,
          candidate.item.id,
          duplicateItem.id,
          'Replaced by an identical pending object cleanup suggestion.',
        )
      ) {
        changed += 1;
      }
      continue;
    }

    const objectIds = await resolveCurrentObjectIds(ctx, parsed.data.objectIds);
    if (objectIds.length < 2) {
      if (
        await supersedeItem(
          ctx,
          candidate.item.id,
          null,
          input.reason ?? 'Objects in this merge suggestion were already merged.',
        )
      ) {
        changed += 1;
      }
      continue;
    }

    const fallbackSurvivorId = objectIds[0];
    if (!fallbackSurvivorId) continue;
    const resolvedSurvivorId =
      (await resolveCurrentObjectId(ctx, parsed.data.survivorId)) ?? fallbackSurvivorId;
    const survivorId = objectIds.includes(resolvedSurvivorId)
      ? resolvedSurvivorId
      : fallbackSurvivorId;
    const pairKey = stableStringify([...objectIds].sort());
    const duplicateItem = survivingItemByPairKey.get(pairKey);
    if (duplicateItem) {
      if (isOlderPendingItem(duplicateItem, candidate.item)) {
        if (
          await supersedeItem(
            ctx,
            duplicateItem.id,
            candidate.item.id,
            'Replaced by an identical pending object cleanup suggestion.',
          )
        ) {
          changed += 1;
        }
        survivingItemByPairKey.set(pairKey, candidate.item);
      } else {
        if (
          await supersedeItem(
            ctx,
            candidate.item.id,
            duplicateItem.id,
            'Replaced by an identical pending object cleanup suggestion.',
          )
        ) {
          changed += 1;
        }
        continue;
      }
    }
    if (!duplicateItem) survivingItemByPairKey.set(pairKey, candidate.item);

    const payloadChanged =
      stableStringify(parsed.data.objectIds) !== stableStringify(objectIds) ||
      parsed.data.survivorId !== survivorId ||
      candidate.item.targetId !== survivorId;
    if (!payloadChanged) continue;

    await ctx.db
      .update(agentSuggestionItems)
      .set({
        targetId: survivorId,
        proposedPayload: { ...parsed.data, objectIds, survivorId },
        updatedAt: new Date(),
        failureReason: null,
      })
      .where(eq(agentSuggestionItems.id, candidate.item.id));
    refreshIds.add(candidate.suggestion.id);
    changed += 1;
  }

  for (const suggestionId of refreshIds) await refreshBundleStatus(ctx, suggestionId);
  return changed;
}
