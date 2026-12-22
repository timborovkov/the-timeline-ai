import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  refresh: vi.fn(),
  searchObjectsAction: vi.fn(),
  setTaskProjectAction: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: fakes.refresh }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({
    searchObjectsAction: fakes.searchObjectsAction,
    setTaskProjectAction: fakes.setTaskProjectAction,
  }),
  () => import('@/app/actions/objects'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async ({ run }: { run: () => Promise<{ error?: string }> }) => run(),
  }),
  () => import('@/lib/notify'),
);

const { act, cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { TaskProjectSelect } = await import('./task-project-select.js');

describe('TaskProjectSelect', () => {
  beforeEach(() => {
    fakes.refresh.mockReset();
    fakes.searchObjectsAction.mockReset();
    fakes.searchObjectsAction.mockResolvedValue({ results: [] });
    fakes.setTaskProjectAction.mockReset();
  });

  afterEach(cleanup);

  it('keeps the selector pending until the project mutation settles', async () => {
    let resolveMutation: (value: { ok: true }) => void = () => undefined;
    fakes.setTaskProjectAction.mockReturnValue(
      new Promise<{ ok: true }>((resolve) => {
        resolveMutation = resolve;
      }),
    );
    render(
      <TaskProjectSelect
        taskId="task-1"
        projectId={null}
        projects={[{ id: 'project-1', label: 'Clover website redesign' }]}
      />,
    );

    const selector = screen.getByRole('button', { name: 'Task project: No project' });
    await userEvent.click(selector);
    await userEvent.click(screen.getByRole('button', { name: 'Clover website redesign' }));

    expect((selector as HTMLButtonElement).disabled).toBe(true);
    expect(fakes.setTaskProjectAction).toHaveBeenCalledWith({
      id: 'task-1',
      projectId: 'project-1',
    });

    act(() => {
      resolveMutation({ ok: true });
    });
    await waitFor(() => {
      expect((selector as HTMLButtonElement).disabled).toBe(false);
    });
    // The revalidating action response already carries the re-render; no second GET.
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('exposes the selected project through the trigger and option semantics', async () => {
    render(
      <TaskProjectSelect
        taskId="task-1"
        projectId="project-1"
        currentProjectLabel="Clover website redesign"
        projects={[{ id: 'project-1', label: 'Clover website redesign' }]}
      />,
    );

    const selector = screen.getByRole('button', {
      name: 'Task project: Clover website redesign',
    });
    await userEvent.click(selector);

    expect(screen.getByRole('status').textContent).toBe(
      '1 project shown. Search to find other projects.',
    );
    expect(
      screen.getByRole('button', { name: 'Clover website redesign' }).getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('announces a failed remote search and lets the user retry it', async () => {
    fakes.searchObjectsAction.mockRejectedValueOnce(new Error('search unavailable'));
    fakes.searchObjectsAction.mockResolvedValueOnce({
      results: [
        {
          id: 'project-1',
          type: 'project',
          canonicalName: 'Clover website redesign',
        },
      ],
    });
    render(<TaskProjectSelect taskId="task-1" projectId={null} projects={[]} />);

    await userEvent.click(screen.getByRole('button', { name: 'Task project: No project' }));
    const search = screen.getByRole('searchbox', { name: 'Search task projects' });
    await userEvent.type(search, 'Fa');

    expect(screen.getByRole('status').textContent).toBe('Searching projects…');
    await screen.findByRole('alert');
    expect(screen.getByRole('status').textContent).toBe('Project search failed.');

    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(screen.getByRole('status').textContent).toBe('Searching projects…');
    expect(await screen.findByRole('button', { name: 'Clover website redesign' })).toBeTruthy();
  });

  it('announces when a remote search has no matching projects', async () => {
    render(<TaskProjectSelect taskId="task-1" projectId={null} projects={[]} />);

    await userEvent.click(screen.getByRole('button', { name: 'Task project: No project' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search task projects' }), 'Fa');

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('No matching projects.');
    });
  });

  it('does not count a preserved selected project as a search match', async () => {
    render(
      <TaskProjectSelect
        taskId="task-1"
        projectId="project-1"
        currentProjectLabel="Alpha launch"
        projects={[{ id: 'project-1', label: 'Alpha launch' }]}
      />,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Task project: Alpha launch' }));
    await userEvent.type(screen.getByRole('searchbox', { name: 'Search task projects' }), 'zz');

    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toBe('No matching projects.');
    });
    expect(screen.getByRole('button', { name: 'Alpha launch' })).toBeTruthy();
  });

  it('restores selector focus after a failed project update', async () => {
    fakes.setTaskProjectAction.mockResolvedValue({ error: 'Project update failed' });
    render(
      <TaskProjectSelect
        taskId="task-1"
        projectId={null}
        projects={[{ id: 'project-1', label: 'Clover website redesign' }]}
      />,
    );

    const selector = screen.getByRole('button', { name: 'Task project: No project' });
    await userEvent.click(selector);
    await userEvent.click(screen.getByRole('button', { name: 'Clover website redesign' }));

    await waitFor(() => {
      expect((selector as HTMLButtonElement).disabled).toBe(false);
      expect(document.activeElement).toBe(selector);
    });
    expect(fakes.setTaskProjectAction).toHaveBeenCalledWith({
      id: 'task-1',
      projectId: 'project-1',
    });
  });
});
