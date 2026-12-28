import type { agentSuggestionItems } from '@timeline/db';

import { normalizeLifecyclePayload } from '#src/suggestions/lifecycle-payload.js';

type Item = typeof agentSuggestionItems.$inferSelect;

/** Keys that describe one change. Narrowing must keep or drop them together. */
const CHANGE_BY_KEY: Record<string, string> = {
  assigneeUserId: 'assignee',
  assigneeName: 'assignee',
  ownerUserId: 'owner',
  ownerName: 'owner',
  parentObjectId: 'project',
  parentName: 'project',
  projectName: 'project',
  createProjectName: 'project',
  supersededById: 'status',
  supersededByRef: 'status',
};
const CONTEXT_KEYS = new Set(['type', 'metadata']);

function changesOf(payload: Record<string, unknown>): Set<string> {
  return new Set(
    Object.keys(payload)
      .filter((key) => payload[key] !== undefined && !CONTEXT_KEYS.has(key))
      .map((key) => CHANGE_BY_KEY[key] ?? key),
  );
}

export function isRecordUpdatePair(left: Item, right: Item): boolean {
  const record = (item: Item) =>
    item.operation === 'update' && (item.targetKind === 'object' || item.targetKind === 'task');
  return (
    record(left) && record(right) && left.targetId !== null && left.targetId === right.targetId
  );
}

/**
 * What an older update still proposes once a newer update to the same record is
 * preferred. Null means the newer update covers everything.
 */
export function narrowOlderUpdate(
  older: Item,
  newer: Item,
): { payload: Record<string, unknown>; replaced: string[] } | null {
  const payload = normalizeLifecyclePayload(older);
  const newerChanges = changesOf(normalizeLifecyclePayload(newer));
  const olderChanges = changesOf(payload);
  const replaced = [...olderChanges].filter((change) => newerChanges.has(change));
  if (olderChanges.size === replaced.length) return null;
  return {
    payload: Object.fromEntries(
      Object.entries(payload).filter(
        ([key]) => CONTEXT_KEYS.has(key) || !newerChanges.has(CHANGE_BY_KEY[key] ?? key),
      ),
    ),
    replaced,
  };
}
