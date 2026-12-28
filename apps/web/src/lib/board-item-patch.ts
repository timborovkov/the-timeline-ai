import type * as boards from '@timeline/shared/boards';

import type { BoardItemOptimisticPatch } from '@/components/boards/board-detail-client';

/** The values a patch replaces, so a failed save or an undo can restore them. */
export function previousBoardItemPatch(
  item: boards.BoardItemRow | undefined,
  patch: BoardItemOptimisticPatch,
): BoardItemOptimisticPatch {
  if (!item) return {};
  return Object.fromEntries(
    (Object.keys(patch) as (keyof BoardItemOptimisticPatch)[]).map((key) => [key, item[key]]),
  );
}
