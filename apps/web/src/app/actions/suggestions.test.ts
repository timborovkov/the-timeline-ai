import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
/**
 * Server-action tests for approval-queue suggestions. The shared suggestion
 * scope owns durable DB behavior; these tests pin validation, auth/scope
 * failures, action-to-scope calls, revalidation, and bounded error messages.
 */

const fakes = vi.hoisted(() => ({
  fakeResolveScope: vi.fn(),
  fakeRevalidatePath: vi.fn(),
  fakeEnqueueSuggestionJob: vi.fn(),
  fakeReportCaughtError: vi.fn(),
  trackProductEventBestEffort: vi.fn(),
  fakeSuggestions: {
    acceptSuggestionItemWithOutcome: vi.fn(),
    rejectSuggestionItem: vi.fn(),
    acceptAll: vi.fn(),
    acceptSelected: vi.fn(),
    reviseSuggestionItem: vi.fn(),
    reviseTaskSuggestionItem: vi.fn(),
    setProposalMember: vi.fn(),
    confirmExistingTaskUpdate: vi.fn(),
    listSuggestions: vi.fn(),
    setRecordMaintenancePolicy: vi.fn(),
  },
}));

await vi.mock(
  import.meta.resolve('@/lib/action-scope'),
  async () => {
    const { z } = await import('zod');
    return {
      resolveScope: fakes.fakeResolveScope,
      uuidSchema: z.uuid(),
    };
  },
  () => import('@/lib/action-scope'),
);
await vi.mock(
  import.meta.resolve('next/cache'),
  () => ({ revalidatePath: fakes.fakeRevalidatePath }),
  () => import('next/cache'),
);
await vi.mock(
  import.meta.resolve('@/lib/analytics'),
  () => ({
    trackProductEventBestEffort: fakes.trackProductEventBestEffort,
  }),
  () => import('@/lib/analytics'),
);
await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({ reportCaughtError: fakes.fakeReportCaughtError }),
  () => import('@/lib/sentry-report'),
);

await vi.mock(
  import.meta.resolve('@timeline/shared/queue'),
  () => ({ enqueueSuggestionJob: fakes.fakeEnqueueSuggestionJob }),
  () => import('@timeline/shared/queue'),
);

const { z } = await import('zod');
const {
  acceptAllSuggestionAction,
  acceptSuggestionItemAction,
  acceptVisibleSuggestionsAction,
  rejectSuggestionItemAction,
  rejectVisibleSuggestionsAction,
  reviseSuggestionItemAction,
  reviseTaskSuggestionItemAction,
  setProposalMemberAction,
  updateExistingTaskAction,
  setRecordMaintenancePolicyAction,
} = await import('@/app/actions/suggestions');

const ITEM_ID = '11111111-1111-4111-8111-111111111111';
const SUGGESTION_ID = '22222222-2222-4222-8222-222222222222';
const ANALYTICS_ACTOR = {
  kind: 'user',
  teamId: '44444444-4444-4444-8444-444444444444',
  userId: '33333333-3333-4333-8333-333333333333',
} as const;

const SURFACES = [
  ['/app', 'layout'],
  ['/app/approvals'],
  ['/app/timeline'],
  ['/app/objects', 'layout'],
  ['/app/calendar'],
  ['/app/tasks'],
  ['/app/inbox'],
] as const;

beforeEach(() => {
  vi.clearAllMocks();
  fakes.fakeResolveScope.mockResolvedValue({
    ok: true,
    scope: { suggestions: fakes.fakeSuggestions },
    teamId: '44444444-4444-4444-8444-444444444444',
    userId: '33333333-3333-4333-8333-333333333333',
  });
  fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockResolvedValue('accepted');
  fakes.fakeSuggestions.rejectSuggestionItem.mockResolvedValue(true);
  fakes.fakeSuggestions.acceptAll.mockResolvedValue({
    accepted: 2,
    merged: 0,
    failed: 0,
    failedItemIds: [],
  });
  fakes.fakeSuggestions.acceptSelected.mockResolvedValue({
    accepted: 2,
    merged: 0,
    failed: 0,
    failedItemIds: [],
  });
  fakes.fakeSuggestions.reviseSuggestionItem.mockResolvedValue({
    id: ITEM_ID,
    status: 'pending',
    title: 'Casey to register with PRH',
    description: 'Casey made the promise.',
    proposedPayload: { ownerName: 'Casey' },
  });
  fakes.fakeSuggestions.reviseTaskSuggestionItem.mockResolvedValue(true);
  fakes.fakeSuggestions.listSuggestions.mockResolvedValue([
    { items: [{ id: ITEM_ID, status: 'failed' }] },
  ]);
});

function expectSuggestionSurfacesRevalidated() {
  for (const args of SURFACES) {
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(...args);
  }
}

describe('record maintenance settings', () => {
  it('reports a saved policy with a failed immediate sweep and permits retry', async () => {
    const policy = { reviewManualValues: true, approveRemovals: false, approveMerges: true };
    fakes.fakeSuggestions.setRecordMaintenancePolicy
      .mockResolvedValueOnce({ ...policy, revision: 'first-revision' })
      .mockResolvedValueOnce({ ...policy, revision: 'retry-revision' });
    fakes.fakeEnqueueSuggestionJob
      .mockRejectedValueOnce(new Error('Queue unavailable'))
      .mockResolvedValueOnce({ enqueued: true, jobId: 'maintenance' });

    const deferred = await setRecordMaintenancePolicyAction(policy);
    expect(deferred.ok).toBeUndefined();
    expect(deferred.error).toContain('Settings saved. Timeline could not schedule a check');
    expect(fakes.fakeSuggestions.setRecordMaintenancePolicy).toHaveBeenCalledWith(policy);
    const job = { scope: 'record_maintenance', teamId: ANALYTICS_ACTOR.teamId };
    expect(fakes.fakeEnqueueSuggestionJob).toHaveBeenNthCalledWith(1, job, {
      jobIdSuffix: 'first-revision',
    });

    await expect(setRecordMaintenancePolicyAction(policy)).resolves.toEqual({ ok: true });
    expect(fakes.fakeEnqueueSuggestionJob).toHaveBeenNthCalledWith(2, job, {
      jobIdSuffix: 'retry-revision',
    });
  });
});

describe('suggestion action validation and scope', () => {
  it('rejects malformed ids before resolving scope', async () => {
    await expect(acceptSuggestionItemAction({ itemId: 'bad' })).resolves.toEqual({
      error: 'Invalid suggestion item id',
    });
    await expect(rejectSuggestionItemAction({ itemId: 'bad' })).resolves.toEqual({
      error: 'Invalid suggestion item id',
    });
    await expect(reviseSuggestionItemAction({ itemId: ITEM_ID, feedback: '   ' })).resolves.toEqual(
      {
        error: 'Tell Timeline what should change',
      },
    );
    await expect(acceptAllSuggestionAction({ suggestionId: 'bad' })).resolves.toEqual({
      error: 'Invalid suggestion id',
    });
    await expect(
      acceptVisibleSuggestionsAction({
        suggestions: [{ suggestionId: SUGGESTION_ID, itemIds: ['bad'] }],
      }),
    ).resolves.toEqual({
      error: 'Invalid suggestion items',
    });
    await expect(
      acceptVisibleSuggestionsAction({
        suggestions: [
          {
            suggestionId: SUGGESTION_ID,
            itemIds: Array.from(
              { length: 501 },
              (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
            ),
          },
        ],
      }),
    ).resolves.toEqual({
      error: 'Invalid suggestion items',
    });
    await expect(
      rejectVisibleSuggestionsAction({
        suggestions: [{ suggestionId: SUGGESTION_ID, itemIds: ['bad'] }],
      }),
    ).resolves.toEqual({
      error: 'Invalid suggestion items',
    });
    await expect(
      rejectVisibleSuggestionsAction({
        suggestions: [
          {
            suggestionId: SUGGESTION_ID,
            itemIds: Array.from(
              { length: 501 },
              (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
            ),
          },
        ],
      }),
    ).resolves.toEqual({
      error: 'Invalid suggestion items',
    });

    expect(fakes.fakeResolveScope).not.toHaveBeenCalled();
  });

  it('returns scope errors without touching the suggestion scope', async () => {
    fakes.fakeResolveScope.mockResolvedValue({ ok: false, error: 'No active team' });

    await expect(acceptSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({
      error: 'No active team',
    });

    expect(fakes.fakeSuggestions.acceptSuggestionItemWithOutcome).not.toHaveBeenCalled();
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalled();
  });
});

describe('suggestion item actions', () => {
  it('keeps a committed acceptance successful and refreshes remaining surfaces after one refresh fails', async () => {
    const failure = new Error('cache unavailable');
    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw failure;
    });
    await expect(acceptSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({ ok: true });
    expect(fakes.fakeSuggestions.acceptSuggestionItemWithOutcome).toHaveBeenCalledTimes(1);
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/inbox');
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(failure, {
      surface: 'server_action',
      operation: 'revalidate_suggestion_surfaces',
    });
  });

  it('accepts an item and revalidates every approval-dependent surface', async () => {
    await expect(acceptSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({ ok: true });

    expect(fakes.fakeSuggestions.acceptSuggestionItemWithOutcome).toHaveBeenCalledWith(ITEM_ID);
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      {
        decision: 'accepted',
        itemCountBucket: 'one',
        isBulk: false,
      },
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('rejects an item and revalidates every approval-dependent surface', async () => {
    await expect(rejectSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({ ok: true });

    expect(fakes.fakeSuggestions.rejectSuggestionItem).toHaveBeenCalledWith(ITEM_ID);
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      expect.objectContaining({ decision: 'rejected', itemCountBucket: 'one', isBulk: false }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('rewrites an unresolved proposal from reviewer feedback', async () => {
    await expect(
      reviseSuggestionItemAction({
        itemId: ITEM_ID,
        feedback: 'Casey made this promise, not Taylor.',
      }),
    ).resolves.toEqual({
      ok: true,
      revisedItem: {
        id: ITEM_ID,
        status: 'pending',
        title: 'Casey to register with PRH',
        description: 'Casey made the promise.',
        proposedPayload: { ownerName: 'Casey' },
      },
    });

    expect(fakes.fakeSuggestions.reviseSuggestionItem).toHaveBeenCalledWith({
      itemId: ITEM_ID,
      feedback: 'Casey made this promise, not Taylor.',
    });
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      expect.objectContaining({ decision: 'revised', itemCountBucket: 'one', isBulk: false }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('returns a retryable message when a proposal keeps changing during revision', async () => {
    fakes.fakeSuggestions.reviseSuggestionItem.mockRejectedValue(
      Object.assign(
        new Error('Proposal changed repeatedly while it was being revised. Try again.'),
        {
          code: 'TIMELINE_PROPOSAL_REVISION_CONFLICT',
        },
      ),
    );

    await expect(
      reviseSuggestionItemAction({
        itemId: ITEM_ID,
        feedback: 'Assign this to Remy',
      }),
    ).resolves.toEqual({
      error: 'Proposal changed while it was being revised. Try again.',
    });
    expect(fakes.fakeReportCaughtError).not.toHaveBeenCalled();
  });

  it('validates and persists task proposal category and project edits', async () => {
    await expect(
      reviseTaskSuggestionItemAction({
        itemId: ITEM_ID,
        category: 'design',
        project: { kind: 'create', projectName: 'Clover website redesign' },
      }),
    ).resolves.toEqual({ ok: true });

    expect(fakes.fakeSuggestions.reviseTaskSuggestionItem).toHaveBeenCalledWith({
      itemId: ITEM_ID,
      category: 'design',
      project: { kind: 'create', projectName: 'Clover website redesign' },
    });
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      expect.objectContaining({ decision: 'revised', itemCountBucket: 'one', isBulk: false }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('returns no-longer-pending errors for already resolved items', async () => {
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockResolvedValue(null);
    fakes.fakeSuggestions.rejectSuggestionItem.mockResolvedValue(false);

    await expect(acceptSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({
      error: 'Suggestion item no longer pending',
    });
    await expect(rejectSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({
      error: 'Suggestion item no longer pending',
    });
    expect(fakes.trackProductEventBestEffort).not.toHaveBeenCalled();
  });

  it('resolves a stale item without recording it as accepted', async () => {
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockResolvedValue('superseded');

    await expect(acceptSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({
      ok: true,
      merged: 1,
    });

    expect(fakes.trackProductEventBestEffort).not.toHaveBeenCalled();
    expectSuggestionSurfacesRevalidated();
  });

  it('identifies accept failures so clients can move the row to Failed', async () => {
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockRejectedValue(
      new Error('apply failed'),
    );

    const result = await acceptSuggestionItemAction({ itemId: ITEM_ID });
    expect(result.error).toMatch(/^Failed to accept suggestion\. Reference: [0-9a-f]{8}\.$/);
    expect(result.error).not.toContain('apply failed');
    expect(result.failedItemIds).toEqual([ITEM_ID]);
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        surface: 'server_action',
        operation: 'accept_suggestion_item',
      }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('keeps a row visible when accept fails before the item transitions to Failed', async () => {
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockRejectedValue(
      new Error('database unavailable'),
    );
    fakes.fakeSuggestions.listSuggestions.mockResolvedValue([]);

    const result = await acceptSuggestionItemAction({ itemId: ITEM_ID });

    expect(result.error).toMatch(/^Failed to accept suggestion\. Reference: [0-9a-f]{8}\.$/);
    expect(result.failedItemIds).toBeUndefined();
    expectSuggestionSurfacesRevalidated();
  });

  it('does not report expected persisted apply failures to Sentry', async () => {
    const err = Object.assign(new Error('Invalid proposal payload'), {
      name: 'ExpectedSuggestionApplyFailure',
      code: 'TIMELINE_EXPECTED_SUGGESTION_APPLY_FAILURE',
    });
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockRejectedValue(err);

    await expect(acceptSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({
      error: err.message,
      failedItemIds: [ITEM_ID],
    });
    expect(fakes.fakeReportCaughtError).not.toHaveBeenCalled();
    expectSuggestionSurfacesRevalidated();
  });

  it('does not report missing-target object apply failures to Sentry', async () => {
    const err = Object.assign(
      new Error(
        'The target workspace object no longer exists. Reject this proposal or recreate it against a current object.',
      ),
      {
        name: 'ExpectedSuggestionApplyFailure',
        code: 'TIMELINE_EXPECTED_SUGGESTION_APPLY_FAILURE',
        cause: Object.assign(new Error('Object not found'), {
          name: 'ObjectNotFoundError',
          code: 'TIMELINE_OBJECT_NOT_FOUND',
        }),
      },
    );
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockRejectedValue(err);

    await expect(acceptSuggestionItemAction({ itemId: ITEM_ID })).resolves.toEqual({
      error: err.message,
      failedItemIds: [ITEM_ID],
    });
    expect(fakes.fakeReportCaughtError).not.toHaveBeenCalled();
    expectSuggestionSurfacesRevalidated();
  });

  it('reports raw invalid proposal payload failures that were not marked expected', async () => {
    const err = new z.ZodError([
      {
        code: 'invalid_type',
        expected: 'string',
        input: undefined,
        path: ['startAt'],
        message: 'Invalid input: expected string, received undefined',
      },
    ]);
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockRejectedValue(err);

    const result = await acceptSuggestionItemAction({ itemId: ITEM_ID });
    expect(result.error).toMatch(/^Failed to accept suggestion\. Reference: [0-9a-f]{8}\.$/);
    expect(result.error).not.toContain('startAt');
    expect(result.failedItemIds).toEqual([ITEM_ID]);
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(
      err,
      expect.objectContaining({ operation: 'accept_suggestion_item' }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('reports duplicate-key failures that were not marked expected', async () => {
    const err = Object.assign(new Error('duplicate key value violates unique constraint'), {
      code: '23505',
    });
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockRejectedValue(err);

    const result = await acceptSuggestionItemAction({ itemId: ITEM_ID });
    expect(result.error).toMatch(/^Failed to accept suggestion\. Reference: [0-9a-f]{8}\.$/);
    expect(result.error).not.toContain('duplicate key');
    expect(result.failedItemIds).toEqual([ITEM_ID]);
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(
      err,
      expect.objectContaining({ operation: 'accept_suggestion_item' }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('maps reject failures without claiming success', async () => {
    fakes.fakeSuggestions.rejectSuggestionItem.mockRejectedValue(new Error('reject failed'));

    const result = await rejectSuggestionItemAction({ itemId: ITEM_ID });
    expect(result.error).toMatch(/^Failed to reject suggestion\. Reference: [0-9a-f]{8}\.$/);
    expect(result.error).not.toContain('reject failed');
    expectSuggestionSurfacesRevalidated();
  });
});

describe('resolving a proposal that needs its reviewer', () => {
  it('saves the chosen member', async () => {
    fakes.fakeSuggestions.setProposalMember.mockResolvedValue(true);
    const input = { itemId: ITEM_ID, field: 'assignee', userId: SUGGESTION_ID };

    await expect(setProposalMemberAction(input)).resolves.toEqual({ ok: true });

    expect(fakes.fakeSuggestions.setProposalMember).toHaveBeenCalledWith(input);
    expectSuggestionSurfacesRevalidated();
  });

  it('accepts into the existing task only after the update is confirmed', async () => {
    fakes.fakeSuggestions.confirmExistingTaskUpdate.mockResolvedValueOnce(false);
    await expect(updateExistingTaskAction({ itemId: ITEM_ID })).resolves.toHaveProperty('error');
    expect(fakes.fakeSuggestions.acceptSuggestionItemWithOutcome).not.toHaveBeenCalled();

    fakes.fakeSuggestions.confirmExistingTaskUpdate.mockResolvedValueOnce(true);
    fakes.fakeSuggestions.acceptSuggestionItemWithOutcome.mockResolvedValue('merged');
    await expect(updateExistingTaskAction({ itemId: ITEM_ID })).resolves.toEqual({
      ok: true,
      merged: 1,
    });
  });
});

describe('accept-all suggestion action', () => {
  it('accepts all items and revalidates every approval-dependent surface', async () => {
    await expect(acceptAllSuggestionAction({ suggestionId: SUGGESTION_ID })).resolves.toEqual({
      ok: true,
      accepted: 2,
      merged: 0,
    });

    expect(fakes.fakeSuggestions.acceptAll).toHaveBeenCalledWith(SUGGESTION_ID);
    expect(fakes.fakeSuggestions.acceptSelected).not.toHaveBeenCalled();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      expect.objectContaining({
        decision: 'accepted',
        itemCountBucket: 'two_to_five',
        isBulk: true,
      }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('accepts bundle items through the item-scoped bulk path when ids are provided', async () => {
    const secondItemId = '44444444-4444-4444-8444-444444444444';
    fakes.fakeSuggestions.acceptSelected.mockResolvedValue({
      accepted: 1,
      merged: 0,
      failed: 1,
      failedItemIds: [secondItemId],
    });

    await expect(
      acceptAllSuggestionAction({
        suggestionId: SUGGESTION_ID,
        itemIds: [ITEM_ID, secondItemId],
      }),
    ).resolves.toEqual({
      ok: true,
      accepted: 1,
      merged: 0,
      failedItemIds: [secondItemId],
    });

    expect(fakes.fakeSuggestions.acceptSelected).toHaveBeenCalledWith({
      suggestionId: SUGGESTION_ID,
      itemIds: [ITEM_ID, secondItemId],
    });
    expect(fakes.fakeSuggestions.acceptAll).not.toHaveBeenCalled();
    expect(fakes.trackProductEventBestEffort).not.toHaveBeenCalled();
    expectSuggestionSurfacesRevalidated();
  });

  it('surfaces partial failure count and revalidates count-bearing surfaces', async () => {
    fakes.fakeSuggestions.acceptAll.mockResolvedValue({
      accepted: 1,
      merged: 3,
      failed: 2,
      failedItemIds: [ITEM_ID, '44444444-4444-4444-8444-444444444444'],
    });

    await expect(acceptAllSuggestionAction({ suggestionId: SUGGESTION_ID })).resolves.toEqual({
      ok: true,
      accepted: 1,
      merged: 3,
      failedItemIds: [ITEM_ID, '44444444-4444-4444-8444-444444444444'],
    });
    expectSuggestionSurfacesRevalidated();
  });

  it('does not emit an approval event when no item was changed', async () => {
    fakes.fakeSuggestions.acceptAll.mockResolvedValue({
      accepted: 0,
      merged: 0,
      failed: 0,
      failedItemIds: [],
    });

    await expect(acceptAllSuggestionAction({ suggestionId: SUGGESTION_ID })).resolves.toEqual({
      ok: true,
      accepted: 0,
      merged: 0,
    });

    expect(fakes.trackProductEventBestEffort).not.toHaveBeenCalled();
    expectSuggestionSurfacesRevalidated();
  });

  it('maps accept-all failures and revalidates potentially changed state', async () => {
    fakes.fakeSuggestions.acceptAll.mockRejectedValue(new Error('bundle failed'));

    const result = await acceptAllSuggestionAction({ suggestionId: SUGGESTION_ID });
    expect(result.error).toMatch(/^Failed to accept suggestion\. Reference: [0-9a-f]{8}\.$/);
    expect(result.error).not.toContain('bundle failed');
    expectSuggestionSurfacesRevalidated();
  });
});

describe('accept-visible suggestions action', () => {
  it('accepts visible suggestion groups and revalidates every approval-dependent surface', async () => {
    const secondItemId = '44444444-4444-4444-8444-444444444444';

    await expect(
      acceptVisibleSuggestionsAction({
        suggestions: [{ suggestionId: SUGGESTION_ID, itemIds: [ITEM_ID, secondItemId] }],
      }),
    ).resolves.toEqual({ ok: true, accepted: 2, merged: 0 });

    expect(fakes.fakeSuggestions.acceptSelected).toHaveBeenCalledWith({
      suggestionId: SUGGESTION_ID,
      itemIds: [ITEM_ID, secondItemId],
    });
    expect(fakes.fakeSuggestions.acceptSuggestionItemWithOutcome).not.toHaveBeenCalled();
    expect(fakes.fakeSuggestions.acceptAll).not.toHaveBeenCalled();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      expect.objectContaining({
        decision: 'accepted',
        itemCountBucket: 'two_to_five',
        isBulk: true,
      }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('surfaces total partial failure count and revalidates count-bearing surfaces', async () => {
    fakes.fakeSuggestions.acceptSelected
      .mockResolvedValueOnce({
        accepted: 1,
        merged: 2,
        failed: 1,
        failedItemIds: ['44444444-4444-4444-8444-444444444444'],
      })
      .mockResolvedValueOnce({
        accepted: 0,
        merged: 1,
        failed: 1,
        failedItemIds: ['66666666-6666-4666-8666-666666666666'],
      });

    await expect(
      acceptVisibleSuggestionsAction({
        suggestions: [
          {
            suggestionId: SUGGESTION_ID,
            itemIds: [ITEM_ID, '44444444-4444-4444-8444-444444444444'],
          },
          {
            suggestionId: '55555555-5555-4555-8555-555555555555',
            itemIds: ['66666666-6666-4666-8666-666666666666'],
          },
        ],
      }),
    ).resolves.toEqual({
      ok: true,
      accepted: 1,
      merged: 3,
      failedItemIds: [
        '44444444-4444-4444-8444-444444444444',
        '66666666-6666-4666-8666-666666666666',
      ],
    });
    expectSuggestionSurfacesRevalidated();
  });

  it('limits concurrent bundles, merges duplicate selections and continues after a failure', async () => {
    const groups = Array.from({ length: 5 }, () => ({
      suggestionId: crypto.randomUUID(),
      itemIds: [crypto.randomUUID()],
    }));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    fakes.fakeSuggestions.acceptSelected
      .mockImplementationOnce(async () => {
        await gate;
        return { accepted: 1, merged: 0, failed: 0, failedItemIds: [] };
      })
      .mockRejectedValueOnce(new Error('bundle unavailable'));

    const action = acceptVisibleSuggestionsAction({ suggestions: [...groups, groups[0]] });
    await vi.waitFor(() => {
      expect(fakes.fakeSuggestions.acceptSelected).toHaveBeenCalledTimes(4);
    });
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalled();
    release();

    await expect(action).resolves.toEqual({
      error: 'Couldn’t update 1 proposal. Try again.',
      accepted: 7,
      merged: 0,
      failedItemIds: groups[1]?.itemIds,
    });
    expect(fakes.fakeSuggestions.acceptSelected).toHaveBeenCalledTimes(5);
    expect(fakes.fakeSuggestions.acceptSelected).toHaveBeenCalledWith(groups[4]);
    expectSuggestionSurfacesRevalidated();
  });
});

describe('reject-visible suggestions action', () => {
  it('classifies reject-all-visible as bulk even when only one item is actionable', async () => {
    await expect(
      rejectVisibleSuggestionsAction({
        suggestions: [{ suggestionId: SUGGESTION_ID, itemIds: [ITEM_ID] }],
      }),
    ).resolves.toEqual({ ok: true });

    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      expect.objectContaining({ decision: 'rejected', itemCountBucket: 'one', isBulk: true }),
    );
  });

  it('rejects visible suggestion groups and revalidates every approval-dependent surface', async () => {
    const secondItemId = '44444444-4444-4444-8444-444444444444';

    await expect(
      rejectVisibleSuggestionsAction({
        suggestions: [{ suggestionId: SUGGESTION_ID, itemIds: [ITEM_ID, secondItemId] }],
      }),
    ).resolves.toEqual({ ok: true });

    expect(fakes.fakeSuggestions.rejectSuggestionItem).toHaveBeenCalledWith(ITEM_ID);
    expect(fakes.fakeSuggestions.rejectSuggestionItem).toHaveBeenCalledWith(secondItemId);
    expect(fakes.fakeSuggestions.acceptSuggestionItemWithOutcome).not.toHaveBeenCalled();
    expect(fakes.fakeSuggestions.acceptAll).not.toHaveBeenCalled();
    expect(fakes.fakeSuggestions.acceptSelected).not.toHaveBeenCalled();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      ANALYTICS_ACTOR,
      'approval_decision_submitted',
      expect.objectContaining({
        decision: 'rejected',
        itemCountBucket: 'two_to_five',
        isBulk: true,
      }),
    );
    expectSuggestionSurfacesRevalidated();
  });

  it('surfaces total reject failures and revalidates count-bearing surfaces', async () => {
    fakes.fakeSuggestions.rejectSuggestionItem.mockResolvedValueOnce(true).mockResolvedValue(false);

    await expect(
      rejectVisibleSuggestionsAction({
        suggestions: [
          {
            suggestionId: SUGGESTION_ID,
            itemIds: [ITEM_ID, '44444444-4444-4444-8444-444444444444'],
          },
          {
            suggestionId: '55555555-5555-4555-8555-555555555555',
            itemIds: ['66666666-6666-4666-8666-666666666666'],
          },
        ],
      }),
    ).resolves.toEqual({
      error: '2 item(s) failed to reject',
      failedItemIds: [
        '44444444-4444-4444-8444-444444444444',
        '66666666-6666-4666-8666-666666666666',
      ],
    });
    expectSuggestionSurfacesRevalidated();
  });

  it('rejects visible items in order before revalidating', async () => {
    const secondItemId = '44444444-4444-4444-8444-444444444444';
    let resolveFirst!: (result: boolean) => void;
    const firstRejection = new Promise<boolean>((resolve) => {
      resolveFirst = resolve;
    });
    fakes.fakeSuggestions.rejectSuggestionItem
      .mockReturnValueOnce(firstRejection)
      .mockResolvedValueOnce(true);

    const action = rejectVisibleSuggestionsAction({
      suggestions: [{ suggestionId: SUGGESTION_ID, itemIds: [ITEM_ID, secondItemId] }],
    });

    await vi.waitFor(() => {
      expect(fakes.fakeSuggestions.rejectSuggestionItem).toHaveBeenCalledTimes(1);
    });
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalled();

    resolveFirst(true);
    await expect(action).resolves.toEqual({ ok: true });

    expect(fakes.fakeSuggestions.rejectSuggestionItem).toHaveBeenNthCalledWith(2, secondItemId);
    expectSuggestionSurfacesRevalidated();
  });

  it('maps reject-visible failures and revalidates potentially changed state', async () => {
    fakes.fakeSuggestions.rejectSuggestionItem.mockRejectedValue(new Error('reject failed'));

    const result = await rejectVisibleSuggestionsAction({
      suggestions: [{ suggestionId: SUGGESTION_ID, itemIds: [ITEM_ID] }],
    });
    expect(result.error).toMatch(/^Failed to reject suggestions\. Reference: [0-9a-f]{8}\.$/);
    expect(result.error).not.toContain('reject failed');
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({ operation: 'reject_visible_suggestions' }),
    );
    expectSuggestionSurfacesRevalidated();
  });
});
