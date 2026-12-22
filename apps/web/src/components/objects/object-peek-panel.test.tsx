import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
import type { ComponentProps } from 'react';
// Test environment: happy-dom

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/pins'),
  () => ({ pinTargetAction: vi.fn(), unpinTargetAction: vi.fn() }),
  () => import('@/app/actions/pins'),
);

const { act, cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { ObjectPeekPanel } = await import('./object-peek-panel');

type PeekProps = ComponentProps<typeof ObjectPeekPanel>;

const task = {
  id: 'task-1',
  teamId: 'team-1',
  type: 'task',
  canonicalName: 'Send proposal',
  aliases: [],
  metadata: {},
  status: 'todo',
  stage: null,
  priority: 2,
  ownerUserId: 'user-1',
  assigneeUserId: null,
  dueAt: null,
  sourceEventId: null,
  agentSuggested: false,
  taskCategory: null,
  taskCategoryMode: null,
  taskCategorySource: null,
  taskCategoryStatus: null,
  taskCategoryUpdatedAt: null,
  archivedAt: null,
  createdAt: new Date('2026-06-01T10:00:00.000Z'),
  updatedAt: new Date('2026-06-01T10:00:00.000Z'),
} as unknown as PeekProps['task'];

function renderPeek(onUpdate: PeekProps['onUpdate']) {
  const noop = () => undefined;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <ObjectPeekPanel
        task={task}
        initialPinned={false}
        columns={['todo', 'doing', 'done']}
        members={[]}
        projects={[]}
        primaryProject={null}
        closeHref="/app/tasks"
        objectHref="/app/objects/task-1"
        onUpdate={onUpdate}
        onProjectChange={noop}
        onProjectChangeCommitted={noop}
        onProjectChangeReverted={noop}
      />
    </QueryClientProvider>,
  );
}

function priorityControl() {
  return screen.getByRole('button', { name: 'Task priority' });
}

describe('ObjectPeekPanel', () => {
  afterEach(() => {
    cleanup();
  });

  it('shows a priority edit at once and rolls it back with an error when the save fails', async () => {
    const user = userEvent.setup();
    let finish: (result: { error: string }) => void = () => undefined;
    const onUpdate = vi.fn(
      () =>
        new Promise<{ error: string }>((resolve) => {
          finish = resolve;
        }),
    );
    renderPeek(onUpdate);

    expect(priorityControl().textContent).toContain('P2');
    await user.click(priorityControl());
    await user.selectOptions(screen.getByDisplayValue('P2'), '1');

    await waitFor(() => {
      expect(priorityControl().textContent).toContain('P1');
    });
    expect(onUpdate).toHaveBeenCalledWith('task-1', { priority: 1 });

    act(() => {
      finish({ error: 'Priority is locked' });
    });

    await waitFor(() => {
      expect(priorityControl().textContent).toContain('P2');
    });
    expect(screen.getByText('Priority is locked')).toBeTruthy();
  });
});
