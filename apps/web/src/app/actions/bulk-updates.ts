'use server';

import { taskCategorySchema } from '@timeline/shared/task-categories/types';
import { z } from 'zod';

import { updateBoardItemAction } from '@/app/actions/boards';
import {
  resetTaskCategoryAction,
  setTaskCategoryAction,
  setTaskProjectAction,
  updateObjectAction,
} from '@/app/actions/objects';
import type { ActionState } from '@/lib/action-result';
import { uuidSchema } from '@/lib/action-scope';
import { runBulkActions } from '@/lib/bulk-actions';
import { runSentryServerAction } from '@/lib/sentry-action';

interface BulkUpdateState extends ActionState {
  failedItemIds?: string[];
}

const bulkIdsSchema = z
  .array(uuidSchema)
  .min(1)
  .max(1000, 'Select 1,000 or fewer items to update at once.')
  .transform((ids) => [...new Set(ids)]);
const patchSchema = z.record(z.string(), z.unknown());
const bulkObjectUpdateSchema = z.object({
  ids: bulkIdsSchema,
  change: z.union([
    z.strictObject({ patch: patchSchema }),
    z.strictObject({ category: z.union([z.literal('automatic'), taskCategorySchema]) }),
    z.strictObject({ projectId: uuidSchema.nullable() }),
  ]),
});
const bulkBoardItemUpdateSchema = z.object({ ids: bulkIdsSchema, patch: patchSchema });

/**
 * Applies one change to many objects in a single request. Each item goes through its
 * single-item action, which authorizes and validates it, so one failure leaves the rest saved.
 */
export async function bulkUpdateObjectsAction(input: unknown): Promise<BulkUpdateState> {
  return runSentryServerAction('bulk_update_objects', async () => {
    const parsed = bulkObjectUpdateSchema.safeParse(input);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
    const { ids, change } = parsed.data;
    return updateEach(ids, (id) => {
      if ('patch' in change) return updateObjectAction({ ...change.patch, id });
      if ('projectId' in change) return setTaskProjectAction({ id, projectId: change.projectId });
      return change.category === 'automatic'
        ? resetTaskCategoryAction({ id })
        : setTaskCategoryAction({ id, category: change.category });
    });
  });
}

export async function bulkUpdateBoardItemsAction(input: unknown): Promise<BulkUpdateState> {
  return runSentryServerAction('bulk_update_board_items', async () => {
    const parsed = bulkBoardItemUpdateSchema.safeParse(input);
    if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? 'Invalid input' };
    const { ids, patch } = parsed.data;
    return updateEach(ids, (id) => updateBoardItemAction({ ...patch, id }));
  });
}

async function updateEach(
  ids: string[],
  update: (id: string) => Promise<ActionState>,
): Promise<BulkUpdateState> {
  const results = await runBulkActions(ids, update);
  const failedItemIds = ids.filter((_, index) => {
    const result = results[index];
    return result?.status !== 'fulfilled' || Boolean(result.value.error);
  });
  return failedItemIds.length > 0
    ? { error: `${failedItemIds.length} of ${ids.length} updates failed.`, failedItemIds }
    : { ok: true };
}
