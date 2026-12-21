import type { agentSuggestionItems } from '@timeline/db';

import {
  applyBoardItemUpdateItem,
  applyBoardMembershipItem,
} from '#src/suggestions/apply/board.js';
import { applyCalendarEventItem } from '#src/suggestions/apply/calendar.js';
import {
  applyIdentityFacetItem,
  applyObjectNoteItem,
  applyObjectRelationshipItem,
} from '#src/suggestions/apply/memory.js';
import { applyObjectItem, applyObjectMergeItem } from '#src/suggestions/apply/object.js';
import { type KindApplier, withResolvedPayload } from '#src/suggestions/apply/payload.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import type { ProposalTargetKind } from '#src/suggestions/kinds/index.js';
import type { AutomaticApproval } from '#src/suggestions/types.js';

const APPLY_BY_KIND = {
  task: applyObjectItem,
  object: applyObjectItem,
  calendar_event: withResolvedPayload(applyCalendarEventItem),
  object_note: withResolvedPayload(applyObjectNoteItem),
  board_membership: withResolvedPayload(applyBoardMembershipItem),
  board_item_update: withResolvedPayload(applyBoardItemUpdateItem),
  object_relationship: withResolvedPayload(applyObjectRelationshipItem),
  identity_facet: withResolvedPayload(applyIdentityFacetItem),
  object_merge: applyObjectMergeItem,
} satisfies Record<ProposalTargetKind, KindApplier>;

export async function applyItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  automatic: AutomaticApproval | null = null,
): Promise<string | null> {
  if (item.resultId) return item.resultId;
  return APPLY_BY_KIND[item.targetKind](ctx, item, automatic);
}
