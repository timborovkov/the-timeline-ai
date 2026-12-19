import { OBJECT_TYPES } from '@timeline/shared/objects/types';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
/**
 * Server-action tests for object actions. The shared object scope owns the
 * real database behavior; these tests pin the action boundary: validation,
 * auth/scope failure, friendly errors, action-to-scope payloads, and
 * revalidation paths the UI depends on after mutations.
 */

const fakes = vi.hoisted(() => ({
  fakeResolveScope: vi.fn(),
  fakeRevalidatePath: vi.fn(),
  fakeReportCaughtError: vi.fn(),
  fakeTransaction: vi.fn(),
  fakeTx: { kind: 'tx' },
  fakeWithTeam: vi.fn(),
  fakeCheckRateLimit: vi.fn(),
  fakeGetEnv: vi.fn(),
  trackProductEventBestEffort: vi.fn(),
  fakeObjects: {
    createObject: vi.fn(),
    getObject: vi.fn(),
    updateObject: vi.fn(),
    archiveObject: vi.fn(),
    unarchiveObject: vi.fn(),
    pinObject: vi.fn(),
    unpinObject: vi.fn(),
    mergeObjects: vi.fn(),
    addRelationship: vi.fn(),
    removeRelationship: vi.fn(),
    setTaskCategory: vi.fn(),
    undoTaskCategoryChange: vi.fn(),
    resetTaskCategoryToAutomatic: vi.fn(),
    retryTaskCategory: vi.fn(),
    setTaskProject: vi.fn(),
    createNote: vi.fn(),
    updateNote: vi.fn(),
    deleteNote: vi.fn(),
    enqueueObjectSummaryRefresh: vi.fn(),
    listObjects: vi.fn(),
    withCompletionTimes: (rows: unknown[]) => Promise.resolve(rows),
    countObjects: vi.fn(),
    getTaskCategoryFilterRefreshState: vi.fn(),
    searchObjects: vi.fn(),
    markNotificationRead: vi.fn(),
    markAllNotificationsRead: vi.fn(),
    acceptObjectChange: vi.fn(),
    rejectObjectChange: vi.fn(),
  },
  fakeSuggestions: {
    acceptObjectMergeSuggestionItem: vi.fn(),
    reconcileCanonicalChange: vi.fn(),
    reconcileObjectMerge: vi.fn(),
  },
  fakeBoards: {
    getTaskCategoryFilterRefreshState: vi.fn(),
  },
  fakePins: {
    pin: vi.fn(),
    unpin: vi.fn(),
    isPinnedMany: vi.fn(),
  },
  fakeCalendar: {
    getCalendarSettings: vi.fn(),
  },
  fakeTransactionObjects: {
    archiveObject: vi.fn(),
  },
  fakeEnqueueSuggestionJob: vi.fn(),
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
  import.meta.resolve('@/lib/db'),
  () => ({ db: { transaction: fakes.fakeTransaction } }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({ withTeam: fakes.fakeWithTeam }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/queue'),
  () => ({
    enqueueSuggestionJob: fakes.fakeEnqueueSuggestionJob,
  }),
  () => import('@timeline/shared/queue'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/rate-limit'),
  () => ({
    RATE_LIMITS: { search: { capacity: 30, refillPerSec: 0.5 } },
    checkRateLimit: fakes.fakeCheckRateLimit,
    rateLimitKey: (...parts: string[]) => parts.join(':'),
  }),
  () => import('@timeline/shared/rate-limit'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/env'),
  () => ({ getEnv: fakes.fakeGetEnv }),
  () => import('@timeline/shared/env'),
);

const {
  acceptObjectChangeAction,
  addRelationshipAction,
  archiveObjectAction,
  bulkArchiveObjectsAction,
  createNoteAction,
  createObjectAction,
  deleteNoteAction,
  generateObjectSummaryAction,
  loadTaskCategoryFilterStateAction,
  loadTaskRowsAction,
  loadObjectRowsAction,
  markAllNotificationsReadAction,
  markNotificationReadAction,
  mergeObjectsAction,
  pinObjectAction,
  rejectObjectChangeAction,
  removeRelationshipAction,
  repairObjectMemoryAction,
  resetTaskCategoryAction,
  retryTaskCategoryAction,
  searchAddableObjectsAction,
  searchObjectsAction,
  setTaskCategoryAction,
  undoTaskCategoryChangeAction,
  setTaskProjectAction,
  updateNoteAction,
  updateObjectAction,
  unarchiveObjectAction,
  unpinObjectAction,
} = await import('@/app/actions/objects');
const { expectPublicActionErrorReport } = await import('@/test/public-error');

const USER_ID = '22222222-2222-4222-8222-222222222222';
const OBJECT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_OBJECT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const NOTE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const CHANGE_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function workFilters(overrides: Record<string, string> = {}) {
  return {
    q: '',
    type: '',
    status: '',
    category: '',
    project: '',
    stage: '',
    owner: '',
    assignee: '',
    responsible: '',
    lane: '',
    priority: '',
    due: '',
    dueFrom: '',
    dueTo: '',
    createdFrom: '',
    createdTo: '',
    updatedFrom: '',
    updatedTo: '',
    ...overrides,
  };
}

function expectCanonicalReconciliation(input: Record<string, unknown>): void {
  expect(fakes.fakeSuggestions.reconcileCanonicalChange).toHaveBeenCalledWith(input);
}

function expectApprovalsRevalidated(): void {
  expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/approvals');
}

function expectWorkRevalidated(): void {
  expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/work');
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.fakeGetEnv.mockReturnValue({ TASK_CATEGORY_UI_ENABLED: true });
  fakes.fakeTransaction.mockImplementation(async (callback: (tx: unknown) => Promise<unknown>) =>
    callback(fakes.fakeTx),
  );
  fakes.fakeWithTeam.mockReturnValue({
    objects: fakes.fakeTransactionObjects,
  });
  fakes.fakeResolveScope.mockResolvedValue({
    ok: true,
    scope: {
      objects: fakes.fakeObjects,
      suggestions: fakes.fakeSuggestions,
      boards: fakes.fakeBoards,
      pins: fakes.fakePins,
      calendar: fakes.fakeCalendar,
    },
    userId: USER_ID,
    teamId: '11111111-1111-4111-8111-111111111111',
  });
  fakes.fakeObjects.createObject.mockResolvedValue({ id: OBJECT_ID });
  fakes.fakeCalendar.getCalendarSettings.mockResolvedValue({ defaultTimezone: 'UTC' });
  fakes.fakeObjects.getObject.mockResolvedValue({ id: OBJECT_ID, archivedAt: null });
  fakes.fakeObjects.updateObject.mockResolvedValue({
    object: { id: OBJECT_ID, type: 'task' },
    changedFields: ['status', 'dueAt'],
  });
  fakes.fakeObjects.archiveObject.mockResolvedValue({
    id: OBJECT_ID,
    type: 'task',
    changedFields: ['archivedAt'],
  });
  fakes.fakeObjects.unarchiveObject.mockResolvedValue({
    id: OBJECT_ID,
    type: 'task',
    changedFields: ['archivedAt'],
  });
  fakes.fakePins.pin.mockResolvedValue({ pinId: 'pin-1', title: 'Current Object' });
  fakes.fakePins.unpin.mockResolvedValue(true);
  fakes.fakePins.isPinnedMany.mockResolvedValue({});
  fakes.fakeObjects.setTaskProject.mockResolvedValue({
    changed: true,
    project: null,
    touchedIds: [OBJECT_ID],
  });
  fakes.fakeObjects.setTaskCategory.mockResolvedValue({
    object: { id: OBJECT_ID },
    changeId: CHANGE_ID,
  });
  fakes.fakeObjects.undoTaskCategoryChange.mockResolvedValue({
    id: OBJECT_ID,
    taskCategoryMode: 'automatic',
  });
  fakes.fakeObjects.mergeObjects.mockResolvedValue({
    survivor: { id: OBJECT_ID },
    mergedIds: [OTHER_OBJECT_ID],
  });
  fakes.fakeObjects.addRelationship.mockResolvedValue({
    id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
  });
  fakes.fakeObjects.removeRelationship.mockResolvedValue({
    removed: true,
    touchedIds: [OBJECT_ID, OTHER_OBJECT_ID],
  });
  fakes.fakeObjects.createNote.mockResolvedValue({ id: NOTE_ID });
  fakes.fakeObjects.updateNote.mockResolvedValue(true);
  fakes.fakeObjects.deleteNote.mockResolvedValue(true);
  fakes.fakeObjects.enqueueObjectSummaryRefresh.mockResolvedValue({
    enqueued: true,
    jobId: 'summary-job',
    canGenerate: true,
    reason: null,
  });
  fakes.fakeObjects.listObjects.mockResolvedValue([
    {
      id: OBJECT_ID,
      canonicalName: 'Current Object',
      type: 'project',
      status: 'open',
      stage: null,
      priority: null,
      ownerUserId: null,
      assigneeUserId: null,
      dueAt: null,
      agentSuggested: false,
      taskCategory: null,
      taskCategoryMode: null,
      taskCategorySource: null,
      taskCategoryStatus: null,
      taskCategoryUpdatedAt: null,
      archivedAt: null,
      aliases: [],
      metadata: {},
      updatedAt: new Date('2026-06-01T10:00:00.000Z'),
      createdAt: new Date('2026-06-01T10:00:00.000Z'),
    },
    {
      id: OTHER_OBJECT_ID,
      canonicalName: 'Other Object',
      type: 'company',
      status: 'open',
      stage: null,
      priority: null,
      ownerUserId: null,
      assigneeUserId: null,
      dueAt: null,
      agentSuggested: false,
      taskCategory: null,
      taskCategoryMode: null,
      taskCategorySource: null,
      taskCategoryStatus: null,
      taskCategoryUpdatedAt: null,
      archivedAt: null,
      aliases: [],
      metadata: {},
      updatedAt: new Date('2026-05-01T10:00:00.000Z'),
      createdAt: new Date('2026-05-01T10:00:00.000Z'),
    },
  ]);
  fakes.fakeObjects.countObjects.mockResolvedValue(2);
  fakes.fakeObjects.getTaskCategoryFilterRefreshState.mockResolvedValue({
    token: 'engineering:4',
    changed: false,
    pending: true,
  });
  fakes.fakeBoards.getTaskCategoryFilterRefreshState.mockResolvedValue({
    token: 'design:9',
    changed: true,
    pending: false,
  });
  fakes.fakeObjects.searchObjects.mockResolvedValue([
    { id: OBJECT_ID, canonicalName: 'Current Object', type: 'project' },
    { id: OTHER_OBJECT_ID, canonicalName: 'Acme Corporation', type: 'company' },
  ]);
  fakes.fakeCheckRateLimit.mockResolvedValue({ ok: true, retryAfterMs: 0 });
  fakes.fakeObjects.markNotificationRead.mockResolvedValue(true);
  fakes.fakeObjects.markAllNotificationsRead.mockResolvedValue(undefined);
  fakes.fakeObjects.acceptObjectChange.mockResolvedValue(true);
  fakes.fakeObjects.rejectObjectChange.mockResolvedValue(true);
  fakes.fakeSuggestions.acceptObjectMergeSuggestionItem.mockResolvedValue({
    survivorId: OBJECT_ID,
  });
  fakes.fakeSuggestions.reconcileCanonicalChange.mockResolvedValue(1);
  fakes.fakeSuggestions.reconcileObjectMerge.mockResolvedValue(1);
  fakes.fakeTransactionObjects.archiveObject.mockImplementation((id: string) =>
    Promise.resolve({
      id,
      type: id === OBJECT_ID ? 'task' : 'person',
      changedFields: ['archivedAt'],
    }),
  );
  fakes.fakeEnqueueSuggestionJob.mockResolvedValue({ enqueued: true, jobId: 'cleanup-job' });
});

describe('searchObjectsAction', () => {
  it('uses indexed object search for non-empty queries and excludes the current object', async () => {
    await expect(
      searchObjectsAction({ query: 'acme company', exclude: OBJECT_ID }),
    ).resolves.toEqual({
      results: [{ id: OTHER_OBJECT_ID, canonicalName: 'Acme Corporation', type: 'company' }],
    });

    expect(fakes.fakeObjects.searchObjects).toHaveBeenCalledWith({
      query: 'acme company',
      archived: false,
      limit: 13,
    });
    expect(fakes.fakeObjects.listObjects).not.toHaveBeenCalled();
  });

  it('lists recent active objects for empty queries', async () => {
    await expect(searchObjectsAction({ query: '' })).resolves.toEqual({
      results: [
        { id: OBJECT_ID, canonicalName: 'Current Object', type: 'project' },
        { id: OTHER_OBJECT_ID, canonicalName: 'Other Object', type: 'company' },
      ],
    });

    expect(fakes.fakeObjects.listObjects).toHaveBeenCalledWith({ archived: false, limit: 13 });
    expect(fakes.fakeObjects.searchObjects).not.toHaveBeenCalled();
  });

  it('returns no results when object search is rate limited', async () => {
    fakes.fakeCheckRateLimit.mockResolvedValue({ ok: false, retryAfterMs: 2500 });

    await expect(searchObjectsAction({ query: 'acme' })).resolves.toEqual({ results: [] });

    expect(fakes.fakeObjects.searchObjects).not.toHaveBeenCalled();
    expect(fakes.fakeObjects.listObjects).not.toHaveBeenCalled();
  });
});

describe('searchAddableObjectsAction', () => {
  it('lists a type window so board add-item can find people and companies', async () => {
    await expect(searchAddableObjectsAction({ query: '', type: 'person' })).resolves.toEqual({
      results: [
        expect.objectContaining({ id: OBJECT_ID, type: 'project' }),
        expect.objectContaining({ id: OTHER_OBJECT_ID, type: 'company' }),
      ],
    });

    expect(fakes.fakeObjects.listObjects).toHaveBeenCalledWith({
      type: 'person',
      archived: false,
      limit: 81,
    });
    expect(fakes.fakeObjects.searchObjects).not.toHaveBeenCalled();
  });

  it('searches indexed objects of a selected type', async () => {
    await expect(
      searchAddableObjectsAction({ query: 'ada buyer', type: 'person' }),
    ).resolves.toEqual({
      results: [
        { id: OBJECT_ID, canonicalName: 'Current Object', type: 'project' },
        { id: OTHER_OBJECT_ID, canonicalName: 'Acme Corporation', type: 'company' },
      ],
    });

    expect(fakes.fakeObjects.searchObjects).toHaveBeenCalledWith({
      query: 'ada buyer',
      type: 'person',
      archived: false,
      limit: 81,
    });
    expect(fakes.fakeObjects.listObjects).not.toHaveBeenCalled();
  });

  it('returns no addable objects when search is rate limited', async () => {
    fakes.fakeCheckRateLimit.mockResolvedValue({ ok: false, retryAfterMs: 2500 });

    await expect(searchAddableObjectsAction({ query: 'acme', type: 'company' })).resolves.toEqual({
      results: [],
    });

    expect(fakes.fakeObjects.searchObjects).not.toHaveBeenCalled();
    expect(fakes.fakeObjects.listObjects).not.toHaveBeenCalled();
  });
});

describe('loadTaskRowsAction', () => {
  it('loads a cursor-paginated task window', async () => {
    const result = await loadTaskRowsAction({ cursor: 'older' });

    expect(result.nextCursor).toBeNull();
    expect(result.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: OBJECT_ID, canonicalName: 'Current Object' }),
      ]),
    );

    expect(fakes.fakeObjects.listObjects).toHaveBeenCalledWith({
      type: 'task',
      archived: false,
      order: 'active',
      limit: 81,
      cursor: 'older',
    });
  });

  it('does not hit object scope when task loading is rate limited', async () => {
    fakes.fakeCheckRateLimit.mockResolvedValue({ ok: false, retryAfterMs: 2500 });

    await expect(loadTaskRowsAction({ cursor: null })).resolves.toEqual({
      rows: [],
      nextCursor: null,
      error: 'Too many task loads. Try again shortly.',
    });

    expect(fakes.fakeObjects.listObjects).not.toHaveBeenCalled();
  });

  it('ignores category filters while the category UI rollout is disabled', async () => {
    fakes.fakeGetEnv.mockReturnValue({ TASK_CATEGORY_UI_ENABLED: false });

    await loadTaskRowsAction({
      cursor: 'older',
      filters: { category: 'engineering', status: 'todo' },
    });

    expect(fakes.fakeObjects.listObjects).toHaveBeenCalledWith({
      type: 'task',
      status: ['todo'],
      archived: false,
      order: 'active',
      limit: 81,
      cursor: 'older',
    });
  });
});

describe('loadObjectRowsAction', () => {
  it('loads a cursor-paginated object window', async () => {
    const result = await loadObjectRowsAction({ cursor: 'older', filters: { type: 'task' } });

    expect(result.nextCursor).toBeNull();
    expect(result.rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: OBJECT_ID, canonicalName: 'Current Object' }),
      ]),
    );

    expect(fakes.fakeObjects.listObjects).toHaveBeenCalledWith({
      type: 'task',
      archived: false,
      order: 'active',
      limit: 49,
      cursor: 'older',
    });
  });

  it('continues across object types with the same filters as the landing page', async () => {
    await loadObjectRowsAction({ cursor: 'older', filters: { status: 'open' } });

    expect(fakes.fakeObjects.listObjects).toHaveBeenCalledWith({
      type: [...OBJECT_TYPES],
      status: ['open'],
      archived: false,
      order: 'active',
      limit: 49,
      cursor: 'older',
    });
  });
});

describe('loadTaskCategoryFilterStateAction', () => {
  it('checks all matching tasks without applying the selected category', async () => {
    const baselineToken = 'engineering:3';

    await expect(
      loadTaskCategoryFilterStateAction({
        surface: 'objects',
        baselineToken,
        filters: workFilters({
          category: 'engineering',
          project: OBJECT_ID,
          status: 'open',
        }),
      }),
    ).resolves.toEqual({
      state: { token: 'engineering:4', changed: false, pending: true },
    });

    expect(fakes.fakeObjects.getTaskCategoryFilterRefreshState).toHaveBeenCalledWith(
      {
        type: 'task',
        status: ['open'],
        primaryProjectId: [OBJECT_ID],
        archived: false,
      },
      ['engineering'],
      baselineToken,
    );
  });

  it('preserves board filters while checking category changes', async () => {
    const baselineToken = 'design:8';

    await expect(
      loadTaskCategoryFilterStateAction({
        surface: 'board',
        boardId: OBJECT_ID,
        baselineToken,
        filters: workFilters({
          category: 'design',
          lane: OTHER_OBJECT_ID,
          responsible: USER_ID,
        }),
      }),
    ).resolves.toEqual({ state: { token: 'design:9', changed: true, pending: false } });

    expect(fakes.fakeBoards.getTaskCategoryFilterRefreshState).toHaveBeenCalledWith(
      OBJECT_ID,
      {
        laneId: OTHER_OBJECT_ID,
        responsibleUserId: USER_ID,
        object: { archived: false },
      },
      ['design'],
      baselineToken,
    );
  });

  it('rejects a board request without a board id before resolving scope', async () => {
    await expect(
      loadTaskCategoryFilterStateAction({
        surface: 'board',
        baselineToken: 'design:8',
        filters: workFilters({ category: 'design' }),
      }),
    ).resolves.toEqual({ error: 'Invalid task category filter state' });

    expect(fakes.fakeResolveScope).not.toHaveBeenCalled();
  });
});

describe('object action validation and scope', () => {
  it('rejects malformed create input before resolving scope', async () => {
    const result = await createObjectAction({ type: 'task', canonicalName: '   ' });

    expect(result.error).toBeTruthy();
    expect(fakes.fakeResolveScope).not.toHaveBeenCalled();
    expect(fakes.fakeObjects.createObject).not.toHaveBeenCalled();
  });

  it('returns scope errors without touching object scope', async () => {
    fakes.fakeResolveScope.mockResolvedValue({ ok: false, error: 'No active team' });

    await expect(createObjectAction({ type: 'task', canonicalName: 'Follow up' })).resolves.toEqual(
      {
        error: 'No active team',
      },
    );
    expect(fakes.fakeObjects.createObject).not.toHaveBeenCalled();
  });
});

describe('object CRUD actions', () => {
  it('creates an object with normalized optional fields and revalidates the index', async () => {
    const result = await createObjectAction({
      type: 'task',
      canonicalName: 'Follow up',
      dueAt: '2026-06-03T10:00:00.000Z',
    });

    expect(result).toEqual({ ok: true, id: OBJECT_ID });
    expect(fakes.fakeObjects.createObject).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'task',
        canonicalName: 'Follow up',
        ownerUserId: null,
        assigneeUserId: null,
        dueAt: new Date('2026-06-03T10:00:00.000Z'),
        parentObjectId: null,
        actor: { kind: 'user', userId: USER_ID },
      }),
    );
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/objects');
    expectWorkRevalidated();
  });

  it('maps duplicate-key errors to a friendly create error', async () => {
    fakes.fakeObjects.createObject.mockRejectedValue({ code: '23505' });

    await expect(createObjectAction({ type: 'task', canonicalName: 'Follow up' })).resolves.toEqual(
      {
        error: 'An object with that name already exists.',
      },
    );
    expect(fakes.fakeReportCaughtError).not.toHaveBeenCalled();
  });

  it('reports unmapped object failures before returning the action error', async () => {
    const err = new Error('database down');
    fakes.fakeObjects.createObject.mockRejectedValue(err);

    const result = await createObjectAction({ type: 'task', canonicalName: 'Follow up' });
    expect(result.error).toMatch(/^Failed to create object Reference: [0-9a-f]{8}\.$/);
    expectPublicActionErrorReport(fakes.fakeReportCaughtError, err, 'failed_to_create_object');
  });

  it('updates object fields and revalidates object, board, and task surfaces', async () => {
    const result = await updateObjectAction({
      id: OBJECT_ID,
      status: 'doing',
      dueAt: null,
    });

    expect(result).toEqual({ ok: true, id: OBJECT_ID });
    expect(fakes.fakeObjects.updateObject).toHaveBeenCalledWith(
      OBJECT_ID,
      { status: 'doing', dueAt: null },
      { kind: 'user', userId: USER_ID },
    );
    expectCanonicalReconciliation({
      targetKind: 'task',
      targetId: OBJECT_ID,
      operation: 'update',
      patch: { status: true, dueAt: true },
      reason: 'A teammate updated this object directly.',
    });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/objects');
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
    expectWorkRevalidated();
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/boards', 'layout');
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/tasks');
    expectApprovalsRevalidated();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      { kind: 'user', userId: USER_ID, teamId: '11111111-1111-4111-8111-111111111111' },
      'object_action_completed',
      { action: 'update' },
    );
  });

  it('does not emit an object update event when canonical state is unchanged', async () => {
    fakes.fakeObjects.updateObject.mockResolvedValueOnce({
      object: { id: OBJECT_ID, type: 'task' },
      changedFields: [],
    });

    await expect(updateObjectAction({ id: OBJECT_ID, status: 'doing' })).resolves.toEqual({
      ok: true,
      id: OBJECT_ID,
    });

    expect(fakes.trackProductEventBestEffort).not.toHaveBeenCalled();
  });

  it('reports manual summary requests that are already queued', async () => {
    fakes.fakeObjects.enqueueObjectSummaryRefresh.mockResolvedValueOnce({
      enqueued: false,
      jobId: 'summary-job',
      canGenerate: true,
      reason: null,
    });

    await expect(generateObjectSummaryAction({ entityId: OBJECT_ID })).resolves.toEqual({
      error: 'Summary generation is already queued',
    });
    expect(fakes.fakeObjects.enqueueObjectSummaryRefresh).toHaveBeenCalledWith(OBJECT_ID, {
      trigger: 'manual',
    });
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
  });

  it('reports missing objects distinctly when manual summary generation cannot load the object', async () => {
    fakes.fakeObjects.enqueueObjectSummaryRefresh.mockResolvedValueOnce({
      enqueued: false,
      jobId: null,
      canGenerate: false,
      reason: 'not_found',
    });

    await expect(generateObjectSummaryAction({ entityId: OBJECT_ID })).resolves.toEqual({
      error: 'Object not found',
    });
    expect(fakes.fakeObjects.enqueueObjectSummaryRefresh).toHaveBeenCalledWith(OBJECT_ID, {
      trigger: 'manual',
    });
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
  });

  it('returns success when post-update reconciliation fails after the object was saved', async () => {
    const err = new Error('reconcile down');
    fakes.fakeSuggestions.reconcileCanonicalChange.mockRejectedValueOnce(err);

    await expect(updateObjectAction({ id: OBJECT_ID, status: 'doing' })).resolves.toEqual({
      ok: true,
      id: OBJECT_ID,
    });

    expect(fakes.fakeObjects.updateObject).toHaveBeenCalled();
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(err, {
      surface: 'server_action',
      operation: 'reconcile_object_update_after_update',
    });
    expectApprovalsRevalidated();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      { kind: 'user', userId: USER_ID, teamId: '11111111-1111-4111-8111-111111111111' },
      'object_action_completed',
      { action: 'update' },
    );
  });

  it('archives an object and refreshes surfaces that hide archived rows', async () => {
    await expect(archiveObjectAction({ id: OBJECT_ID })).resolves.toEqual({ ok: true });

    expect(fakes.fakeObjects.archiveObject).toHaveBeenCalledWith(OBJECT_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expectCanonicalReconciliation({
      targetKind: 'task',
      targetId: OBJECT_ID,
      operation: 'archive_or_cancel',
      reason: 'A teammate archived this object directly.',
    });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/boards', 'layout');
    expectWorkRevalidated();
    expectApprovalsRevalidated();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      { kind: 'user', userId: USER_ID, teamId: '11111111-1111-4111-8111-111111111111' },
      'object_action_completed',
      { action: 'archive' },
    );
  });

  it('unarchives an object and refreshes the same surfaces as an update', async () => {
    await expect(unarchiveObjectAction({ id: OBJECT_ID })).resolves.toEqual({ ok: true });

    expect(fakes.fakeObjects.unarchiveObject).toHaveBeenCalledWith(OBJECT_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expectCanonicalReconciliation({
      targetKind: 'task',
      targetId: OBJECT_ID,
      operation: 'update',
      patch: { archivedAt: true },
      reason: 'A teammate updated this object directly.',
    });
    expectWorkRevalidated();
    expectApprovalsRevalidated();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      { kind: 'user', userId: USER_ID, teamId: '11111111-1111-4111-8111-111111111111' },
      'object_action_completed',
      { action: 'unarchive' },
    );
  });

  it('does not emit an unarchive event when the object is already active', async () => {
    fakes.fakeObjects.unarchiveObject.mockResolvedValueOnce({
      id: OBJECT_ID,
      type: 'task',
      changedFields: [],
    });

    await expect(unarchiveObjectAction({ id: OBJECT_ID })).resolves.toEqual({ ok: true });

    expect(fakes.trackProductEventBestEffort).not.toHaveBeenCalled();
  });

  it('pins and unpins objects and refreshes Home plus object detail', async () => {
    await expect(pinObjectAction({ id: OBJECT_ID })).resolves.toEqual({ ok: true });
    await expect(unpinObjectAction({ id: OBJECT_ID })).resolves.toEqual({ ok: true });

    expect(fakes.fakePins.pin).toHaveBeenCalledWith({ kind: 'object', key: OBJECT_ID });
    expect(fakes.fakePins.unpin).toHaveBeenCalledWith({ kind: 'object', key: OBJECT_ID });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app');
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
  });

  it('does not report a missing object as pinned', async () => {
    fakes.fakePins.pin.mockRejectedValueOnce(new Error('Object not found'));

    const result = await pinObjectAction({ id: OBJECT_ID });
    expect(result.error).toContain('Failed to pin object');
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalled();
  });

  it('returns success when post-archive reconciliation fails after the object was archived', async () => {
    const err = new Error('reconcile down');
    fakes.fakeSuggestions.reconcileCanonicalChange.mockRejectedValueOnce(err);

    await expect(archiveObjectAction({ id: OBJECT_ID })).resolves.toEqual({ ok: true });

    expect(fakes.fakeObjects.archiveObject).toHaveBeenCalledWith(OBJECT_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(err, {
      surface: 'server_action',
      operation: 'reconcile_object_archive_after_archive',
    });
    expectApprovalsRevalidated();
  });

  it('does not supersede approvals when archiving is a no-op', async () => {
    fakes.fakeObjects.archiveObject.mockResolvedValueOnce({
      id: OBJECT_ID,
      type: 'task',
      changedFields: [],
    });

    await expect(archiveObjectAction({ id: OBJECT_ID })).resolves.toEqual({ ok: true });

    expect(fakes.fakeSuggestions.reconcileCanonicalChange).not.toHaveBeenCalled();
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/boards', 'layout');
    expectWorkRevalidated();
    expectApprovalsRevalidated();
    expect(fakes.trackProductEventBestEffort).not.toHaveBeenCalled();
  });

  it('bulk archives selected objects and refreshes cleanup surfaces', async () => {
    await expect(bulkArchiveObjectsAction({ ids: [OBJECT_ID, OTHER_OBJECT_ID] })).resolves.toEqual({
      ok: true,
    });

    expect(fakes.fakeTransaction).toHaveBeenCalledTimes(1);
    expect(fakes.fakeWithTeam).toHaveBeenCalledWith(
      fakes.fakeTx,
      '11111111-1111-4111-8111-111111111111',
      USER_ID,
    );
    expect(fakes.fakeTransactionObjects.archiveObject).toHaveBeenCalledTimes(2);
    expect(fakes.fakeTransactionObjects.archiveObject).toHaveBeenCalledWith(OBJECT_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeSuggestions.reconcileCanonicalChange).toHaveBeenCalledTimes(2);
    expect(fakes.fakeSuggestions.reconcileCanonicalChange).toHaveBeenNthCalledWith(1, {
      targetKind: 'task',
      targetId: OBJECT_ID,
      operation: 'archive_or_cancel',
      reason: 'A teammate archived this object directly.',
    });
    expect(fakes.fakeSuggestions.reconcileCanonicalChange).toHaveBeenNthCalledWith(2, {
      targetKind: 'object',
      targetId: OTHER_OBJECT_ID,
      operation: 'archive_or_cancel',
      reason: 'A teammate archived this object directly.',
    });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/objects');
    expectWorkRevalidated();
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/tasks');
    expectApprovalsRevalidated();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      { kind: 'user', userId: USER_ID, teamId: '11111111-1111-4111-8111-111111111111' },
      'object_action_completed',
      { action: 'bulk_archive' },
    );
  });

  it('returns success when one bulk post-archive reconciliation fails after archive commits', async () => {
    const err = new Error('reconcile down');
    fakes.fakeSuggestions.reconcileCanonicalChange.mockRejectedValueOnce(err);

    await expect(bulkArchiveObjectsAction({ ids: [OBJECT_ID, OTHER_OBJECT_ID] })).resolves.toEqual({
      ok: true,
    });

    expect(fakes.fakeTransactionObjects.archiveObject).toHaveBeenCalledTimes(2);
    expect(fakes.fakeSuggestions.reconcileCanonicalChange).toHaveBeenCalledTimes(2);
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(err, {
      surface: 'server_action',
      operation: 'reconcile_object_archive_after_bulk_archive',
    });
    expectApprovalsRevalidated();
  });

  it('skips reconciliation for already-archived objects in bulk archive', async () => {
    fakes.fakeTransactionObjects.archiveObject.mockImplementation((id: string) =>
      Promise.resolve({
        id,
        type: id === OBJECT_ID ? 'task' : 'person',
        changedFields: id === OBJECT_ID ? [] : ['archivedAt'],
      }),
    );

    await expect(bulkArchiveObjectsAction({ ids: [OBJECT_ID, OTHER_OBJECT_ID] })).resolves.toEqual({
      ok: true,
    });

    expect(fakes.fakeSuggestions.reconcileCanonicalChange).toHaveBeenCalledTimes(1);
    expect(fakes.fakeSuggestions.reconcileCanonicalChange).toHaveBeenCalledWith({
      targetKind: 'object',
      targetId: OTHER_OBJECT_ID,
      operation: 'archive_or_cancel',
      reason: 'A teammate archived this object directly.',
    });
    expectApprovalsRevalidated();
  });

  it('does not refresh cleanup surfaces when bulk archive transaction fails', async () => {
    const err = new Error('archive failed');
    fakes.fakeTransactionObjects.archiveObject.mockRejectedValueOnce(err);

    const result = await bulkArchiveObjectsAction({ ids: [OBJECT_ID, OTHER_OBJECT_ID] });
    expect(result.error).toMatch(/^Failed to archive selected objects Reference: [0-9a-f]{8}\.$/);

    expect(fakes.fakeTransaction).toHaveBeenCalledTimes(1);
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalledWith('/app/objects');
  });

  it('merges selected objects with a survivor and refreshes old and new object pages', async () => {
    await expect(
      mergeObjectsAction({ survivorId: OBJECT_ID, mergedIds: [OTHER_OBJECT_ID] }),
    ).resolves.toEqual({ ok: true, id: OBJECT_ID });

    expect(fakes.fakeObjects.mergeObjects).toHaveBeenCalledWith({
      survivorId: OBJECT_ID,
      mergedIds: [OTHER_OBJECT_ID],
      actor: { kind: 'user', userId: USER_ID },
    });
    expect(fakes.fakeSuggestions.reconcileObjectMerge).toHaveBeenCalledWith({
      survivorId: OBJECT_ID,
      mergedIds: [OTHER_OBJECT_ID],
      reason: 'A teammate merged these objects directly.',
    });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OTHER_OBJECT_ID}`);
    expectWorkRevalidated();
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/boards', 'layout');
  });

  it('accepts merge suggestions through the merge preview action', async () => {
    const suggestionItemId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

    await expect(
      mergeObjectsAction({ survivorId: OBJECT_ID, mergedIds: [OTHER_OBJECT_ID], suggestionItemId }),
    ).resolves.toEqual({ ok: true, id: OBJECT_ID });

    expect(fakes.fakeObjects.mergeObjects).not.toHaveBeenCalled();
    expect(fakes.fakeSuggestions.acceptObjectMergeSuggestionItem).toHaveBeenCalledWith({
      itemId: suggestionItemId,
      survivorId: OBJECT_ID,
      mergedIds: [OTHER_OBJECT_ID],
    });
    expect(fakes.fakeSuggestions.reconcileObjectMerge).not.toHaveBeenCalled();
    expect(fakes.trackProductEventBestEffort).toHaveBeenCalledWith(
      {
        kind: 'user',
        teamId: '11111111-1111-4111-8111-111111111111',
        userId: USER_ID,
      },
      'approval_decision_submitted',
      {
        decision: 'accepted',
        itemCountBucket: 'one',
        isBulk: false,
      },
    );
    expectWorkRevalidated();
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/approvals');
  });

  it('queues a manual object cleanup suggestion scan for the active team', async () => {
    const { findObjectCleanupSuggestionsAction } = await import('@/app/actions/objects');

    await expect(findObjectCleanupSuggestionsAction()).resolves.toEqual({
      ok: true,
      message: 'Scan queued',
    });

    expect(fakes.fakeEnqueueSuggestionJob).toHaveBeenCalledWith(
      {
        scope: 'object_cleanup',
        teamId: '11111111-1111-4111-8111-111111111111',
        triggeredBy: 'manual',
      },
      { jobIdSuffix: 'manual' },
    );
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/objects');
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/approvals');
  });

  it('reports when a manual object cleanup scan is already queued', async () => {
    fakes.fakeEnqueueSuggestionJob.mockResolvedValueOnce({
      enqueued: false,
      jobId: 'object-cleanup|team|manual|manual',
    });
    const { findObjectCleanupSuggestionsAction } = await import('@/app/actions/objects');

    await expect(findObjectCleanupSuggestionsAction()).resolves.toEqual({
      ok: true,
      message: 'Scan already queued',
    });

    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/objects');
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/approvals');
  });

  it('queues object-scoped memory repair for the active team', async () => {
    await expect(repairObjectMemoryAction({ id: OBJECT_ID })).resolves.toEqual({
      ok: true,
      message: 'Memory repair queued',
    });

    expect(fakes.fakeEnqueueSuggestionJob).toHaveBeenCalledWith(
      {
        scope: 'object_cleanup',
        teamId: '11111111-1111-4111-8111-111111111111',
        objectId: OBJECT_ID,
        triggeredBy: 'memory_repair',
      },
      { jobIdSuffix: `memory-repair:${OBJECT_ID}` },
    );
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/approvals');
  });

  it('does not queue object-scoped memory repair for archived objects', async () => {
    fakes.fakeObjects.getObject.mockResolvedValueOnce({
      id: OBJECT_ID,
      archivedAt: new Date('2026-06-02T10:00:00.000Z'),
    });

    await expect(repairObjectMemoryAction({ id: OBJECT_ID })).resolves.toEqual({
      error: 'Repair memory is unavailable for archived objects',
    });

    expect(fakes.fakeEnqueueSuggestionJob).not.toHaveBeenCalled();
    expect(fakes.fakeRevalidatePath).not.toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
  });
});

describe('object relationship, note, notification, and suggestion actions', () => {
  it('adds and removes relationships with both object pages revalidated', async () => {
    await expect(
      addRelationshipAction({
        fromEntityId: OBJECT_ID,
        toEntityId: OTHER_OBJECT_ID,
        kind: 'related',
      }),
    ).resolves.toEqual({ ok: true, id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' });
    expect(fakes.fakeObjects.addRelationship).toHaveBeenCalledWith({
      fromEntityId: OBJECT_ID,
      toEntityId: OTHER_OBJECT_ID,
      kind: 'related',
      actorUserId: USER_ID,
    });

    await expect(
      removeRelationshipAction({
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        entityId: OBJECT_ID,
        otherEntityId: OTHER_OBJECT_ID,
      }),
    ).resolves.toEqual({ ok: true });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OTHER_OBJECT_ID}`);
  });

  it('keeps optimistic relationship creates successful when revalidation fails after persistence', async () => {
    const err = new Error('cache unavailable');
    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw err;
    });

    await expect(
      addRelationshipAction({
        fromEntityId: OBJECT_ID,
        toEntityId: OTHER_OBJECT_ID,
        kind: 'related',
      }),
    ).resolves.toEqual({ ok: true, id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee' });
    expect(fakes.fakeObjects.addRelationship).toHaveBeenCalled();
    expect(fakes.fakeReportCaughtError).toHaveBeenCalledWith(err, {
      surface: 'server_action',
      operation: 'revalidate_object_relationship',
    });
  });

  it('keeps optimistic relationship removals successful when revalidation fails after persistence', async () => {
    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw new Error('cache unavailable');
    });

    await expect(
      removeRelationshipAction({
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        entityId: OBJECT_ID,
        otherEntityId: OTHER_OBJECT_ID,
      }),
    ).resolves.toEqual({ ok: true });
    expect(fakes.fakeObjects.removeRelationship).toHaveBeenCalled();
  });

  it('revalidates every company touched when primary employment clear wipes secondaries', async () => {
    const secondaryCompanyId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
    fakes.fakeObjects.removeRelationship.mockResolvedValueOnce({
      removed: true,
      touchedIds: [OBJECT_ID, OTHER_OBJECT_ID, secondaryCompanyId],
    });

    await expect(
      removeRelationshipAction({
        id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
        entityId: OBJECT_ID,
        otherEntityId: OTHER_OBJECT_ID,
      }),
    ).resolves.toEqual({ ok: true });
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OBJECT_ID}`);
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${OTHER_OBJECT_ID}`);
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith(`/app/objects/${secondaryCompanyId}`);
  });

  it('treats missing relationship rows as link failures', async () => {
    fakes.fakeObjects.addRelationship.mockResolvedValueOnce(null);

    await expect(
      addRelationshipAction({
        fromEntityId: OBJECT_ID,
        toEntityId: OTHER_OBJECT_ID,
        kind: 'related',
      }),
    ).resolves.toEqual({ error: 'Relationship could not be created' });
  });

  it('creates, updates, and deletes notes through author-aware scope methods', async () => {
    await expect(createNoteAction({ entityId: OBJECT_ID, body: 'Note' })).resolves.toEqual({
      ok: true,
      id: NOTE_ID,
    });
    expect(fakes.fakeObjects.createNote).toHaveBeenCalledWith({
      entityId: OBJECT_ID,
      body: 'Note',
      authorUserId: USER_ID,
    });

    await expect(
      updateNoteAction({ noteId: NOTE_ID, entityId: OBJECT_ID, body: 'Updated' }),
    ).resolves.toEqual({ ok: true });
    await expect(deleteNoteAction({ noteId: NOTE_ID, entityId: OBJECT_ID })).resolves.toEqual({
      ok: true,
    });
  });

  it('keeps created notes successful when post-create revalidation fails', async () => {
    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw new Error('cache unavailable');
    });

    await expect(createNoteAction({ entityId: OBJECT_ID, body: 'Note' })).resolves.toEqual({
      ok: true,
      id: NOTE_ID,
    });
    expect(fakes.fakeObjects.createNote).toHaveBeenCalledWith({
      entityId: OBJECT_ID,
      body: 'Note',
      authorUserId: USER_ID,
    });
  });

  it('keeps optimistic note edits successful when post-mutation revalidation fails', async () => {
    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw new Error('cache unavailable');
    });

    await expect(
      updateNoteAction({ noteId: NOTE_ID, entityId: OBJECT_ID, body: 'Updated' }),
    ).resolves.toEqual({ ok: true });
    expect(fakes.fakeObjects.updateNote).toHaveBeenCalledWith({
      noteId: NOTE_ID,
      body: 'Updated',
      actorUserId: USER_ID,
    });
  });

  it('keeps optimistic note deletes successful when post-mutation revalidation fails', async () => {
    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw new Error('cache unavailable');
    });

    await expect(deleteNoteAction({ noteId: NOTE_ID, entityId: OBJECT_ID })).resolves.toEqual({
      ok: true,
    });
    expect(fakes.fakeObjects.deleteNote).toHaveBeenCalledWith({
      noteId: NOTE_ID,
      actorUserId: USER_ID,
    });
  });

  it('surfaces not-found note updates as action errors', async () => {
    fakes.fakeObjects.updateNote.mockResolvedValue(false);

    await expect(
      updateNoteAction({ noteId: NOTE_ID, entityId: OBJECT_ID, body: 'Updated' }),
    ).resolves.toEqual({ error: 'Note not found' });
  });

  it('marks notifications read and accepts/rejects suggestions with inbox revalidation', async () => {
    await expect(markNotificationReadAction(CHANGE_ID)).resolves.toEqual({ ok: true });
    await expect(markAllNotificationsReadAction()).resolves.toEqual({ ok: true });
    await expect(
      acceptObjectChangeAction({ changeId: CHANGE_ID, entityId: OBJECT_ID }),
    ).resolves.toEqual({
      ok: true,
    });
    await expect(
      rejectObjectChangeAction({ changeId: CHANGE_ID, entityId: OBJECT_ID }),
    ).resolves.toEqual({
      ok: true,
    });

    expect(fakes.fakeObjects.markNotificationRead).toHaveBeenCalledWith(CHANGE_ID);
    expect(fakes.fakeObjects.acceptObjectChange).toHaveBeenCalledWith(CHANGE_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeObjects.rejectObjectChange).toHaveBeenCalledWith(CHANGE_ID);
    expect(fakes.trackProductEventBestEffort).toHaveBeenNthCalledWith(
      1,
      {
        kind: 'user',
        teamId: '11111111-1111-4111-8111-111111111111',
        userId: USER_ID,
      },
      'approval_decision_submitted',
      {
        decision: 'accepted',
        itemCountBucket: 'one',
        isBulk: false,
      },
    );
    expect(fakes.trackProductEventBestEffort).toHaveBeenNthCalledWith(
      2,
      {
        kind: 'user',
        teamId: '11111111-1111-4111-8111-111111111111',
        userId: USER_ID,
      },
      'approval_decision_submitted',
      {
        decision: 'rejected',
        itemCountBucket: 'one',
        isBulk: false,
      },
    );
    expect(fakes.fakeRevalidatePath).toHaveBeenCalledWith('/app/inbox');
    expectWorkRevalidated();
  });

  it('keeps optimistic suggestion accept/reject successful when revalidation fails after persistence', async () => {
    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw new Error('cache unavailable');
    });

    await expect(
      acceptObjectChangeAction({ changeId: CHANGE_ID, entityId: OBJECT_ID }),
    ).resolves.toEqual({ ok: true });

    fakes.fakeRevalidatePath.mockImplementationOnce(() => {
      throw new Error('cache unavailable');
    });

    await expect(
      rejectObjectChangeAction({ changeId: CHANGE_ID, entityId: OBJECT_ID }),
    ).resolves.toEqual({ ok: true });
    expect(fakes.fakeObjects.acceptObjectChange).toHaveBeenCalledWith(CHANGE_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeObjects.rejectObjectChange).toHaveBeenCalledWith(CHANGE_ID);
  });

  it('validates and routes category authority and primary project mutations', async () => {
    await expect(
      setTaskCategoryAction({ id: OBJECT_ID, category: 'engineering' }),
    ).resolves.toEqual({ ok: true, id: OBJECT_ID, undoChangeId: CHANGE_ID });
    await expect(
      undoTaskCategoryChangeAction({ id: OBJECT_ID, changeId: CHANGE_ID }),
    ).resolves.toEqual({ ok: true, id: OBJECT_ID });
    await expect(resetTaskCategoryAction({ id: OBJECT_ID })).resolves.toEqual({
      ok: true,
      id: OBJECT_ID,
    });
    await expect(retryTaskCategoryAction({ id: OBJECT_ID })).resolves.toEqual({
      ok: true,
      id: OBJECT_ID,
    });
    await expect(
      setTaskProjectAction({ id: OBJECT_ID, projectId: OTHER_OBJECT_ID }),
    ).resolves.toEqual({ ok: true, id: OBJECT_ID });

    expect(fakes.fakeObjects.setTaskCategory).toHaveBeenCalledWith(OBJECT_ID, 'engineering', {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeObjects.undoTaskCategoryChange).toHaveBeenCalledWith(OBJECT_ID, CHANGE_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeObjects.resetTaskCategoryToAutomatic).toHaveBeenCalledWith(OBJECT_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeObjects.retryTaskCategory).toHaveBeenCalledWith(OBJECT_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    expect(fakes.fakeObjects.setTaskProject).toHaveBeenCalledWith(OBJECT_ID, OTHER_OBJECT_ID, {
      kind: 'user',
      userId: USER_ID,
    });
    await expect(setTaskCategoryAction({ id: OBJECT_ID, category: 'not-real' })).resolves.toEqual({
      error: 'Invalid task category',
    });
  });
});
