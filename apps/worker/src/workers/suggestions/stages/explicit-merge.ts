import { suggestions, type withTeam } from '@timeline/shared';

import type { RawEventRow } from '#src/workers/suggestions/common.js';
import type { SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { CLEANUP_MERGE_TYPES } from '#src/workers/suggestions/object-identity.js';
import type { SourceProfile } from '#src/workers/suggestions/sources/profile.js';

/**
 * Proposes the merge a team member asked for in Slack ("merge X into Y") when
 * both names resolve to distinct mergeable objects. Returns whether it proposed.
 */
export async function proposeExplicitMerge(
  scope: ReturnType<typeof withTeam>,
  input: {
    row: RawEventRow;
    text: string;
    profile: SourceProfile;
    activeAuthorUserId: string | null;
    modelVersion: string;
    state: SuggestionJobState;
  },
): Promise<boolean> {
  const { row, text, modelVersion, state } = input;
  const rawEventId = row.id;
  const merge =
    row.source === 'slack' &&
    input.activeAuthorUserId &&
    input.profile.meta.signal_class !== 'pulse'
      ? /^(?:please )?merge ([^.!?\n]+) into ([^.!?\n]+)[.!]?$/i.exec(text)
      : null;
  if (!merge?.[1] || !merge[2]) return false;
  const [duplicate, survivor] = await Promise.all([
    scope.suggestions.uniqueActiveObjectByName(merge[1]),
    scope.suggestions.uniqueActiveObjectByName(merge[2]),
  ]);
  if (
    !duplicate ||
    !survivor ||
    duplicate.id === survivor.id ||
    !CLEANUP_MERGE_TYPES.has(duplicate.type) ||
    !CLEANUP_MERGE_TYPES.has(survivor.type)
  )
    return false;
  const dedupeKey = suggestions.suggestionDedupeKey({
    kind: 'explicit_slack_merge',
    rawEventId,
    survivorId: survivor.id,
    duplicateId: duplicate.id,
  });
  const proposal = await scope.suggestions.createOrMergeSuggestionBundle({
    source: 'background',
    title: `Merge ${duplicate.name} into ${survivor.name}`,
    confidence: 'high',
    dedupeKey,
    metadata: { cleanup_kind: 'merge', suggestion_model_version: modelVersion },
    evidence: [{ rawEventId, quote: text }],
    items: [
      {
        operation: 'merge',
        targetKind: 'object_merge',
        targetId: survivor.id,
        title: `Merge ${duplicate.name} into ${survivor.name}`,
        dedupeKey: `${dedupeKey}:merge`,
        proposedPayload: { objectIds: [duplicate.id, survivor.id], survivorId: survivor.id },
      },
    ],
  });
  for (const item of proposal.items) {
    if (item.status === 'pending') state.recordMaintenanceCandidates?.add(item.id);
  }
  return true;
}
