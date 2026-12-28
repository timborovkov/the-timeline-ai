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
const { MeetingCapturesList } = await import('./meeting-captures-list.js');

function meeting(id: string, title: string) {
  return {
    id,
    title,
    platform: 'google_meet',
    status: 'completed',
    createdAt: '2026-06-01T10:00:00.000Z',
    scheduledStartAt: null,
    pinned: false,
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

describe('MeetingCapturesList', () => {
  it('keeps loaded meetings and offers a retry when the connection drops', async () => {
    const user = userEvent.setup();
    fakes.loadMeetingsPageAction.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    render(
      <MeetingCapturesList
        initialMeetings={[meeting('m-1', 'Kickoff call')]}
        nextCursor="older"
        query=""
        filter="all"
        hasActiveFilters={false}
        clearHref="/app/meetings"
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    const retry = await screen.findByRole('button', { name: 'Try again' });
    expect(screen.getAllByText('Kickoff call').length).toBeGreaterThan(0);

    fakes.loadMeetingsPageAction.mockResolvedValueOnce({
      meetings: [meeting('m-2', 'Budget review')],
      nextCursor: null,
    });
    await user.click(retry);
    expect((await screen.findAllByText('Budget review')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });
});
