import { expect, vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';

const fakes = vi.hoisted(() => ({
  updateObjectAction: vi.fn(),
  setTaskCategoryAction: vi.fn(),
  resetTaskCategoryAction: vi.fn(),
  setTaskProjectAction: vi.fn(),
  updateBoardItemAction: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({
    updateObjectAction: fakes.updateObjectAction,
    setTaskCategoryAction: fakes.setTaskCategoryAction,
    resetTaskCategoryAction: fakes.resetTaskCategoryAction,
    setTaskProjectAction: fakes.setTaskProjectAction,
  }),
  () => import('@/app/actions/objects'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/boards'),
  () => ({ updateBoardItemAction: fakes.updateBoardItemAction }),
  () => import('@/app/actions/boards'),
);
await vi.mock(
  import.meta.resolve('@/lib/sentry-action'),
  () => ({ runSentryServerAction: (_name: string, run: () => unknown) => run() }),
  () => import('@/lib/sentry-action'),
);

const { bulkUpdateBoardItemsAction, bulkUpdateObjectsAction } = await import('./bulk-updates.js');

const ids = Array.from(
  { length: 6 },
  (_, index) => `00000000-0000-4000-8000-00000000000${index + 1}`,
);

describe('bulk update actions', () => {
  beforeEach(() => {
    for (const fake of Object.values(fakes)) {
      fake.mockReset();
      fake.mockResolvedValue({ ok: true });
    }
  });

  it('keeps the items that saved and names the ones that were refused or crashed', async () => {
    fakes.updateObjectAction.mockImplementation(({ id }: { id: string }) => {
      if (id === ids[1]) return Promise.resolve({ error: 'Object not found' });
      if (id === ids[3]) return Promise.reject(new Error('connection reset'));
      return Promise.resolve({ ok: true });
    });

    expect(await bulkUpdateObjectsAction({ ids, change: { patch: { priority: 1 } } })).toEqual({
      error: '2 of 6 updates failed.',
      failedItemIds: [ids[1], ids[3]],
    });
    expect(fakes.updateObjectAction).toHaveBeenCalledTimes(6);
  });

  it('cannot be pointed at another item through the patch', async () => {
    const target = ids[0];
    await bulkUpdateObjectsAction({
      ids: [target],
      change: { patch: { id: ids[5], priority: 1 } },
    });
    await bulkUpdateBoardItemsAction({ ids: [target], patch: { id: ids[5], priority: 1 } });

    expect(fakes.updateObjectAction).toHaveBeenCalledWith({ id: target, priority: 1 });
    expect(fakes.updateBoardItemAction).toHaveBeenCalledWith({ id: target, priority: 1 });
  });

  it('runs a few updates at a time and each selected item once', async () => {
    let active = 0;
    let maxActive = 0;
    fakes.setTaskCategoryAction.mockImplementation(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active -= 1;
      return { ok: true };
    });

    expect(
      await bulkUpdateObjectsAction({ ids: [...ids, ...ids], change: { category: 'engineering' } }),
    ).toEqual({ ok: true });
    expect(fakes.setTaskCategoryAction).toHaveBeenCalledTimes(6);
    expect(maxActive).toBeGreaterThan(1);
    expect(maxActive).toBeLessThanOrEqual(4);
  });
});
