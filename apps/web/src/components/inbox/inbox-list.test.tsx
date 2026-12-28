import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import type { ReactNode } from 'react';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  loadNotificationsPageAction: vi.fn(),
  loadMeetingsPageAction: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/app/actions/collection-pages'),
  () => fakes,
  () => import('@/app/actions/collection-pages'),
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
      items.map((item, index) => (
        <div key={getItemKey(item, index)}>{renderItem(item, index)}</div>
      )),
  }),
  () => import('@/components/collections/virtual-list'),
);

const { cleanup, render, screen } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { InboxReadProvider } = await import('./inbox-read-state.js');
const { InboxList } = await import('./inbox-list.js');

function notification(id: string, summary: string) {
  return {
    id,
    kind: 'mention',
    summary,
    entityId: null,
    agentSuggestionId: null,
    payload: null,
    createdAt: '2026-06-01T10:00:00.000Z',
    readAt: null,
  };
}

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      readonly observe = vi.fn();
      readonly disconnect = vi.fn();
      readonly unobserve = vi.fn();
    },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('InboxList', () => {
  it('keeps loaded notifications and offers a retry when the connection drops', async () => {
    const user = userEvent.setup();
    fakes.loadNotificationsPageAction.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(
      <InboxList
        initialRows={[notification('n-1', 'Ada mentioned you')]}
        nextOffset={1}
        unreadOnly={false}
        matchingCount={2}
        totalCount={2}
      />,
      { wrapper: InboxReadProvider },
    );

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getByText('Ada mentioned you')).toBeTruthy();

    fakes.loadNotificationsPageAction.mockResolvedValueOnce({
      rows: [notification('n-2', 'Grace assigned you a task')],
      nextOffset: null,
    });
    await user.click(retry);
    expect(await screen.findByText('Grace assigned you a task')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});
