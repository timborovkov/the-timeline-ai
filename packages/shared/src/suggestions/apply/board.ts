import type { agentSuggestionItems } from '@timeline/db';

import type { SuggestionContext } from '#src/suggestions/context.js';
import { parseProposalPayload } from '#src/suggestions/kinds/index.js';

export async function applyBoardMembershipItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const parsed = parseProposalPayload('board_membership', item.operation, payload);
  if (item.operation === 'archive_or_cancel') {
    if (!parsed.boardItemId || !parsed.expectedUpdatedAt)
      throw new Error('Membership removal requires the current board item version');
    return ctx.boards.acceptMembershipRemoval({
      boardId: parsed.boardId,
      entityId: parsed.entityId,
      boardItemId: parsed.boardItemId,
      expectedUpdatedAt: parsed.expectedUpdatedAt,
      suggestionItemId: item.id,
    });
  }
  const change = await ctx.boards.proposeBoardMembership({
    boardId: parsed.boardId,
    entityId: parsed.entityId,
    laneId: parsed.laneId ?? null,
    suggestionItemId: item.id,
    note: parsed.note ?? item.description,
  });
  const applied = await ctx.boards.acceptBoardItemChange(change.id, {
    kind: 'agent',
    userId: null,
  });
  return applied;
}

export async function applyBoardItemUpdateItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const parsed = parseProposalPayload('board_item_update', item.operation, payload);
  const change = await ctx.boards.proposeBoardItemUpdate({
    boardItemId: parsed.boardItemId,
    field: parsed.field,
    newValue: parsed.newValue,
    suggestionItemId: item.id,
    note: parsed.note ?? item.description,
  });
  const applied = await ctx.boards.acceptBoardItemChange(change.id, {
    kind: 'agent',
    userId: null,
  });
  return applied;
}
