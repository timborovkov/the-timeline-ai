import { QueryClient, QueryClientProvider, type InfiniteData } from '@tanstack/react-query';
import { act, cleanup, render } from '@testing-library/react';
import { expect, vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
import type { PropsWithChildren } from 'react';

import { useTimelineInfiniteQuery } from '@/hooks/use-paginated-queries';
import { queryKeys } from '@/lib/query-keys';
import type { TimelinePage } from '@/lib/timeline-types';
// Test environment: happy-dom

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function page(mode: 'moments' | 'events'): TimelinePage {
  return {
    mode,
    ...(mode === 'moments' ? { headers: [] } : {}),
    items: [],
    nextCursor: null,
    authors: {},
    audioUrls: {},
    impactItems: {},
    artifactClusters: {},
    capturedFiles: {},
  };
}

function Probe({ initialPage }: { initialPage: TimelinePage }) {
  useTimelineInfiniteQuery({ mode: 'moments' }, initialPage, { enabled: false });
  return null;
}

describe('useTimelineInfiniteQuery', () => {
  it('stores a server page under its own mode when the client toggle disagrees after Back', async () => {
    vi.stubGlobal('fetch', vi.fn());
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: PropsWithChildren) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const moments = page('moments');
    const view = render(<Probe initialPage={moments} />, { wrapper });

    // Back restores an All events address while the toggle still says Moments.
    const events = page('events');
    await act(async () => {
      view.rerender(<Probe initialPage={events} />);
      await Promise.resolve();
    });

    const momentsData = client.getQueryData<InfiniteData<TimelinePage>>(
      queryKeys.timeline({
        author: undefined,
        from: undefined,
        to: undefined,
        source: undefined,
        origin: undefined,
        impact: undefined,
        event: undefined,
        moment: undefined,
        mode: 'moments',
      }),
    );
    expect(momentsData?.pages[0]).toBe(moments);
    const eventsData = client.getQueryData<InfiniteData<TimelinePage>>(
      queryKeys.timeline({
        author: undefined,
        from: undefined,
        to: undefined,
        source: undefined,
        origin: undefined,
        impact: undefined,
        event: undefined,
        moment: undefined,
        mode: 'events',
      }),
    );
    expect(eventsData?.pages[0]).toBe(events);
  });
});
