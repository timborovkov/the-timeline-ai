import { reconciliationOutputs } from '@timeline/db';
import { and, inArray } from 'drizzle-orm';

import { UUID_RE } from '#src/identifiers.js';
import { recordFromUnknown } from '#src/objects/row.js';
import type { DbOrTx } from '#src/suggestions/context.js';
import { reconciliationOutputVisibilityPredicate } from '#src/suggestions/predicates.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';

export async function sourceRefRawEventIdsBySuggestionItem(
  db: DbOrTx,
  scope: TeamScopeCore,
  rows: { itemId: string; itemMetadata: unknown }[],
): Promise<Map<string, Set<string>>> {
  const outputIdsByItemId = new Map<string, string[]>();
  for (const row of rows) {
    const outputIds = reconciliationOutputIdsFromMetadata(row.itemMetadata);
    if (outputIds.length === 0) continue;
    outputIdsByItemId.set(row.itemId, outputIds);
  }
  const outputIds = [...new Set([...outputIdsByItemId.values()].flat())];
  if (outputIds.length === 0) return new Map();

  const outputRows = await db
    .select({ id: reconciliationOutputs.id, sourceRefs: reconciliationOutputs.sourceRefs })
    .from(reconciliationOutputs)
    .where(
      and(
        inArray(reconciliationOutputs.id, outputIds),
        reconciliationOutputVisibilityPredicate(scope.teamId, scope.userId),
      ),
    );
  const rawIdsByOutputId = new Map(
    outputRows.map((row) => [row.id, sourceRefRawEventIds(row.sourceRefs)] as const),
  );
  const result = new Map<string, Set<string>>();
  for (const [itemId, ids] of outputIdsByItemId) {
    const rawEventIds = ids.flatMap((id) => rawIdsByOutputId.get(id) ?? []);
    result.set(itemId, new Set(rawEventIds));
  }
  return result;
}

export function relevantSuggestionEvidenceRows<
  T extends { rawEventId: string; bundleEvidenceCount: number },
>(itemRows: T[], outputRawEventIds: Set<string> | undefined): T[] {
  if (outputRawEventIds !== undefined) {
    if (outputRawEventIds.size === 0) return [];
    const visibleRawEventIds = new Set(itemRows.map((row) => row.rawEventId));
    const allOutputRefsVisible = [...outputRawEventIds].every((id) => visibleRawEventIds.has(id));
    return allOutputRefsVisible
      ? itemRows.filter((row) => outputRawEventIds.has(row.rawEventId))
      : [];
  }

  return itemRows[0]?.bundleEvidenceCount === 1 && itemRows.length === 1 ? itemRows : [];
}

function reconciliationOutputIdsFromMetadata(metadata: unknown): string[] {
  const record = recordFromUnknown(metadata);
  const outputIds = Array.isArray(record.reconciliation_output_ids)
    ? record.reconciliation_output_ids.filter(
        (value): value is string => typeof value === 'string' && UUID_RE.test(value),
      )
    : [];
  const single =
    typeof record.reconciliation_output_id === 'string' &&
    UUID_RE.test(record.reconciliation_output_id)
      ? [record.reconciliation_output_id]
      : [];
  return [...new Set([...single, ...outputIds])];
}

function sourceRefRawEventIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.flatMap((item) => {
        const ref = recordFromUnknown(item);
        const rawEventId = ref.rawEventId;
        return typeof rawEventId === 'string' && UUID_RE.test(rawEventId) ? [rawEventId] : [];
      }),
    ),
  ];
}
