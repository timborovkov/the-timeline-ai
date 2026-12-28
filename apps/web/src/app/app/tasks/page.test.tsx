import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
import type { ReactNode } from 'react';
const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  resolveActiveTeam: vi.fn(),
  listObjects: vi.fn(),
  countObjects: vi.fn(),
  getObject: vi.fn(),
  isObjectPinned: vi.fn(),
  isPinned: vi.fn(),
  isPinnedMany: vi.fn(),
  listPrimaryProjectsForTasks: vi.fn(),
  getTaskCategoryFilterRefreshState: vi.fn(),
  listPendingSuggestions: vi.fn(),
  listMembers: vi.fn(),
  getCalendarSettings: vi.fn(),
  filterProjects: [] as { label: string }[],
  categoryRefresh: null as {
    surface: string;
    filters: { category: string };
    baselineToken: string;
  } | null,
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    redirect: fakes.redirect,
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      objects: {
        listObjects: fakes.listObjects,
        withCompletionTimes: (rows: unknown[]) => Promise.resolve(rows),
        countObjects: fakes.countObjects,
        getObject: fakes.getObject,
        isObjectPinned: fakes.isObjectPinned,
        listPrimaryProjectsForTasks: fakes.listPrimaryProjectsForTasks,
        getTaskCategoryFilterRefreshState: fakes.getTaskCategoryFilterRefreshState,
      },
      suggestions: { listPendingSuggestions: fakes.listPendingSuggestions },
      timeline: { listMembers: fakes.listMembers },
      pins: { isPinned: fakes.isPinned, isPinnedMany: fakes.isPinnedMany },
      calendar: { getCalendarSettings: fakes.getCalendarSettings },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.auth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.resolveActiveTeam }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/components/approvals/approvals-client'),
  () => ({
    ApprovalsClient: ({
      suggestions,
      folded,
    }: {
      suggestions: { title: string }[];
      folded?: { title: string; summary: { singular: string; plural: string } };
    }) => (
      <div data-testid="approvals">
        {folded ? `${folded.title}: 1 ${folded.summary.singular}. ` : null}
        {suggestions.map((suggestion) => suggestion.title).join(', ')}
      </div>
    ),
  }),
  () => import('@/components/approvals/approvals-client'),
);
await vi.mock(
  import.meta.resolve('@/components/tasks/task-board'),
  () => ({
    TaskBoard: ({
      rows,
      columns,
      selectedTaskId,
      view,
      members,
      totalCount,
      nextCursor,
    }: {
      rows: { canonicalName: string }[];
      columns: string[];
      selectedTaskId: string | null;
      view: 'kanban' | 'list';
      members: { label: string }[];
      totalCount: number;
      nextCursor: string | null;
    }) => (
      <div data-testid="task-board">
        columns {columns.join(', ')} · {rows.map((row) => row.canonicalName).join(', ')} · selected{' '}
        {selectedTaskId ?? 'none'} · view {view} · members{' '}
        {members.map((member) => member.label).join(', ')} · total {totalCount} · cursor{' '}
        {nextCursor ?? 'none'}
      </div>
    ),
  }),
  () => import('@/components/tasks/task-board'),
);
await vi.mock(
  import.meta.resolve('@/components/tasks/task-category-filter-refresh'),
  () => ({
    TaskCategoryFilterRefresh: (props: {
      surface: string;
      filters: { category: string };
      baselineToken: string;
    }) => {
      fakes.categoryRefresh = props;
      return <div data-testid="task-category-filter-refresh" />;
    },
  }),
  () => import('@/components/tasks/task-category-filter-refresh'),
);
await vi.mock(
  import.meta.resolve('@/components/work-filter-bar'),
  () => ({
    WorkFilterBar: ({
      resultCount,
      totalCount,
      projects = [],
      viewControls,
      actions,
    }: {
      resultCount: number;
      totalCount: number;
      projects?: { label: string }[];
      viewControls?: ReactNode;
      actions?: ReactNode;
    }) => {
      fakes.filterProjects = projects;
      return (
        <div data-testid="work-filter-bar">
          {resultCount}/{totalCount}
          {viewControls}
          {actions}
        </div>
      );
    },
  }),
  () => import('@/components/work-filter-bar'),
);

const { renderToStaticMarkup } = await import('react-dom/server');

const { default: TasksPage } = await import('@/app/app/tasks/page');

const NEWER_TASK_ID = '00000000-0000-4000-8000-000000000001';
const SELECTED_TASK_ID = '00000000-0000-4000-8000-000000000002';

beforeEach(() => {
  vi.clearAllMocks();
  fakes.auth.mockResolvedValue({ user: { id: 'user-1' } });
  fakes.resolveActiveTeam.mockResolvedValue({ active: { teamId: 'team-1' } });
  fakes.listObjects.mockResolvedValue([]);
  fakes.countObjects.mockResolvedValue(0);
  fakes.getObject.mockResolvedValue(null);
  fakes.isObjectPinned.mockResolvedValue(false);
  fakes.isPinned.mockResolvedValue(false);
  fakes.isPinnedMany.mockResolvedValue({});
  fakes.listPrimaryProjectsForTasks.mockResolvedValue([]);
  fakes.getTaskCategoryFilterRefreshState.mockResolvedValue({
    token: 'design:0',
    changed: false,
    pending: true,
  });
  fakes.listPendingSuggestions.mockResolvedValue([]);
  fakes.listMembers.mockResolvedValue([]);
  fakes.getCalendarSettings.mockResolvedValue({ defaultTimezone: 'UTC' });
  fakes.filterProjects = [];
  fakes.categoryRefresh = null;
});

function taskRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'task-1',
    type: 'task',
    canonicalName: 'Send proposal',
    status: 'todo',
    stage: null,
    priority: 2,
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
    ...overrides,
  };
}

function pageProps(searchParams: Record<string, string | string[] | undefined> = {}) {
  return {
    params: Promise.resolve({}),
    searchParams: Promise.resolve(searchParams),
  };
}

describe('TasksPage', () => {
  it('hydrates a selected project outside the preloaded filter window', async () => {
    const projectId = '00000000-0000-4000-8000-000000000099';
    fakes.listObjects.mockImplementation((filter: { id?: string[]; type?: string }) => {
      if (filter.id?.includes(projectId)) {
        return Promise.resolve([
          taskRow({ id: projectId, type: 'project', canonicalName: 'Overflow project' }),
        ]);
      }
      return Promise.resolve([]);
    });

    renderToStaticMarkup(await TasksPage(pageProps({ project: projectId })));

    expect(fakes.listObjects).toHaveBeenCalledWith({
      id: [projectId],
      type: 'project',
      limit: 1,
    });
    expect(fakes.filterProjects).toEqual([expect.objectContaining({ label: 'Overflow project' })]);
  });

  it('renders pending task approvals even when the kanban has no task rows', async () => {
    fakes.listPendingSuggestions.mockResolvedValue([
      {
        id: 'bundle-1',
        source: 'background',
        status: 'pending',
        title: 'Commitment: Send proposal',
        summary: null,
        reason: null,
        confidence: 'medium',
        visibility: 'team',
        visibilityOwnerUserId: null,
        visibilityUserIds: null,
        createdAt: new Date('2026-06-01T10:00:00.000Z'),
        updatedAt: new Date('2026-06-01T10:00:00.000Z'),
        evidence: [],
        items: [
          {
            id: 'item-1',
            status: 'pending',
            operation: 'create',
            targetKind: 'task',
            targetId: null,
            resultId: null,
            title: 'Send proposal',
            description: null,
            proposedPayload: { canonicalName: 'Send proposal' },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
          {
            id: 'item-2',
            status: 'failed',
            operation: 'create',
            targetKind: 'task',
            targetId: null,
            resultId: null,
            title: 'Retry failed task',
            description: null,
            proposedPayload: { canonicalName: 'Retry failed task' },
            failureReason: 'Needs retry',
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
          {
            id: 'item-3',
            status: 'pending',
            operation: 'create',
            targetKind: 'calendar_event',
            targetId: null,
            resultId: null,
            title: 'Send proposal',
            description: null,
            proposedPayload: { title: 'Send proposal' },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
        ],
      },
    ]);

    const html = renderToStaticMarkup(await TasksPage(pageProps()));

    expect(html).toContain('Task approvals');
    expect(html).toContain('1 pending task proposal');
    expect(html).toContain('Commitment: Send proposal');
    expect(html).toContain('approvals');
    expect(html).toContain('Approvals');
    expect(html).toContain('No active tasks');
  });

  it('does not render approvals when only resolved task suggestion items remain', async () => {
    fakes.listPendingSuggestions.mockResolvedValue([
      {
        id: 'bundle-1',
        source: 'background',
        status: 'pending',
        title: 'Commitment: Send proposal',
        summary: null,
        reason: null,
        confidence: 'medium',
        visibility: 'team',
        visibilityOwnerUserId: null,
        visibilityUserIds: null,
        createdAt: new Date('2026-06-01T10:00:00.000Z'),
        updatedAt: new Date('2026-06-01T10:00:00.000Z'),
        evidence: [],
        items: [
          {
            id: 'item-1',
            status: 'accepted',
            operation: 'create',
            targetKind: 'task',
            targetId: null,
            resultId: 'task-1',
            title: 'Send proposal',
            description: null,
            proposedPayload: { canonicalName: 'Send proposal' },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
        ],
      },
    ]);

    const html = renderToStaticMarkup(await TasksPage(pageProps()));

    expect(html).not.toContain('Pending task proposals');
    expect(html).not.toContain('Commitment: Send proposal');
    expect(html).not.toContain('pending approval');
    expect(html).toContain('No active tasks');
  });

  it('renders the empty state when there are no tasks or task suggestions', async () => {
    const html = renderToStaticMarkup(await TasksPage(pageProps()));

    expect(html.match(/<h1/g)).toHaveLength(1);
    expect(html).toContain('No active tasks');
    expect(html).toContain('Capture a follow-up');
    expect(html).toContain('href="/app#capture"');
    expect(html).not.toContain('Pending task proposals');
    expect(html).toContain('data-app-layout="full-bleed"');
  });

  it('keeps a filtered empty task archive reassuring and preserves list view when filters clear', async () => {
    const html = renderToStaticMarkup(await TasksPage(pageProps({ status: 'todo', view: 'list' })));

    expect(html).toContain('No tasks match this filter');
    expect(html).toContain(
      'The task archive is still intact. Clear the filters or broaden the slice to see more work.',
    );
    expect(html).toContain('Clear filters');
    expect(html).toContain('href="/app/tasks?view=list"');
    expect(html).toContain('data-app-layout="full-bleed"');
  });

  it('watches the full task result set while a category filter is active', async () => {
    const html = renderToStaticMarkup(await TasksPage(pageProps({ category: 'design' })));

    expect(html).toContain('task-category-filter-refresh');
    expect(fakes.categoryRefresh?.surface).toBe('tasks');
    expect(fakes.categoryRefresh?.filters.category).toBe('design');
    expect(fakes.categoryRefresh?.baselineToken).toBe('design:0');
    expect(fakes.listObjects).not.toHaveBeenCalledWith(
      expect.objectContaining({ taskCategoryStatus: 'pending' }),
    );
  });

  it('preloads 1,000 tasks and exposes a cursor for the rest', async () => {
    const firstPage = Array.from({ length: 1_001 }, (_, index) =>
      taskRow({ id: `task-${index}`, canonicalName: `Task ${index}`, status: 'done' }),
    );
    fakes.listObjects.mockResolvedValue(firstPage);
    fakes.countObjects.mockImplementation((filter: Record<string, unknown>) =>
      filter.statusNotCaseInsensitive ? 490 : 1_201,
    );

    const html = renderToStaticMarkup(await TasksPage(pageProps()));

    expect(html).toContain('Task 999');
    expect(html).not.toContain('Task 1000');
    expect(html).toContain('data-app-layout="full-bleed"');
    expect(html).toContain('flex min-h-0 min-w-0 flex-1 flex-col');
    expect(html).toContain('total 1201');
    expect(html).not.toContain('cursor none');
    expect(fakes.listObjects).toHaveBeenCalledWith({
      type: 'task',
      archived: false,
      order: 'active',
      limit: 1_001,
      cursor: null,
    });
    expect(fakes.listObjects).toHaveBeenCalledTimes(2);
    expect(fakes.listPrimaryProjectsForTasks.mock.calls).toEqual([
      [firstPage.slice(0, 500).map((row) => row.id)],
      [firstPage.slice(500, 1_000).map((row) => row.id)],
    ]);
    expect(fakes.countObjects).toHaveBeenCalledWith({
      type: 'task',
      archived: false,
    });
  });

  it('adds a selected older task to the initial board window', async () => {
    fakes.getObject.mockResolvedValue(taskRow({ id: SELECTED_TASK_ID }));
    fakes.listObjects.mockImplementation((filter: Record<string, unknown>) =>
      filter.id === SELECTED_TASK_ID
        ? Promise.resolve([taskRow({ id: SELECTED_TASK_ID, canonicalName: 'Selected older task' })])
        : Promise.resolve([taskRow({ id: NEWER_TASK_ID, canonicalName: 'Newer' })]),
    );

    const html = renderToStaticMarkup(await TasksPage(pageProps({ task: SELECTED_TASK_ID })));

    expect(html).toContain('Selected older task');
    expect(html).toContain('Newer');
    expect(fakes.listObjects).toHaveBeenCalledWith({
      type: 'task',
      archived: false,
      id: SELECTED_TASK_ID,
      limit: 1,
    });
    expect(fakes.getObject).toHaveBeenCalledWith(SELECTED_TASK_ID);
  });

  it('does not prepend a selected task that no longer matches active filters', async () => {
    fakes.countObjects.mockResolvedValue(0);
    fakes.getObject.mockResolvedValue(
      taskRow({
        id: SELECTED_TASK_ID,
        canonicalName: 'Selected done task',
        status: 'done',
      }),
    );

    const html = renderToStaticMarkup(
      await TasksPage(pageProps({ task: SELECTED_TASK_ID, status: 'todo' })),
    );

    expect(fakes.listObjects).toHaveBeenCalledWith({
      type: 'task',
      archived: false,
      status: ['todo'],
      id: SELECTED_TASK_ID,
      limit: 1,
    });
    expect(html).toContain('No tasks match this filter');
    expect(html).toContain('0/0');
    expect(html).not.toContain('Selected done task');
    expect(html).not.toContain('selected selected-task');
    expect(fakes.getObject).not.toHaveBeenCalled();
  });

  it('does not use the client text matcher for selected task search filters', async () => {
    fakes.countObjects.mockResolvedValue(0);
    fakes.getObject.mockResolvedValue(
      taskRow({
        id: SELECTED_TASK_ID,
        canonicalName: 'Priority task',
        priority: 2,
      }),
    );

    const html = renderToStaticMarkup(
      await TasksPage(pageProps({ task: SELECTED_TASK_ID, q: '2' })),
    );

    expect(fakes.listObjects).toHaveBeenCalledWith({
      type: 'task',
      archived: false,
      query: '2',
      id: SELECTED_TASK_ID,
      limit: 1,
    });
    expect(html).toContain('No tasks match this filter');
    expect(html).not.toContain('Priority task');
    expect(fakes.getObject).not.toHaveBeenCalled();
  });

  it('passes the selected task query into the task board', async () => {
    fakes.listObjects.mockResolvedValue([
      {
        id: 'task-1',
        type: 'task',
        canonicalName: 'Send proposal',
        status: 'todo',
        stage: null,
        priority: 2,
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
    ]);

    const html = renderToStaticMarkup(await TasksPage(pageProps({ task: 'task-1' })));

    expect(html).toContain('Send proposal');
    expect(html).toContain('selected task-1');
  });

  it('passes list view into the task board', async () => {
    fakes.listObjects.mockResolvedValue([
      {
        id: 'task-1',
        type: 'task',
        canonicalName: 'Send proposal',
        status: 'todo',
        stage: null,
        priority: 2,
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
    ]);

    const html = renderToStaticMarkup(await TasksPage(pageProps({ view: 'list' })));

    expect(html).toContain('view list');
    expect(html).toContain('New task');
    expect(html).toContain('/app/objects/new?returnTo=%2Fapp%2Ftasks');
  });

  it('defaults to the grouped list when view is absent', async () => {
    fakes.listObjects.mockResolvedValue([taskRow()]);
    const html = renderToStaticMarkup(await TasksPage(pageProps()));

    expect(html).toContain('view list');
  });

  it('puts the kanban and list toggle on the filter toolbar', async () => {
    fakes.listObjects.mockResolvedValue([taskRow()]);
    const html = renderToStaticMarkup(await TasksPage(pageProps({ view: 'list' })));

    expect(html).toContain('data-testid="work-filter-bar"');
    expect(html).toContain('aria-label="Task view"');
    expect(html).toContain('href="/app/tasks?view=kanban"');
    expect(html).toContain('href="/app/tasks?view=list"');
  });

  it('passes workflow columns in active-to-terminal order', async () => {
    fakes.listObjects.mockResolvedValue([
      {
        id: 'task-1',
        type: 'task',
        canonicalName: 'Send proposal',
        status: 'open',
        stage: null,
        priority: 2,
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
    ]);

    const html = renderToStaticMarkup(await TasksPage(pageProps()));

    expect(html).toContain('columns backlog, open, doing, blocked, done, cancelled');
  });
});
