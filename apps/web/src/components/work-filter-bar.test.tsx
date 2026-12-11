import type { WorkFilterState } from '@timeline/shared/work-filters';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

// Test environment: happy-dom

const replace = vi.hoisted(() => vi.fn());
const searchObjectsAction = vi.hoisted(() => vi.fn());

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ replace }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({ searchObjectsAction }),
  () => import('@/app/actions/objects'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { WorkFilterBar } = await import('./work-filter-bar.js');

const EMPTY_FILTERS: WorkFilterState = {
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
};

async function waitForMenuToClose(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole('menu')).toBeNull();
  });
}

async function openFilters(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const trigger = screen.getAllByRole('button', { name: /^Filters/ })[0];
  if (!trigger) throw new Error('Missing filter trigger');
  await user.click(trigger);
}

describe('WorkFilterBar', () => {
  afterEach(() => {
    cleanup();
    replace.mockReset();
    searchObjectsAction.mockReset();
  });

  it('debounces search changes and preserves hidden params unless a control clears them', async () => {
    const user = userEvent.setup();
    render(
      <WorkFilterBar
        mode="objects"
        basePath="/app/objects"
        filters={{ ...EMPTY_FILTERS, type: 'task' }}
        active
        resultCount={1}
        totalCount={1}
        hiddenParams={{ type: 'task' }}
        typeLabels={{ task: 'Tasks' }}
      />,
    );

    await user.type(screen.getByLabelText('Search'), 'proposal');
    expect(replace).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/app/objects?type=task&q=proposal', {
        scroll: false,
      });
    });

    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Type' }));
    await user.click(screen.getByRole('menuitem', { name: 'Any type' }));
    await waitForMenuToClose();
    await waitFor(() => {
      expect(replace).toHaveBeenLastCalledWith('/app/objects?q=proposal', { scroll: false });
    });
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
  });

  it('renders view controls and actions on the same toolbar row as search', () => {
    render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={EMPTY_FILTERS}
        active={false}
        resultCount={10}
        totalCount={10}
        viewControls={<nav aria-label="Task view">list</nav>}
        actions={<button type="button">Add item</button>}
      />,
    );

    const search = screen.getByLabelText('Search');
    const view = screen.getByRole('navigation', { name: 'Task view' });
    const addItem = screen.getByRole('button', { name: 'Add item' });
    expect(search.closest('.flex.min-h-11')).toBe(view.closest('.flex.min-h-11'));
    expect(addItem.closest('.flex.min-h-11')).toBe(view.closest('.flex.min-h-11'));
  });

  it('submits multiple dropdown values as comma-separated filters', async () => {
    const user = userEvent.setup();
    render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={EMPTY_FILTERS}
        active={false}
        resultCount={10}
        totalCount={10}
        statusOptions={['todo', 'doing', 'done']}
      />,
    );

    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Status' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'todo' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'doing' }));
    await user.keyboard('{Escape}');
    await waitForMenuToClose();
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/app/tasks?status=todo%2Cdoing', { scroll: false });
    });
  });

  it('keeps server-matched projects whose canonical label does not contain the query', async () => {
    const user = userEvent.setup();
    searchObjectsAction.mockResolvedValue({
      results: [
        {
          id: '00000000-0000-4000-8000-000000000999',
          canonicalName: 'Legacy client migration',
          type: 'project',
        },
      ],
    });
    render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={EMPTY_FILTERS}
        active={false}
        resultCount={10}
        totalCount={10}
        projects={[{ id: '00000000-0000-4000-8000-000000000001', label: 'Preloaded project' }]}
      />,
    );

    await openFilters(user);
    const projectTrigger = screen.getByRole('button', { name: 'Project' });
    projectTrigger.focus();
    await user.keyboard('{Enter}');
    const projectSearch = screen.getByLabelText('Search project filters');
    await waitFor(() => {
      expect(document.activeElement).toBe(projectSearch);
    });
    await user.type(projectSearch, 'Apollo alias');
    await waitFor(() => {
      expect(searchObjectsAction).toHaveBeenCalledWith({ query: 'Apollo alias', type: 'project' });
    });
    expect(screen.getByRole('button', { name: 'Legacy client migration' })).toBeTruthy();
  });

  it('does not submit work filters while typing a project lookup', async () => {
    const user = userEvent.setup();
    searchObjectsAction.mockResolvedValue({ results: [] });
    render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={EMPTY_FILTERS}
        active={false}
        resultCount={10}
        totalCount={10}
      />,
    );

    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Project' }));
    await user.type(screen.getByLabelText('Search project filters'), 'Overflow');
    await new Promise((resolve) => setTimeout(resolve, 400));

    expect(replace).not.toHaveBeenCalled();
  });

  it('renders only the canonical cancelled status when both spellings are provided', async () => {
    const user = userEvent.setup();
    render(
      <WorkFilterBar
        mode="objects"
        basePath="/app/objects"
        filters={{ ...EMPTY_FILTERS, status: 'canceled,cancelled' }}
        active={false}
        resultCount={10}
        totalCount={10}
        statusOptions={['todo', 'cancelled', 'canceled']}
      />,
    );

    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Status' }));

    expect(screen.getByRole('menuitemcheckbox', { name: 'cancelled' })).toBeTruthy();
    expect(screen.queryByRole('menuitemcheckbox', { name: 'canceled' })).toBeNull();

    await user.keyboard('{Escape}');
    await waitForMenuToClose();
  });

  it('keeps date range controls collapsed until toggled, unless a range is active', async () => {
    const user = userEvent.setup();
    let view = render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={EMPTY_FILTERS}
        active={false}
        resultCount={10}
        totalCount={10}
      />,
    );

    await openFilters(user);
    const toggle = screen.getByRole('button', { name: 'Date ranges' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByLabelText('Due from').closest('[hidden]')).toBeTruthy();

    await user.click(toggle);

    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByLabelText('Due from').closest('[hidden]')).toBeNull();

    view.unmount();
    view = render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={EMPTY_FILTERS}
        active={false}
        resultCount={10}
        totalCount={10}
      />,
    );

    await openFilters(user);
    await user.selectOptions(screen.getByRole('combobox', { name: 'Due' }), 'range');

    expect(screen.getByRole('button', { name: 'Date ranges' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(screen.getByLabelText('Due from').closest('[hidden]')).toBeNull();

    view.unmount();
    view = render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={{ ...EMPTY_FILTERS, due: 'range' }}
        active
        resultCount={1}
        totalCount={10}
      />,
    );

    await openFilters(user);
    expect(screen.getByRole('button', { name: 'Date ranges' }).getAttribute('aria-expanded')).toBe(
      'true',
    );
    expect(screen.getByLabelText('Due from').closest('[hidden]')).toBeNull();

    view.rerender(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={EMPTY_FILTERS}
        active={false}
        resultCount={10}
        totalCount={10}
      />,
    );

    expect(screen.getByRole('button', { name: 'Date ranges' }).getAttribute('aria-expanded')).toBe(
      'false',
    );

    view.rerender(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={{ ...EMPTY_FILTERS, dueFrom: '2026-08-01' }}
        active
        resultCount={1}
        totalCount={10}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Date ranges' }).getAttribute('aria-expanded'),
      ).toBe('true');
    });
  });

  it('preserves hidden date range inputs when the range section is collapsed', async () => {
    const user = userEvent.setup();
    render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={{ ...EMPTY_FILTERS, due: 'range', dueFrom: '2026-08-01', dueTo: '2026-08-05' }}
        active
        resultCount={2}
        totalCount={10}
      />,
    );

    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Date ranges' }));
    await user.selectOptions(screen.getByRole('combobox', { name: 'Priority' }), '1');
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith(
        '/app/tasks?priority=1&due=range&dueFrom=2026-08-01&dueTo=2026-08-05',
        { scroll: false },
      );
    });
  });

  it('reopens active date range controls when filter props change after a manual collapse', async () => {
    const user = userEvent.setup();
    const activeFilters = { ...EMPTY_FILTERS, dueFrom: '2026-08-01' };
    const view = render(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={activeFilters}
        active
        resultCount={2}
        totalCount={10}
      />,
    );

    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Date ranges' }));

    expect(screen.getByRole('button', { name: 'Date ranges' }).getAttribute('aria-expanded')).toBe(
      'false',
    );

    view.rerender(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={{ ...activeFilters }}
        active
        resultCount={2}
        totalCount={10}
      />,
    );

    expect(screen.getByRole('button', { name: 'Date ranges' }).getAttribute('aria-expanded')).toBe(
      'false',
    );

    view.rerender(
      <WorkFilterBar
        mode="tasks"
        basePath="/app/tasks"
        filters={{ ...EMPTY_FILTERS, dueFrom: '2026-08-02' }}
        active
        resultCount={1}
        totalCount={10}
      />,
    );

    expect(screen.getByRole('button', { name: 'Date ranges' }).getAttribute('aria-expanded')).toBe(
      'true',
    );

    await user.type(screen.getByLabelText('Due to'), '2026-08-03');
    await waitFor(() => {
      expect(replace).toHaveBeenCalledWith('/app/tasks?dueFrom=2026-08-02&dueTo=2026-08-03', {
        scroll: false,
      });
    });
  });
});
