import type * as objects from '@timeline/shared/objects/types';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
import type { ReactNode } from 'react';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  refresh: vi.fn(),
  push: vi.fn(),
  confirm: vi.fn(),
  bulkArchiveObjectsAction: vi.fn(),
  loadObjectRowsAction: vi.fn(),
  updateObjectAction: vi.fn(),
  bulkUpdateObjectsAction: vi.fn(),
  notifyAction: vi.fn(),
  notifyError: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: fakes.refresh, push: fakes.push }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/components/ui/app-dialog'),
  () => ({
    useAppDialog: () => ({ confirm: fakes.confirm }),
  }),
  () => import('@/components/ui/app-dialog'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({
    // Bun links all named exports, including actions this suite must never invoke.
    searchObjectsAction: vi.fn(() => {
      throw new Error('Unexpected searchObjectsAction call in this test');
    }),
    searchAddableObjectsAction: vi.fn(() => {
      throw new Error('Unexpected searchAddableObjectsAction call in this test');
    }),
    loadTaskRowsAction: vi.fn(() => {
      throw new Error('Unexpected loadTaskRowsAction call in this test');
    }),
    createObjectAction: vi.fn(() => {
      throw new Error('Unexpected createObjectAction call in this test');
    }),
    setTaskCategoryAction: vi.fn(() => {
      throw new Error('Unexpected setTaskCategoryAction call in this test');
    }),
    undoTaskCategoryChangeAction: vi.fn(() => {
      throw new Error('Unexpected undoTaskCategoryChangeAction call in this test');
    }),
    resetTaskCategoryAction: vi.fn(() => {
      throw new Error('Unexpected resetTaskCategoryAction call in this test');
    }),
    retryTaskCategoryAction: vi.fn(() => {
      throw new Error('Unexpected retryTaskCategoryAction call in this test');
    }),
    setTaskProjectAction: vi.fn(() => {
      throw new Error('Unexpected setTaskProjectAction call in this test');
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
    loadTaskPrimaryProjectsAction: vi.fn(() => {
      throw new Error('Unexpected loadTaskPrimaryProjectsAction call in this test');
    }),
    unarchiveObjectAction: vi.fn(() => {
      throw new Error('Unexpected unarchiveObjectAction call in this test');
    }),
    archiveObjectAction: vi.fn(() => {
      throw new Error('Unexpected archiveObjectAction call in this test');
    }),
    pinObjectAction: vi.fn(() => {
      throw new Error('Unexpected pinObjectAction call in this test');
    }),
    unpinObjectAction: vi.fn(() => {
      throw new Error('Unexpected unpinObjectAction call in this test');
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
    createNoteAction: vi.fn(() => {
      throw new Error('Unexpected createNoteAction call in this test');
    }),
    updateNoteAction: vi.fn(() => {
      throw new Error('Unexpected updateNoteAction call in this test');
    }),
    deleteNoteAction: vi.fn(() => {
      throw new Error('Unexpected deleteNoteAction call in this test');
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
    loadTaskCategoryStatesAction: vi.fn(() => {
      throw new Error('Unexpected loadTaskCategoryStatesAction call in this test');
    }),
    bulkArchiveObjectsAction: fakes.bulkArchiveObjectsAction,
    updateObjectAction: fakes.updateObjectAction,
    loadObjectRowsAction: fakes.loadObjectRowsAction,
  }),
  () => import('@/app/actions/objects'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/bulk-updates'),
  () => ({ bulkUpdateObjectsAction: fakes.bulkUpdateObjectsAction }),
  () => import('@/app/actions/bulk-updates'),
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
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async (options: { run: () => Promise<{ error?: string }> }) => {
      fakes.notifyAction(options);
      return options.run();
    },
    notifyError: (id: string, message: string) => {
      fakes.notifyError(id, message);
    },
  }),
  () => import('@/lib/notify'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement } = await import('react');
const { WorkspaceTimezoneProvider } = await import('@/components/workspace-timezone-context');

const { ObjectCleanupList } = await import('./object-cleanup-list.js');

function object(input: Partial<objects.ObjectRow> = {}): objects.ObjectRow {
  return {
    id: 'object-1',
    type: 'task',
    canonicalName: 'Legacy suggested cleanup row',
    status: 'suggested',
    stage: null,
    priority: null,
    ownerUserId: null,
    assigneeUserId: null,
    dueAt: null,
    agentSuggested: true,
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

describe('ObjectCleanupList', () => {
  beforeEach(() => {
    cleanup();
    vi.clearAllMocks();
    fakes.confirm.mockResolvedValue(false);
    fakes.bulkArchiveObjectsAction.mockResolvedValue({ ok: true });
    fakes.updateObjectAction.mockResolvedValue({ ok: true });
    fakes.bulkUpdateObjectsAction.mockReset();
    fakes.bulkUpdateObjectsAction.mockResolvedValue({ ok: true });
  });

  it('retries the same cursor after the first continuation fails', async () => {
    fakes.loadObjectRowsAction
      .mockResolvedValueOnce({ error: 'Try loading again', rows: [], nextCursor: null })
      .mockResolvedValueOnce({
        rows: [object({ id: 'object-2', canonicalName: 'Next object' })],
        nextCursor: null,
      });
    const user = userEvent.setup();
    render(<ObjectCleanupList rows={[object()]} typeLabels={{ task: 'Task' }} nextCursor="next" />);

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await user.click(await screen.findByRole('button', { name: 'Try again' }));

    expect(await screen.findByText('Next object')).toBeTruthy();
    expect(fakes.loadObjectRowsAction.mock.calls).toEqual([
      [{ cursor: 'next' }],
      [{ cursor: 'next' }],
    ]);
  });

  it('renders active groups of every type before closed history', () => {
    render(
      <ObjectCleanupList
        rows={[
          object({ id: 'task-active', status: 'open' }),
          object({ id: 'project-active', type: 'project', status: 'active' }),
          object({ id: 'task-closed', status: 'done' }),
        ]}
        typeLabels={{ task: 'Task', project: 'Project' }}
      />,
    );

    expect(screen.getAllByRole('button', { name: /^(Task|Project)( · Closed)? 1$/ })).toEqual([
      screen.getByRole('button', { name: 'Task 1' }),
      screen.getByRole('button', { name: 'Project 1' }),
      screen.getByRole('button', { name: 'Task · Closed 1' }),
    ]);
  });

  it('does not render legacy agentSuggested badges on object rows', () => {
    render(<ObjectCleanupList rows={[object()]} typeLabels={{ task: 'Task' }} />);

    expect(screen.getByRole('link', { name: 'Legacy suggested cleanup row' })).toBeTruthy();
    // Legacy `suggested` tasks show under the board's Backlog column.
    expect(screen.getByText('Backlog')).toBeTruthy();
    expect(screen.queryByText('Suggested')).toBeNull();
  });

  it('shows missing due state only for schedulable objects', () => {
    render(
      <ObjectCleanupList
        rows={[
          object({ id: 'task-1', canonicalName: 'Task without date' }),
          object({ id: 'person-1', type: 'person', canonicalName: 'Person record' }),
        ]}
        typeLabels={{ task: 'Task', person: 'People' }}
      />,
    );

    expect(screen.getAllByText('No due date')).toHaveLength(1);
  });

  it('prefills the workspace day on object list deadlines', async () => {
    const user = userEvent.setup();
    const dueAt = new Date('2026-11-30T22:15:00.000Z');
    render(
      <WorkspaceTimezoneProvider timezone="Europe/Helsinki">
        <ObjectCleanupList
          rows={[object({ canonicalName: 'Cross-midnight task', status: 'doing', dueAt })]}
          typeLabels={{ task: 'Task' }}
        />
      </WorkspaceTimezoneProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Due date for Cross-midnight task' }));
    expect(screen.getByLabelText<HTMLInputElement>('Due date').value).toBe('2026-12-01');
    await user.click(screen.getByRole('button', { name: 'Apply' }));
    expect(fakes.updateObjectAction).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Due date')).toBeNull();
  });

  it('opens a row preview without losing filters and exposes a shareable title link', async () => {
    const user = userEvent.setup();
    render(
      <ObjectCleanupList
        rows={[object({ id: 'object-1', canonicalName: 'First object' })]}
        typeLabels={{ task: 'Task' }}
        returnTo="/app/objects?type=task&q=First&object=old"
      />,
    );
    expect(screen.getByRole('link', { name: 'First object' }).getAttribute('href')).toBe(
      '/app/objects?type=task&q=First&object=object-1',
    );
    await user.click(screen.getByRole('button', { name: 'Preview First object' }));
    expect(fakes.push).toHaveBeenCalledWith('/app/objects?type=task&q=First&object=object-1', {
      scroll: false,
    });
  });

  it('keeps preview highlighting independent from bulk action selection', async () => {
    const user = userEvent.setup();
    render(
      <ObjectCleanupList
        rows={[object({ id: 'object-1', canonicalName: 'Previewed object' })]}
        typeLabels={{ task: 'Task' }}
        selectedObjectId="object-1"
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Select Task' }));
    const checkbox = screen.getByRole<HTMLInputElement>('checkbox', {
      name: 'Select Previewed object',
    });
    expect(checkbox.checked).toBe(false);
    expect(screen.queryByRole('status', { name: '1 object selected' })).toBeNull();
    await user.click(checkbox);
    expect(checkbox.checked).toBe(true);
    expect(screen.getByRole('status', { name: '1 object selected' })).toBeTruthy();
    await user.click(checkbox);
    expect(checkbox.checked).toBe(false);
    expect(screen.queryByRole('status', { name: '1 object selected' })).toBeNull();
  });

  it('bulk sets a field on every selected object', async () => {
    const user = userEvent.setup();
    render(
      <ObjectCleanupList
        rows={[
          object({ id: 'object-1', canonicalName: 'Draft launch plan', status: 'open' }),
          object({ id: 'object-2', canonicalName: 'Book venue', status: 'open' }),
        ]}
        typeLabels={{ task: 'Task' }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Select Task' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Draft launch plan' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Book venue' }));
    await user.click(screen.getByRole('button', { name: 'Set priority' }));
    await user.click(await screen.findByRole('menuitem', { name: 'P1' }));

    await waitFor(() => {
      expect(fakes.bulkUpdateObjectsAction.mock.calls).toEqual([
        [{ ids: ['object-1', 'object-2'], change: { patch: { priority: 1 } } }],
      ]);
    });
  });

  it('explains fields that do not fit a mixed selection instead of skipping rows', async () => {
    const user = userEvent.setup();
    render(
      <ObjectCleanupList
        rows={[
          object({ id: 'object-1', canonicalName: 'Draft launch plan', status: 'open' }),
          object({ id: 'object-2', type: 'person', canonicalName: 'Ada', status: 'active' }),
        ]}
        typeLabels={{ task: 'Task', person: 'Person' }}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Select Task' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Draft launch plan' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Ada' }));
    await user.click(screen.getByRole('button', { name: 'Set status' }));

    expect(await screen.findByText('Select objects of one type to set status.')).toBeTruthy();
    expect(screen.queryByRole('menuitem')).toBeNull();
    expect(fakes.bulkUpdateObjectsAction).not.toHaveBeenCalled();
  });

  it('does not expose a disabled merge action as a keyboard-activatable link', async () => {
    const user = userEvent.setup();
    render(
      <ObjectCleanupList
        rows={[
          object({ id: 'object-1', canonicalName: 'First object' }),
          object({ id: 'object-2', canonicalName: 'Second object' }),
        ]}
        typeLabels={{ task: 'Task' }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Select Task' }));

    expect(screen.queryByRole('link', { name: 'Merge' })).toBeNull();
    expect(screen.queryByText('Merge')).toBeNull();

    await user.click(screen.getByRole('checkbox', { name: 'Select First object' }));
    expect(screen.getByRole('status', { name: '1 object selected' }).textContent).toBe(
      '1 object selected',
    );
    expect(screen.getByText('Merge').getAttribute('aria-disabled')).toBe('true');
    expect(screen.queryByRole('link', { name: 'Merge' })).toBeNull();

    await user.click(screen.getByRole('checkbox', { name: 'Select Second object' }));
    expect(screen.getByRole('status', { name: '2 objects selected' }).textContent).toBe(
      '2 objects selected',
    );
    expect(screen.getByRole('link', { name: 'Merge' }).getAttribute('href')).toContain(
      '/app/objects/merge?ids=object-1%2Cobject-2',
    );
  });

  it('edits displayed metadata optimistically from quiet row triggers', async () => {
    const user = userEvent.setup();
    render(<ObjectCleanupList rows={[object()]} typeLabels={{ task: 'Task' }} />);

    await user.click(
      screen.getByRole('button', { name: 'Status for Legacy suggested cleanup row' }),
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'doing');

    expect(fakes.updateObjectAction).toHaveBeenCalledWith({
      id: 'object-1',
      status: 'doing',
    });
    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Status for Legacy suggested cleanup row' }).textContent,
      ).toContain('In progress');
    });
  });

  it('rolls failed metadata edits back and reports the row error', async () => {
    const user = userEvent.setup();
    fakes.updateObjectAction.mockResolvedValueOnce({ error: 'Connection lost' });
    render(<ObjectCleanupList rows={[object()]} typeLabels={{ task: 'Task' }} />);

    await user.click(
      screen.getByRole('button', { name: 'Priority for Legacy suggested cleanup row' }),
    );
    await user.selectOptions(screen.getByRole('combobox', { name: 'Priority' }), '1');

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Priority for Legacy suggested cleanup row' })
          .textContent,
      ).toContain('No priority');
      expect(fakes.notifyAction).toHaveBeenCalledWith(
        expect.objectContaining({
          error: 'Couldn’t update priority',
        }),
      );
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows when closed work closed and when other records last changed', () => {
    render(
      <ObjectCleanupList
        rows={[
          object({
            id: 'task-done',
            canonicalName: 'Ship billing fix',
            status: 'done',
            updatedAt: new Date('2026-06-05T10:00:00.000Z'),
            completedAt: new Date('2026-06-03T10:00:00.000Z'),
          }),
          object({
            id: 'task-open',
            canonicalName: 'Draft launch notes',
            status: 'todo',
            updatedAt: new Date('2026-06-04T10:00:00.000Z'),
          }),
        ]}
        typeLabels={{ task: 'Task' }}
      />,
    );

    const times = Array.from(document.querySelectorAll('time'));
    const done = times.find((time) => time.dateTime === '2026-06-03T10:00:00.000Z');
    const open = times.find((time) => time.dateTime === '2026-06-04T10:00:00.000Z');
    expect(done?.textContent).toStartWith('Done ');
    expect(open?.textContent).toStartWith('Updated ');
    expect(times.some((time) => time.dateTime === '2026-06-05T10:00:00.000Z')).toBe(false);
  });

  it('keeps default people statuses out of directory rows', () => {
    render(
      <ObjectCleanupList
        rows={[
          object({ id: 'person-1', type: 'person', canonicalName: 'Ada Lovelace', status: 'open' }),
          object({
            id: 'person-2',
            type: 'person',
            canonicalName: 'Grace Hopper',
            status: 'archived',
          }),
        ]}
        typeLabels={{ person: 'People' }}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Status for Ada Lovelace' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Status for Grace Hopper' })).toBeTruthy();
    expect(screen.getAllByText(/^Updated /)).toHaveLength(2);
  });

  it('times a status closed in place before refreshed rows arrive', async () => {
    const user = userEvent.setup();
    render(
      <ObjectCleanupList
        rows={[
          object({
            id: 'task-open',
            canonicalName: 'Draft launch notes',
            status: 'todo',
            updatedAt: new Date('2026-06-04T10:00:00.000Z'),
          }),
        ]}
        typeLabels={{ task: 'Task' }}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Status for Draft launch notes' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Status' }), 'done');

    await waitFor(() => {
      expect(document.querySelector('time')?.textContent).toStartWith('Done ');
    });
    const shown = new Date(document.querySelector('time')?.dateTime ?? 0).getTime();
    expect(Date.now() - shown).toBeLessThan(60_000);
  });

  it('shows a change made elsewhere at its recorded time when refreshed rows arrive', () => {
    const changedAt = new Date('2026-06-03T10:00:00.000Z');
    const { rerender } = render(
      <ObjectCleanupList
        rows={[object({ id: 'task-1', canonicalName: 'Draft launch notes', status: 'todo' })]}
        typeLabels={{ task: 'Task' }}
      />,
    );

    rerender(
      <ObjectCleanupList
        rows={[
          object({
            id: 'task-1',
            canonicalName: 'Draft launch notes',
            status: 'doing',
            updatedAt: changedAt,
          }),
        ]}
        typeLabels={{ task: 'Task' }}
      />,
    );

    const time = document.querySelector('time');
    expect(time?.textContent).toStartWith('Updated ');
    expect(time?.dateTime).toBe(changedAt.toISOString());
  });
});
