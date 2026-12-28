import type * as objects from '@timeline/shared/objects/types';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
import type { PropsWithChildren, ReactElement, ReactNode } from 'react';
// Test environment: happy-dom

const fakes = vi.hoisted(() => {
  const refresh = vi.fn();
  return {
    refresh,
    router: { refresh, push: vi.fn() },
    createNoteAction: vi.fn(),
    deleteNoteAction: vi.fn(),
    updateNoteAction: vi.fn(),
    updateObjectAction: vi.fn(),
    loadTaskRowsAction: vi.fn(),
    loadTaskPrimaryProjectsAction: vi.fn(),
    loadTaskCategoryStatesAction: vi.fn(),
    setTaskCategoryAction: vi.fn(),
    resetTaskCategoryAction: vi.fn(),
    pinObjectAction: vi.fn(),
    unpinObjectAction: vi.fn(),
    searchObjectsAction: vi.fn(),
    setTaskProjectAction: vi.fn(),
    bulkUpdateObjectsAction: vi.fn(),
  };
});

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => fakes.router,
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({
    // Bun links all named exports, including actions this suite must never invoke.
    searchAddableObjectsAction: vi.fn(() => {
      throw new Error('Unexpected searchAddableObjectsAction call in this test');
    }),
    loadObjectRowsAction: vi.fn(() => {
      throw new Error('Unexpected loadObjectRowsAction call in this test');
    }),
    createObjectAction: vi.fn(() => {
      throw new Error('Unexpected createObjectAction call in this test');
    }),
    undoTaskCategoryChangeAction: vi.fn(() => {
      throw new Error('Unexpected undoTaskCategoryChangeAction call in this test');
    }),
    updateObjectMetadataAction: vi.fn(() => {
      throw new Error('Unexpected updateObjectMetadataAction call in this test');
    }),
    createIdentityFacetAction: vi.fn(() => {
      throw new Error('Unexpected createIdentityFacetAction call in this test');
    }),
    archiveIdentityFacetAction: vi.fn(() => {
      throw new Error('Unexpected archiveIdentityFacetAction call in this test');
    }),
    setPersonCompanyAction: vi.fn(() => {
      throw new Error('Unexpected setPersonCompanyAction call in this test');
    }),
    structureContactFromBoardNotesAction: vi.fn(() => {
      throw new Error('Unexpected structureContactFromBoardNotesAction call in this test');
    }),
    loadTaskCategoryFilterStateAction: vi.fn(() => {
      throw new Error('Unexpected loadTaskCategoryFilterStateAction call in this test');
    }),
    unarchiveObjectAction: vi.fn(() => {
      throw new Error('Unexpected unarchiveObjectAction call in this test');
    }),
    archiveObjectAction: vi.fn(() => {
      throw new Error('Unexpected archiveObjectAction call in this test');
    }),
    bulkArchiveObjectsAction: vi.fn(() => {
      throw new Error('Unexpected bulkArchiveObjectsAction call in this test');
    }),
    mergeObjectsAction: vi.fn(() => {
      throw new Error('Unexpected mergeObjectsAction call in this test');
    }),
    findObjectCleanupSuggestionsAction: vi.fn(() => {
      throw new Error('Unexpected findObjectCleanupSuggestionsAction call in this test');
    }),
    repairObjectMemoryAction: vi.fn(() => {
      throw new Error('Unexpected repairObjectMemoryAction call in this test');
    }),
    addRelationshipAction: vi.fn(() => {
      throw new Error('Unexpected addRelationshipAction call in this test');
    }),
    removeRelationshipAction: vi.fn(() => {
      throw new Error('Unexpected removeRelationshipAction call in this test');
    }),
    generateObjectSummaryAction: vi.fn(() => {
      throw new Error('Unexpected generateObjectSummaryAction call in this test');
    }),
    markNotificationReadAction: vi.fn(() => {
      throw new Error('Unexpected markNotificationReadAction call in this test');
    }),
    markAllNotificationsReadAction: vi.fn(() => {
      throw new Error('Unexpected markAllNotificationsReadAction call in this test');
    }),
    acceptObjectChangeAction: vi.fn(() => {
      throw new Error('Unexpected acceptObjectChangeAction call in this test');
    }),
    rejectObjectChangeAction: vi.fn(() => {
      throw new Error('Unexpected rejectObjectChangeAction call in this test');
    }),
    retryTaskCategoryAction: vi.fn(() => {
      throw new Error('Unexpected retryTaskCategoryAction call in this test');
    }),
    createNoteAction: fakes.createNoteAction,
    deleteNoteAction: fakes.deleteNoteAction,
    updateNoteAction: fakes.updateNoteAction,
    updateObjectAction: fakes.updateObjectAction,
    loadTaskRowsAction: fakes.loadTaskRowsAction,
    loadTaskPrimaryProjectsAction: fakes.loadTaskPrimaryProjectsAction,
    loadTaskCategoryStatesAction: fakes.loadTaskCategoryStatesAction,
    setTaskCategoryAction: fakes.setTaskCategoryAction,
    resetTaskCategoryAction: fakes.resetTaskCategoryAction,
    pinObjectAction: fakes.pinObjectAction,
    unpinObjectAction: fakes.unpinObjectAction,
    searchObjectsAction: fakes.searchObjectsAction,
    setTaskProjectAction: fakes.setTaskProjectAction,
  }),
  () => import('@/app/actions/objects'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/bulk-updates'),
  () => ({
    bulkUpdateObjectsAction: fakes.bulkUpdateObjectsAction,
    bulkUpdateBoardItemsAction: vi.fn(() => {
      throw new Error('Unexpected bulkUpdateBoardItemsAction call in this test');
    }),
  }),
  () => import('@/app/actions/bulk-updates'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/pins'),
  () => ({
    pinTargetAction: fakes.pinObjectAction,
    unpinTargetAction: fakes.unpinObjectAction,
  }),
  () => import('@/app/actions/pins'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async ({ run }: { run: () => Promise<{ error?: string }> }) => {
      try {
        return await run();
      } catch {
        return { error: 'failed' };
      }
    },
  }),
  () => import('@/lib/notify'),
);
await vi.mock(
  import.meta.resolve('@/components/collections/virtual-list'),
  () => ({
    VirtualList: ({
      items,
      renderItem,
      getItemKey,
    }: {
      items: { id: string }[];
      renderItem: (item: { id: string }, index: number) => ReactNode;
      getItemKey: (item: { id: string }, index: number) => string;
    }) =>
      createElement(
        'div',
        null,
        items.map((item, index) =>
          createElement('div', { key: getItemKey(item, index) }, renderItem(item, index)),
        ),
      ),
  }),
  () => import('@/components/collections/virtual-list'),
);

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const {
  act,
  cleanup,
  render: testingRender,
  screen,
  waitFor,
} = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement } = await import('react');
const { useTaskCategoryPolling } = await import('@/components/tasks/task-category-polling');
const { WorkspaceTimezoneProvider } = await import('@/components/workspace-timezone-context');

const { TaskBoard } = await import('./task-board.js');

function render(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { gcTime: Number.POSITIVE_INFINITY, retry: 1, retryDelay: 0 } },
  });
  return testingRender(ui, {
    wrapper: ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

async function chooseTaskProject(name: string): Promise<void> {
  await userEvent.click(screen.getByRole('button', { name: /^Task project:/ }));
  await userEvent.click(screen.getByRole('button', { name }));
}

function task(input: Partial<objects.ObjectRow> = {}): objects.ObjectRow {
  return {
    id: 'task-1',
    type: 'task',
    canonicalName: 'Send proposal',
    status: 'todo',
    stage: null,
    priority: 2,
    ownerUserId: null,
    assigneeUserId: 'user-1',
    dueAt: new Date('2099-07-04T00:00:00.000Z'),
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
    ...input,
  };
}

function connectedWork(): objects.ObjectDetail['connectedWork'] {
  return {
    openTasks: [],
    recentTasks: [],
    openTaskCount: 0,
    doneTaskCount: 0,
    calendarEvents: [],
    timelineEvents: [
      {
        id: 'event-1',
        source: 'telegram',
        contentText: 'Pilot doc and screenshot are here',
        occurredAt: new Date('2026-06-16T10:00:00.000Z'),
      },
    ],
    objects: [],
    boards: [],
    pendingApprovals: [],
    documents: [
      {
        id: 'document-1',
        name: 'Pilot brief.pdf',
        fileKind: 'document',
        updatedAt: new Date('2026-06-16T10:00:00.000Z'),
      },
    ],
    links: [
      {
        id: 'link-1',
        canonicalName: 'example.com/pilot',
        canonicalUrl: 'https://example.com/pilot',
        displayUrl: 'example.com/pilot',
        domain: 'example.com',
        provider: null,
        updatedAt: new Date('2026-06-16T10:00:00.000Z'),
      },
    ],
    capturedFiles: [
      {
        id: 'file-1',
        name: 'screenshot.png',
        contentType: 'image/png',
        sourceRawEventId: 'event-1',
        updatedAt: new Date('2026-06-16T10:00:00.000Z'),
      },
    ],
  };
}

function renderBoard(
  selectedTaskId: string | null = null,
  rows: objects.ObjectRow[] = [task()],
  view: 'kanban' | 'list' = 'kanban',
  filterParams: Record<string, string> = {},
  selectedTaskContext?: objects.ObjectDetail['connectedWork'] | null,
  displayRegion?: { timezone: string; locale: string },
) {
  const board = (
    <TaskBoard
      rows={rows}
      columns={['backlog', 'open', 'doing', 'blocked', 'done', 'cancelled']}
      selectedTaskId={selectedTaskId}
      selectedTaskContext={selectedTaskContext}
      view={view}
      members={[
        { id: 'user-1', label: 'Ada Lovelace' },
        { id: 'user-2', label: 'Grace Hopper' },
      ]}
      totalCount={rows.length}
      nextCursor={null}
      filterParams={filterParams}
    />
  );
  return render(
    displayRegion ? (
      <WorkspaceTimezoneProvider timezone="Europe/Helsinki" region={displayRegion}>
        {board}
      </WorkspaceTimezoneProvider>
    ) : (
      board
    ),
  );
}

class FakeIntersectionObserver {
  readonly observe = vi.fn();
  readonly disconnect = vi.fn();
  readonly unobserve = vi.fn();
}

/** Every observed sentinel is on screen, as at the end of a short list. */
class IntersectingObserver {
  readonly disconnect = vi.fn();
  readonly unobserve = vi.fn();
  private readonly callback: (entries: { isIntersecting: boolean }[]) => void;
  constructor(callback: (entries: { isIntersecting: boolean }[]) => void) {
    this.callback = callback;
  }
  observe(): void {
    queueMicrotask(() => {
      this.callback([{ isIntersecting: true }]);
    });
  }
}

async function clickLoadMore(
  user: ReturnType<typeof userEvent.setup> = userEvent.setup(),
): Promise<void> {
  const button = screen.getAllByRole('button', { name: 'Load more' })[0];
  if (!button) throw new Error('Missing Load more sentinel');
  await user.click(button);
}

describe('TaskBoard', () => {
  beforeEach(() => {
    cleanup();
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: true,
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(() => true),
        }) as unknown as MediaQueryList,
    );
    vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver);
    fakes.refresh.mockReset();
    fakes.updateObjectAction.mockReset();
    fakes.loadTaskRowsAction.mockReset();
    fakes.loadTaskPrimaryProjectsAction.mockReset();
    fakes.loadTaskCategoryStatesAction.mockReset();
    fakes.setTaskCategoryAction.mockReset();
    fakes.resetTaskCategoryAction.mockReset();
    fakes.searchObjectsAction.mockReset();
    fakes.setTaskProjectAction.mockReset();
    fakes.bulkUpdateObjectsAction.mockReset();
    fakes.updateObjectAction.mockResolvedValue({ ok: true });
    fakes.loadTaskRowsAction.mockResolvedValue({ rows: [], nextCursor: null });
    fakes.loadTaskPrimaryProjectsAction.mockResolvedValue({ rows: [] });
    fakes.loadTaskCategoryStatesAction.mockResolvedValue({ rows: [] });
    fakes.setTaskCategoryAction.mockResolvedValue({ ok: true });
    fakes.resetTaskCategoryAction.mockResolvedValue({ ok: true });
    fakes.searchObjectsAction.mockResolvedValue({ results: [] });
    fakes.setTaskProjectAction.mockResolvedValue({ ok: true });
    fakes.bulkUpdateObjectsAction.mockResolvedValue({ ok: true });
  });

  it('opens a task side panel route from the card instead of object detail', () => {
    renderBoard();

    const link = screen.getByRole('link', { name: 'Send proposal' });

    expect(link.getAttribute('href')).toBe('/app/tasks?task=task-1');
    expect(screen.getByText('Ada Lovelace')).toBeTruthy();
    expect(screen.getByText('Due Jul 4, 2099')).toBeTruthy();
    expect(screen.getByText('P2')).toBeTruthy();
  });

  it('starts a fresh category polling window when the pending task set changes', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-13T10:00:00.000Z'));
    try {
      const first = task({ id: 'task-1', taskCategoryStatus: 'pending' });
      const view = renderBoard(null, [first]);
      act(() => {
        vi.advanceTimersByTime(62_500);
      });
      fakes.loadTaskCategoryStatesAction.mockClear();

      const second = task({
        id: 'task-2',
        canonicalName: 'Newly pending task',
        taskCategoryStatus: 'pending',
      });
      view.rerender(
        <TaskBoard
          rows={[first, second]}
          columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
          selectedTaskId={null}
          view="kanban"
          members={[
            { id: 'user-1', label: 'Ada Lovelace' },
            { id: 'user-2', label: 'Grace Hopper' },
          ]}
          totalCount={2}
          nextCursor={null}
          filterParams={{}}
        />,
      );
      act(() => {
        vi.advanceTimersByTime(2_500);
      });

      expect(fakes.loadTaskCategoryStatesAction).toHaveBeenCalledWith({
        ids: ['task-1', 'task-2'],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it('continues polling pending cards after the fast freshness window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-13T10:00:00.000Z'));
    fakes.loadTaskCategoryStatesAction.mockResolvedValue({
      rows: [{ id: 'task-1', taskCategoryStatus: 'pending' }],
    });
    try {
      renderBoard(null, [task({ taskCategoryStatus: 'pending' })]);

      await act(async () => vi.advanceTimersByTimeAsync(60_000));
      fakes.loadTaskCategoryStatesAction.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(14_999));
      expect(fakes.loadTaskCategoryStatesAction).not.toHaveBeenCalled();
      await act(async () => vi.advanceTimersByTimeAsync(1));

      expect(fakes.loadTaskCategoryStatesAction).toHaveBeenCalledWith({ ids: ['task-1'] });
    } finally {
      vi.useRealTimers();
    }
  });

  it('stops polling a category that remains pending beyond the bounded window', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-07-13T10:00:00.000Z'));
    fakes.loadTaskCategoryStatesAction.mockResolvedValue({
      rows: [{ id: 'task-1', taskCategoryStatus: 'pending' }],
    });
    try {
      renderBoard(null, [task({ taskCategoryStatus: 'pending' })]);

      await act(async () => vi.advanceTimersByTimeAsync(10 * 60_000));
      fakes.loadTaskCategoryStatesAction.mockClear();
      await act(async () => vi.advanceTimersByTimeAsync(60_000));

      expect(fakes.loadTaskCategoryStatesAction).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('polls every pending task in bounded chunks', async () => {
    const rows = Array.from({ length: 201 }, (_, index) =>
      task({
        id: `task-${index + 1}`,
        canonicalName: `Pending task ${index + 1}`,
        taskCategoryStatus: 'pending',
      }),
    );
    fakes.loadTaskCategoryStatesAction.mockImplementation(({ ids }: { ids: string[] }) => ({
      rows: ids.map((id) => ({ id, taskCategoryStatus: 'pending' })),
    }));

    function PollingProbe() {
      const polling = useTaskCategoryPolling(
        rows.map((row) => row.id),
        2_500,
      );
      return <output aria-label="Polled tasks">{polling.data.rows.length}</output>;
    }
    render(<PollingProbe />);
    await waitFor(() => {
      expect(fakes.loadTaskCategoryStatesAction).toHaveBeenCalledTimes(2);
    });
    expect(fakes.loadTaskCategoryStatesAction).toHaveBeenCalledWith({
      ids: rows.slice(0, 200).map((row) => row.id),
    });
    expect(fakes.loadTaskCategoryStatesAction).toHaveBeenCalledWith({ ids: ['task-201'] });
    await waitFor(() => {
      expect(screen.getByLabelText('Polled tasks').textContent).toBe('201');
    });
  });

  it('applies polled category state to a previously loaded older task', async () => {
    const user = userEvent.setup();
    fakes.loadTaskRowsAction.mockResolvedValue({
      rows: [
        task({
          id: 'task-2',
          canonicalName: 'Older pending task',
          taskCategoryStatus: 'pending',
        }),
      ],
      nextCursor: null,
    });
    fakes.loadTaskCategoryStatesAction.mockResolvedValue({
      rows: [
        {
          id: 'task-2',
          taskCategory: 'design',
          taskCategoryMode: 'automatic',
          taskCategorySource: 'llm',
          taskCategoryStatus: 'ready',
          taskCategoryUpdatedAt: new Date('2026-07-13T10:00:00.000Z'),
        },
      ],
    });
    render(
      <TaskBoard
        rows={[task()]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="older-cursor"
      />,
    );

    await clickLoadMore(user);
    expect(screen.getByRole('link', { name: 'Older pending task' })).toBeTruthy();

    await waitFor(
      () => {
        expect(screen.getByText('Design')).toBeTruthy();
        expect(screen.queryByText('Categorizing…')).toBeNull();
      },
      { timeout: 4_000 },
    );
  }, 7_000);

  it('removes an asynchronously-hydrated project from the task card after clearing it', async () => {
    fakes.loadTaskPrimaryProjectsAction.mockResolvedValue({
      rows: [
        {
          taskId: 'task-1',
          projectId: 'project-1',
          projectName: 'Clover redesign',
          archivedAt: null,
        },
      ],
    });
    renderBoard('task-1');
    await screen.findAllByText(/Clover redesign/);

    await chooseTaskProject('No project');

    await waitFor(() => {
      expect(fakes.setTaskProjectAction).toHaveBeenCalledWith({ id: 'task-1', projectId: null });
      expect(screen.queryByText('Clover redesign')).toBeNull();
    });
  });

  it('reconciles an optimistic project assignment with refreshed server project data', async () => {
    const rows = [task()];
    const renderProps = {
      rows,
      columns: ['todo', 'doing', 'done', 'blocked', 'cancelled'],
      selectedTaskId: 'task-1',
      view: 'kanban' as const,
      members: [],
      totalCount: 1,
      nextCursor: null,
      initialProjectsHydrated: true,
    };
    const view = render(
      <TaskBoard
        {...renderProps}
        projects={[
          { id: 'project-old', label: 'Old project' },
          { id: 'project-new', label: 'Clover redesign' },
        ]}
        primaryProjects={[
          {
            taskId: 'task-1',
            projectId: 'project-old',
            projectName: 'Old project',
            archivedAt: null,
          },
        ]}
      />,
    );

    await chooseTaskProject('Clover redesign');
    await waitFor(() => {
      expect(fakes.setTaskProjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        projectId: 'project-new',
      });
    });

    view.rerender(
      <TaskBoard
        {...renderProps}
        projects={[
          { id: 'project-old', label: 'Old project' },
          { id: 'project-new', label: 'Clover website redesign' },
        ]}
        primaryProjects={[
          {
            taskId: 'task-1',
            projectId: 'project-new',
            projectName: 'Clover website redesign',
            archivedAt: null,
          },
        ]}
      />,
    );

    await waitFor(() => {
      expect(screen.getAllByText('Clover website redesign').length).toBeGreaterThan(0);
      expect(screen.queryByText('Clover redesign')).toBeNull();
    });
  });

  it('does not refetch initial tasks whose no-project state was hydrated by the server', async () => {
    render(
      <TaskBoard
        rows={[task()]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[]}
        primaryProjects={[]}
        initialProjectsHydrated
        totalCount={1}
        nextCursor={null}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Send proposal')).toBeTruthy();
    });
    expect(fakes.loadTaskPrimaryProjectsAction).not.toHaveBeenCalled();
  });

  it('retries project hydration after a transient action failure', async () => {
    fakes.loadTaskPrimaryProjectsAction
      .mockResolvedValueOnce({ error: 'Temporary project lookup failure' })
      .mockResolvedValueOnce({
        rows: [
          {
            taskId: 'task-1',
            projectId: 'project-1',
            projectName: 'Recovered project',
            archivedAt: null,
          },
        ],
      });

    renderBoard();

    expect(await screen.findByText('Recovered project')).toBeTruthy();
    expect(fakes.loadTaskPrimaryProjectsAction).toHaveBeenCalledTimes(2);
  });

  it('finds and assigns a remote project from the task project selector', async () => {
    fakes.searchObjectsAction.mockResolvedValue({
      results: [
        {
          id: 'project-remote',
          type: 'project',
          canonicalName: 'Clover website redesign',
        },
      ],
    });
    renderBoard('task-1');

    const projectTrigger = screen.getByRole('button', { name: /^Task project:/ });
    projectTrigger.focus();
    await userEvent.keyboard('{Enter}');
    const projectSearch = screen.getByRole('searchbox', { name: 'Search task projects' });
    await waitFor(() => {
      expect(document.activeElement).toBe(projectSearch);
    });
    await userEvent.type(projectSearch, 'Clover');
    await screen.findByRole('button', { name: 'Clover website redesign' }, { timeout: 1_000 });
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');

    await waitFor(() => {
      expect(fakes.setTaskProjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        projectId: 'project-remote',
      });
    });
  });

  it('does not label an active hydrated project as archived when it was not preloaded', async () => {
    render(
      <TaskBoard
        rows={[task()]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId="task-1"
        view="kanban"
        members={[]}
        projects={[]}
        primaryProjects={[
          {
            taskId: 'task-1',
            projectId: 'project-outside-window',
            projectName: 'Long-running active project',
            archivedAt: null,
          },
        ]}
        totalCount={1}
        nextCursor={null}
      />,
    );

    const trigger = screen.getByRole('button', { name: /^Task project:/ });
    expect(trigger.textContent).toContain('Long-running active project');
    expect(trigger.textContent).not.toContain('Archived');
    await userEvent.click(trigger);
    expect(screen.getByRole('button', { name: 'Long-running active project' })).toBeTruthy();
  });

  it('does not render legacy agentSuggested badges on task rows', () => {
    renderBoard(null, [task({ status: 'suggested', agentSuggested: true })]);

    expect(screen.getByRole('link', { name: 'Send proposal' })).toBeTruthy();
    expect(screen.queryByText('Suggested')).toBeNull();
  });

  it('groups legacy task statuses into the simplified workflow', () => {
    renderBoard(null, [
      task({ id: 'suggested', canonicalName: 'Suggested task', status: 'suggested' }),
      task({ id: 'proposed', canonicalName: 'Proposed task', status: 'proposed' }),
      task({ id: 'open', canonicalName: 'Open task', status: 'open' }),
      task({ id: 'todo', canonicalName: 'Todo task', status: 'todo' }),
    ]);

    expect(screen.getByRole('heading', { name: 'Backlog' }).nextElementSibling?.textContent).toBe(
      '2',
    );
    expect(screen.getByRole('heading', { name: 'Open' }).nextElementSibling?.textContent).toBe('2');
    expect(screen.queryByRole('heading', { name: 'suggested' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'proposed' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'todo' })).toBeNull();
  });

  it('prefers source-tracked integration display titles over provider identity canonical names', () => {
    render(
      <TaskBoard
        rows={[
          task({
            canonicalName: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
            metadata: {
              integration_provider: 'github',
              integration_external_id: 'timborovkov/the-timeline-ai#202',
              display_title: 'the-timeline-ai: Add cursor pagination',
              display_title_canonical_name:
                'timborovkov/the-timeline-ai#202: Add cursor pagination',
            },
          }),
        ]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId="task-1"
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );

    expect(
      screen.getByRole('dialog', { name: 'the-timeline-ai: Add cursor pagination' }),
    ).toBeTruthy();
    expect(
      screen.getByRole('heading', { name: 'the-timeline-ai: Add cursor pagination' }),
    ).toBeTruthy();
    expect(screen.queryByText(/timborovkov\/the-timeline-ai#202/)).toBeNull();
  });

  it('surfaces selected task origin and related context in the side panel', () => {
    render(
      <TaskBoard
        rows={[task()]}
        columns={['backlog', 'open', 'doing', 'blocked', 'done', 'cancelled']}
        selectedTaskId="task-1"
        selectedTaskContext={connectedWork()}
        selectedTaskProvenance={{
          whyThisExists: [
            {
              id: 'origin-1',
              title: 'Fix sample counter direction',
              reason:
                'A reviewer flagged a counter error: the sample counter increases when a row is removed.',
              operation: 'create',
              targetKind: 'task',
              createdAt: new Date('2026-08-10T10:00:00.000Z'),
              evidence: [
                {
                  rawEventId: 'event-origin',
                  source: 'github',
                  contentText: 'Bugbot comment',
                  quote: null,
                  occurredAt: new Date('2026-08-10T09:00:00.000Z'),
                },
              ],
            },
          ],
          whatChangedIt: [],
          relatedEvidence: [],
        }}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );

    expect(screen.getByText(/A reviewer flagged a counter error/)).toBeTruthy();
    expect(screen.getByText('Related context')).toBeTruthy();
    expect(screen.getByRole('link', { name: /example.com\/pilot/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Pilot brief.pdf' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /screenshot.png/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Pilot doc and screenshot are here/ })).toBeTruthy();
  });

  it('uses provider identity canonical names when display metadata is absent', () => {
    render(
      <TaskBoard
        rows={[
          task({
            canonicalName: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
            metadata: {
              integration_provider: 'github',
              integration_external_id: 'timborovkov/the-timeline-ai#202',
            },
          }),
        ]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );

    expect(
      screen.getByRole('link', {
        name: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
      }),
    ).toBeTruthy();
    expect(screen.queryByText('the-timeline-ai: Add cursor pagination')).toBeNull();
  });

  it('renders the selected task panel with an object link that can return to the panel', () => {
    renderBoard('task-1');

    expect(screen.getByRole('complementary', { name: 'Task detail' }).className).toContain(
      'bg-surface',
    );
    expect(screen.getByRole('complementary', { name: 'Task detail' }).className).toContain(
      'border-border',
    );
    expect(screen.getByRole('link', { name: 'Close' }).getAttribute('href')).toBe('/app/tasks');
    expect(screen.getByRole('link', { name: 'Open task' }).getAttribute('href')).toBe(
      '/app/objects/task-1?returnTo=%2Fapp%2Ftasks%3Ftask%3Dtask-1',
    );
  });

  it('uses a dismissible focus-managed preview sheet at every width', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'matchMedia').mockImplementation(
      (query) =>
        ({
          matches: false,
          media: query,
          onchange: null,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          dispatchEvent: vi.fn(() => true),
        }) as unknown as MediaQueryList,
    );
    renderBoard('task-1');
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open task' })).toBeTruthy();
    await waitFor(() => {
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    });
    await user.keyboard('{Escape}');
    expect(fakes.router.push).toHaveBeenCalledWith('/app/tasks', { scroll: false });
  });

  it('edits task assignee, due date, priority, and status from the panel', async () => {
    const user = userEvent.setup();
    renderBoard('task-1');
    // A finished save returns focus to its control, which closes an editor opened before that.
    const saved = (name: string) =>
      waitFor(() => {
        expect(screen.getByRole<HTMLButtonElement>('button', { name }).disabled).toBe(false);
      });

    await user.click(screen.getByRole('button', { name: 'Task assignee' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Task assignee' }), 'user-2');
    await waitFor(() => {
      expect(fakes.updateObjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        assigneeUserId: 'user-2',
      });
    });

    await saved('Task assignee');
    await user.click(screen.getByRole('button', { name: 'Task priority' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Task priority' }), '3');
    await waitFor(() => {
      expect(fakes.updateObjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        priority: 3,
      });
    });

    await saved('Task priority');
    await user.click(screen.getByRole('button', { name: 'Task due date' }));
    await user.clear(screen.getByLabelText('Due date'));
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(fakes.updateObjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        dueAt: null,
      });
    });

    await saved('Task due date');
    await user.click(screen.getByRole('button', { name: 'Task status' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'doing');
    await waitFor(() => {
      expect(fakes.updateObjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        status: 'doing',
      });
    });
  });

  it.each([
    ['peek', 'task-1', 'kanban', 'Task due date'],
    ['list', null, 'list', 'Due date for Send proposal'],
    ['kanban', null, 'kanban', 'Due date for Send proposal'],
  ] as const)(
    'shows the workspace day and skips an unchanged deadline in the %s editor',
    async (_surface, selected, view, label) => {
      const user = userEvent.setup();
      const dueAt = new Date('2026-11-30T22:15:00.000Z');
      renderBoard(selected, [task({ dueAt })], view, {}, undefined, {
        locale: 'de-DE',
        timezone: 'America/Los_Angeles',
      });

      await user.click(screen.getByRole('button', { name: label }));
      expect(screen.getByLabelText<HTMLInputElement>('Due date').value).toBe('2026-12-01');
      await user.click(screen.getByRole('button', { name: 'Apply' }));
      expect(fakes.updateObjectAction).not.toHaveBeenCalled();
    },
  );

  it('switches to list view and preserves list mode when opening a task', () => {
    renderBoard(null, [task()], 'list');

    expect(screen.getByRole('link', { name: 'Send proposal' }).getAttribute('href')).toBe(
      '/app/tasks?view=list&task=task-1',
    );
    expect(screen.getByRole('checkbox', { name: 'Select Send proposal' })).toBeTruthy();
  });

  it('preserves server filter params in task navigation links', () => {
    renderBoard('task-1', [task()], 'list', {
      assignee: 'user-1',
      due: 'next7',
      q: 'proposal',
    });

    expect(
      screen.getByRole('link', { name: 'Send proposal', hidden: true }).getAttribute('href'),
    ).toBe('/app/tasks?assignee=user-1&due=next7&q=proposal&view=list&task=task-1');
    expect(screen.getByRole('link', { name: 'Close' }).getAttribute('href')).toBe(
      '/app/tasks?assignee=user-1&due=next7&q=proposal&view=list',
    );
    expect(screen.getByRole('link', { name: 'Open task' }).getAttribute('href')).toBe(
      '/app/objects/task-1?returnTo=%2Fapp%2Ftasks%3Fassignee%3Duser-1%26due%3Dnext7%26q%3Dproposal%26view%3Dlist%26task%3Dtask-1',
    );
  });

  it('loads older tasks from the cursor action without duplicating loaded rows', async () => {
    const user = userEvent.setup();
    fakes.loadTaskRowsAction.mockResolvedValue({
      rows: [
        task({ id: 'task-1', canonicalName: 'Send proposal duplicate' }),
        task({ id: 'task-2', canonicalName: 'Older task' }),
      ],
      nextCursor: null,
    });
    render(
      <TaskBoard
        rows={[task({ id: 'task-1', canonicalName: 'Send proposal' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="older-cursor"
      />,
    );

    await clickLoadMore(user);

    await waitFor(() => {
      expect(fakes.loadTaskRowsAction).toHaveBeenCalledWith({ cursor: 'older-cursor' });
      expect(screen.getByRole('link', { name: 'Older task' })).toBeTruthy();
    });
    expect(screen.queryByText('Send proposal duplicate')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
    await waitFor(() => {
      expect(screen.getByText('No more matching tasks')).toBeTruthy();
    });
  });

  it('paginates populated kanban columns with card skeletons instead of loading labels', async () => {
    const user = userEvent.setup();
    let resolvePage!: (value: { rows: objects.ObjectRow[]; nextCursor: string | null }) => void;
    fakes.loadTaskRowsAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvePage = resolve;
        }),
    );
    render(
      <TaskBoard
        rows={[task({ id: 'task-1', canonicalName: 'Send proposal' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="older-cursor"
      />,
    );

    expect(screen.getAllByRole('button', { name: 'Load more' })).toHaveLength(1);
    await clickLoadMore(user);
    expect(screen.queryByText('Loading more…')).toBeNull();
    expect(screen.getByRole('status', { name: 'Loading more' })).toBeTruthy();
    expect(document.querySelectorAll('.animate-pulse').length).toBeGreaterThan(0);

    resolvePage({
      rows: [task({ id: 'task-2', canonicalName: 'Older task' })],
      nextCursor: null,
    });
    await screen.findByRole('link', { name: 'Older task' });
  });

  it('keeps loaded older tasks when refreshed first-page props arrive', async () => {
    const user = userEvent.setup();
    fakes.loadTaskRowsAction.mockResolvedValue({
      rows: [task({ id: 'task-2', canonicalName: 'Older task' })],
      nextCursor: null,
    });
    const { rerender } = render(
      <TaskBoard
        rows={[task({ id: 'task-1', canonicalName: 'Send proposal' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="older-cursor"
      />,
    );

    await clickLoadMore(user);
    await screen.findByRole('link', { name: 'Older task' });

    rerender(
      <TaskBoard
        rows={[task({ id: 'task-1', canonicalName: 'Send proposal refreshed' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="older-cursor"
      />,
    );

    expect(screen.getByRole('link', { name: 'Send proposal refreshed' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Older task' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('drops loaded pages and uses the refreshed cursor when category membership changes', async () => {
    const user = userEvent.setup();
    fakes.loadTaskRowsAction
      .mockResolvedValueOnce({
        rows: [task({ id: 'task-2', canonicalName: 'Stale category match' })],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        rows: [task({ id: 'task-4', canonicalName: 'New older category match' })],
        nextCursor: null,
      });
    const { rerender } = render(
      <TaskBoard
        rows={[task({ id: 'task-1', canonicalName: 'Current category match' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="older-cursor"
        filterParams={{ category: 'design' }}
        categoryFilterRefreshToken="category-version-1"
      />,
    );

    await clickLoadMore(user);
    await screen.findByRole('link', { name: 'Stale category match' });

    rerender(
      <TaskBoard
        rows={[task({ id: 'task-3', canonicalName: 'Refreshed category match' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="refreshed-cursor"
        filterParams={{ category: 'design' }}
        categoryFilterRefreshToken="category-version-2"
      />,
    );

    expect(screen.queryByRole('link', { name: 'Stale category match' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Refreshed category match' })).toBeTruthy();

    await clickLoadMore(user);
    await screen.findByRole('link', { name: 'New older category match' });
    expect(fakes.loadTaskRowsAction).toHaveBeenNthCalledWith(1, {
      cursor: 'older-cursor',
      filters: { category: 'design' },
    });
    expect(fakes.loadTaskRowsAction).toHaveBeenNthCalledWith(2, {
      cursor: 'refreshed-cursor',
      filters: { category: 'design' },
    });
  });

  it('drops loaded project-filter pages after a task project changes', async () => {
    const user = userEvent.setup();
    fakes.loadTaskRowsAction
      .mockResolvedValueOnce({
        rows: [task({ id: 'task-2', canonicalName: 'Stale project match' })],
        nextCursor: null,
      })
      .mockResolvedValueOnce({
        rows: [task({ id: 'task-4', canonicalName: 'New older project match' })],
        nextCursor: null,
      });
    fakes.loadTaskPrimaryProjectsAction.mockResolvedValue({
      rows: [
        {
          taskId: 'task-2',
          projectId: 'project-a',
          projectName: 'Project A',
          archivedAt: null,
        },
      ],
    });
    const props = {
      columns: ['todo', 'doing', 'done', 'blocked', 'cancelled'],
      selectedTaskId: 'task-2',
      view: 'kanban' as const,
      members: [{ id: 'user-1', label: 'Ada Lovelace' }],
      projects: [
        { id: 'project-a', label: 'Project A' },
        { id: 'project-b', label: 'Project B' },
      ],
      totalCount: 2,
      filterParams: { project: 'project-a' },
    };
    const view = render(
      <TaskBoard
        {...props}
        rows={[task({ id: 'task-1', canonicalName: 'Current project match' })]}
        nextCursor="older-cursor"
      />,
    );

    await clickLoadMore(user);
    await screen.findByRole('link', { name: 'Stale project match', hidden: true });
    await user.click(screen.getByRole('button', { name: /^Task project:/ }));
    await user.click(screen.getByRole('button', { name: 'Project B' }));

    await waitFor(() => {
      expect(fakes.setTaskProjectAction).toHaveBeenCalledWith({
        id: 'task-2',
        projectId: 'project-b',
      });
      expect(screen.queryByRole('link', { name: 'Stale project match', hidden: true })).toBeNull();
    });

    view.rerender(
      <TaskBoard
        {...props}
        rows={[task({ id: 'task-3', canonicalName: 'Refreshed project match' })]}
        nextCursor="refreshed-cursor"
      />,
    );
    await clickLoadMore(user);
    await screen.findByRole('link', { name: 'New older project match' });
    expect(fakes.loadTaskRowsAction).toHaveBeenNthCalledWith(2, {
      cursor: 'refreshed-cursor',
      filters: { project: 'project-a' },
    });
  });

  it('drops previously loaded tasks when server filters change', () => {
    const { rerender } = render(
      <TaskBoard
        rows={[
          task({ id: 'task-1', canonicalName: 'Assigned to Ada', assigneeUserId: 'user-1' }),
          task({ id: 'task-2', canonicalName: 'Unassigned task', assigneeUserId: null }),
        ]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor={null}
      />,
    );

    rerender(
      <TaskBoard
        rows={[task({ id: 'task-1', canonicalName: 'Assigned to Ada', assigneeUserId: 'user-1' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
        filterParams={{ assignee: 'user-1' }}
      />,
    );

    expect(screen.getByRole('link', { name: 'Assigned to Ada' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Unassigned task' })).toBeNull();
    expect(screen.getByText('No more matching tasks')).toBeTruthy();
  });

  it('ignores an older page that resolves after server filters change', async () => {
    const user = userEvent.setup();
    let resolvePage:
      ((page: { rows: objects.ObjectRow[]; nextCursor: string | null }) => void) | undefined;
    fakes.loadTaskRowsAction.mockReturnValue(
      new Promise((resolve) => {
        resolvePage = resolve;
      }),
    );
    const { rerender } = render(
      <TaskBoard
        rows={[task({ id: 'task-1', canonicalName: 'Newest unfiltered task' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={2}
        nextCursor="older-cursor"
      />,
    );

    await clickLoadMore(user);
    await waitFor(() => {
      expect(fakes.loadTaskRowsAction).toHaveBeenCalledWith({ cursor: 'older-cursor' });
    });

    rerender(
      <TaskBoard
        rows={[task({ id: 'task-3', canonicalName: 'Assigned to Ada' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="kanban"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
        filterParams={{ assignee: 'user-1' }}
      />,
    );

    await act(async () => {
      resolvePage?.({
        rows: [task({ id: 'task-2', canonicalName: 'Stale unfiltered task' })],
        nextCursor: null,
      });
      await Promise.resolve();
    });

    expect(screen.queryByRole('link', { name: 'Stale unfiltered task' })).toBeNull();
    expect(screen.getByText('No more matching tasks')).toBeTruthy();
  });

  it('renders every kanban card without a loaded-window cap', () => {
    const rows = Array.from({ length: 7 }, (_, index) =>
      task({ id: `task-${index}`, canonicalName: `Task ${index}`, status: 'done' }),
    );

    renderBoard(null, rows);

    expect(screen.getByRole('link', { name: 'Task 2' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Task 3' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Task 6' })).toBeTruthy();
    expect(screen.queryByText(/loaded tasks hidden/)).toBeNull();
  });

  it('names the kanban rail and each status column for navigation', () => {
    renderBoard();

    const rail = screen.getByRole('region', { name: 'Task status columns' });
    expect(rail).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Backlog' })).toBeTruthy();
  });

  it('renders every list row without a loaded-window cap', () => {
    const rows = Array.from({ length: 22 }, (_, index) =>
      task({ id: `task-${index}`, canonicalName: `Task ${index}` }),
    );

    const { container } = renderBoard(null, rows, 'list');

    expect(screen.getByRole('link', { name: 'Task 4' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Task 5' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Task 21' })).toBeTruthy();
    expect(screen.queryByText(/loaded tasks hidden/)).toBeNull();
    const list = container.querySelector('[data-task-list]');
    expect(list).toBeTruthy();
    expect(list?.className).toContain('flex h-full min-h-0 flex-1 flex-col');
    expect(container.querySelector('.min-h-0.flex-1.overflow-y-auto')).toBeTruthy();
    expect(list?.className.split(/\s+/)).not.toContain('px-4');
    expect(list?.className.split(/\s+/)).not.toContain('md:px-8');
  });

  it('omits unset project metadata from list rows', () => {
    renderBoard(null, [task()], 'list');

    expect(screen.queryByText('No project')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Project for Send proposal' })).toBeNull();
  });

  it('keeps kanban cards compact without a redundant Task type label', () => {
    renderBoard();

    expect(screen.queryByText('Task', { exact: true })).toBeNull();
    expect(screen.getByRole('button', { name: 'Project for Send proposal' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Send proposal' }).className).not.toContain(
      'line-clamp',
    );
    const card = screen.getByRole('link', { name: 'Send proposal' }).closest('article');
    const drag = screen.getByRole('button', { name: /Drag Send proposal/ });
    const project = screen.getByRole('button', { name: 'Project for Send proposal' });
    expect(
      card?.firstElementChild?.contains(screen.getByRole('link', { name: 'Send proposal' })),
    ).toBe(true);
    expect(project.className).toContain('min-h-7');
    expect(drag.className).toContain('size-8');
  });

  it('shows a synced status without revealing its private source or offering an edit', async () => {
    const user = userEvent.setup();
    const rows = [task({ id: 'task-1', statusSource: 'locked' })];
    const panel = renderBoard('task-1', rows, 'list');
    expect(screen.getByText('Status controlled by an integration')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Task status' })).toBeNull();
    panel.unmount();
    renderBoard(null, rows, 'list');
    expect(screen.queryByRole('button', { name: 'Status for Send proposal' })).toBeNull();
    expect(screen.queryByText(/GitHub/i)).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Select Send proposal' }));
    await user.click(screen.getByRole('button', { name: 'Set status' }));
    expect(
      await screen.findByText('A selected task’s status is controlled by an integration.'),
    ).toBeTruthy();
    expect(screen.queryByRole('menuitem')).toBeNull();
  });

  it('lists in-progress work above open and closed work', () => {
    renderBoard(
      null,
      [
        task({ id: 'task-1', canonicalName: 'Open task', status: 'open' }),
        task({ id: 'task-2', canonicalName: 'Done task', status: 'done' }),
        task({ id: 'task-3', canonicalName: 'Active task', status: 'doing' }),
      ],
      'list',
    );

    const group = (status: string) =>
      screen.getByRole('checkbox', { name: `Select all ${status} tasks` });
    const following = Node.DOCUMENT_POSITION_FOLLOWING;
    expect(group('In progress').compareDocumentPosition(group('Open')) & following).toBeTruthy();
    expect(group('Open').compareDocumentPosition(group('Done')) & following).toBeTruthy();
  });

  it('bulk assigns selected tasks from list view', async () => {
    const user = userEvent.setup();
    renderBoard(
      null,
      [
        task({ id: 'task-1', canonicalName: 'Send proposal' }),
        task({ id: 'task-2', canonicalName: 'Draft kickoff', assigneeUserId: null }),
      ],
      'list',
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select Send proposal' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Draft kickoff' }));
    await user.click(screen.getByRole('button', { name: 'Set assignee' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Grace Hopper' }));

    await waitFor(() => {
      expect(fakes.bulkUpdateObjectsAction.mock.calls).toEqual([
        [{ ids: ['task-1', 'task-2'], change: { patch: { assigneeUserId: 'user-2' } } }],
      ]);
    });
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('bulk moves selected tasks to a project from list view', async () => {
    const user = userEvent.setup();
    render(
      <TaskBoard
        rows={[
          task({ id: 'task-1', canonicalName: 'Send proposal' }),
          task({ id: 'task-2', canonicalName: 'Draft kickoff' }),
        ]}
        columns={['backlog', 'open', 'doing', 'blocked', 'done', 'cancelled']}
        selectedTaskId={null}
        view="list"
        members={[]}
        projects={[{ id: 'project-new', label: 'Clover redesign' }]}
        totalCount={2}
        nextCursor={null}
        initialProjectsHydrated
      />,
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select Send proposal' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Draft kickoff' }));
    await user.click(screen.getByRole('button', { name: 'Set project' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Clover redesign' }));

    await waitFor(() => {
      expect(fakes.bulkUpdateObjectsAction.mock.calls).toEqual([
        [{ ids: ['task-1', 'task-2'], change: { projectId: 'project-new' } }],
      ]);
    });
  });

  it('shows a bulk edit at once and restores only the tasks that failed', async () => {
    const user = userEvent.setup();
    let finish!: (value: { error: string; failedItemIds: string[] }) => void;
    fakes.bulkUpdateObjectsAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderBoard(
      null,
      [
        task({ id: 'task-1', canonicalName: 'Send proposal' }),
        task({ id: 'task-2', canonicalName: 'Draft kickoff' }),
      ],
      'list',
    );
    const priority = (name: string) =>
      screen.getByRole('button', { name: `Priority for ${name}` }).textContent;

    await user.click(screen.getByRole('checkbox', { name: 'Select Send proposal' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Draft kickoff' }));
    await user.click(screen.getByRole('button', { name: 'Set priority' }));
    await user.click(await screen.findByRole('menuitem', { name: 'P1' }));

    await waitFor(() => {
      expect(priority('Send proposal')).toContain('P1');
      expect(priority('Draft kickoff')).toContain('P1');
    });
    await act(async () => {
      finish({ error: '1 of 2 updates failed.', failedItemIds: ['task-2'] });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(priority('Draft kickoff')).toContain('P2');
    });
    expect(priority('Send proposal')).toContain('P1');
  });

  it('shows a list edit before the server answers and restores it on failure', async () => {
    const user = userEvent.setup();
    let finish!: (value: { error: string }) => void;
    fakes.updateObjectAction.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    renderBoard(null, [task({ status: 'todo' })], 'list');
    const status = () =>
      screen.getByRole('button', { name: 'Status for Send proposal' }).textContent;

    await user.click(screen.getByRole('button', { name: 'Status for Send proposal' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'doing');
    await waitFor(() => {
      expect(status()).toContain('In progress');
    });

    await act(async () => {
      finish({ error: 'Connection lost' });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(status()).toContain('Open');
    });
  });

  it.each(['kanban', 'list'] as const)(
    'stops loading older %s tasks after a failure until the reader retries',
    async (view) => {
      const user = userEvent.setup();
      vi.stubGlobal('IntersectionObserver', IntersectingObserver);
      fakes.loadTaskRowsAction.mockRejectedValue(new Error('offline'));
      render(
        <TaskBoard
          rows={[task()]}
          columns={['todo', 'doing', 'done']}
          selectedTaskId={null}
          view={view}
          members={[]}
          totalCount={2}
          nextCursor="older-cursor"
        />,
      );

      if (view === 'kanban') await clickLoadMore(user);
      const retry = await screen.findByRole('button', { name: 'Try again' });
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
      expect(fakes.loadTaskRowsAction).toHaveBeenCalledTimes(1);

      fakes.loadTaskRowsAction.mockResolvedValue({
        rows: [task({ id: 'task-2', canonicalName: 'Older task' })],
        nextCursor: null,
      });
      await user.click(retry);
      expect(await screen.findByRole('link', { name: 'Older task' })).toBeTruthy();
      expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    },
  );

  it('does not load older history because kanban columns are short', async () => {
    vi.stubGlobal('IntersectionObserver', IntersectingObserver);
    render(
      <TaskBoard
        rows={[task()]}
        columns={['todo', 'doing', 'done']}
        selectedTaskId={null}
        view="kanban"
        members={[]}
        totalCount={500}
        nextCursor="older-cursor"
      />,
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(fakes.loadTaskRowsAction).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
  });

  it('ages an in-place close from the edit, then from the server close time', async () => {
    const user = userEvent.setup();
    const props = {
      columns: ['todo', 'doing', 'done', 'blocked', 'cancelled'],
      selectedTaskId: null,
      view: 'list' as const,
      members: [{ id: 'user-1', label: 'Ada Lovelace' }],
      totalCount: 1,
      nextCursor: null,
    };
    const updatedAt = new Date('2026-06-01T10:00:00.000Z');
    const { rerender } = render(
      <TaskBoard {...props} rows={[task({ status: 'todo', updatedAt })]} />,
    );

    await user.click(screen.getByRole('button', { name: 'Status for Send proposal' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'done');
    await waitFor(() => {
      expect(document.querySelector('time')?.textContent).toStartWith('Done ');
    });
    expect(
      Date.now() - new Date(document.querySelector('time')?.dateTime ?? 0).getTime(),
    ).toBeLessThan(60_000);

    const closedAt = new Date('2026-06-02T09:00:00.000Z');
    rerender(
      <TaskBoard
        {...props}
        rows={[task({ status: 'done', updatedAt: closedAt, completedAt: closedAt })]}
      />,
    );
    await waitFor(() => {
      expect(document.querySelector('time')?.dateTime).toBe(closedAt.toISOString());
    });
  });

  it('keeps saved status patches visible until refreshed rows catch up', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TaskBoard
        rows={[task({ status: 'todo' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="list"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Status for Send proposal' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'doing');
    await waitFor(() => {
      expect(fakes.updateObjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        status: 'doing',
      });
    });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Status for Send proposal' }).textContent,
      ).toContain('In progress');
    });

    rerender(
      <TaskBoard
        rows={[task({ status: 'doing' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="list"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Status for Send proposal' }).textContent,
      ).toContain('In progress');
    });

    rerender(
      <TaskBoard
        rows={[task({ status: 'done' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="list"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );

    expect(screen.getByRole('button', { name: 'Status for Send proposal' }).textContent).toContain(
      'Done',
    );
  });

  it('keeps the latest repeated status edit visible before refreshed rows arrive', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <TaskBoard
        rows={[task({ status: 'todo' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="list"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Status for Send proposal' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'doing');
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Status for Send proposal' }).textContent,
      ).toContain('In progress');
    });

    await user.click(screen.getByRole('button', { name: 'Status for Send proposal' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'done');
    await waitFor(() => {
      expect(fakes.updateObjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        status: 'done',
      });
    });

    rerender(
      <TaskBoard
        rows={[task({ status: 'doing' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="list"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Status for Send proposal' }).textContent).toContain(
      'Done',
    );

    rerender(
      <TaskBoard
        rows={[task({ status: 'done' })]}
        columns={['todo', 'doing', 'done', 'blocked', 'cancelled']}
        selectedTaskId={null}
        view="list"
        members={[{ id: 'user-1', label: 'Ada Lovelace' }]}
        totalCount={1}
        nextCursor={null}
      />,
    );
    expect(screen.getByRole('button', { name: 'Status for Send proposal' }).textContent).toContain(
      'Done',
    );
  });
});
