import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

import type { WebTimelineMomentDto } from '@/lib/timeline-moments';
import type { TimelineEvent, TimelinePage } from '@/lib/timeline-types';

type MomentHeader = NonNullable<TimelinePage['headers']>[number];
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  pages: [] as TimelinePage[],
  queryOverrides: {},
  useTimelineInfiniteQuery: vi.fn(),
  timelineList: vi.fn(),
  momentList: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/hooks/use-paginated-queries'),
  () => {
    return {
      useTimelineInfiniteQuery: (
        filters: Record<string, string | null | undefined>,
        initialPage: TimelinePage,
        options: { enabled?: boolean; timezone?: string },
      ) => {
        fakes.useTimelineInfiniteQuery(filters, initialPage, options);
        return {
          data: { pages: fakes.pages },
          fetchNextPage: vi.fn(),
          hasNextPage: false,
          isError: false,
          error: null,
          isFetchingNextPage: false,
          isFetchNextPageError: false,
          isRefetching: false,
          refetch: vi.fn(),
          ...fakes.queryOverrides,
        };
      },
    };
  },
  () => import('@/hooks/use-paginated-queries'),
);

await vi.mock(
  import.meta.resolve('@/components/timeline-list'),
  () => ({
    TimelineList: (props: {
      events: TimelineEvent[];
      mode?: 'moments' | 'events';
      serverMoments?: { id: string; title: string }[];
    }) => {
      fakes.timelineList(props);
      return createElement(
        'ol',
        null,
        (props.serverMoments ?? props.events).map((item) =>
          createElement('li', { key: item.id }, 'title' in item ? item.title : item.id),
        ),
      );
    },
  }),
  () => import('@/components/timeline-list'),
);

await vi.mock(
  import.meta.resolve('@/components/timeline-moment-list'),
  () => ({
    TimelineMomentList: (props: { headers: { id: string; title: string }[] }) => {
      fakes.momentList(props);
      return createElement(
        'ol',
        null,
        props.headers.map((header) => createElement('li', { key: header.id }, header.title)),
      );
    },
  }),
  () => import('@/components/timeline-moment-list'),
);

const { cleanup, fireEvent, render, screen } = await import('@testing-library/react');
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

const { TimelineFeed } = await import('./timeline-feed.js');

function timelineEvent(id: string, occurredAt = '2026-06-03T13:04:00.000Z'): TimelineEvent {
  return {
    id,
    teamId: 'team-1',
    authorUserId: null,
    source: 'meeting',
    contentText: id,
    contentAudioUrl: null,
    occurredAt,
    createdAt: occurredAt,
    visibility: 'team',
    visibilityUserIds: null,
    visibilityOwnerUserId: null,
    sourceMetadata: {},
  };
}

function page(items: TimelineEvent[], overrides: Partial<TimelinePage> = {}): TimelinePage {
  return {
    items,
    nextCursor: null,
    authors: {},
    audioUrls: {},
    impactItems: {},
    artifactClusters: {},
    capturedFiles: {},
    ...overrides,
  };
}

describe('TimelineFeed', () => {
  beforeEach(() => {
    fakes.pages = [];
    fakes.queryOverrides = {};
    fakes.useTimelineInfiniteQuery.mockClear();
    fakes.timelineList.mockClear();
    fakes.momentList.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('deduplicates focused events that reappear on later pages', () => {
    const focused = timelineEvent('focused', '2026-06-01T12:00:00.000Z');
    fakes.pages = [
      page([timelineEvent('newer', '2026-06-03T12:00:00.000Z'), focused]),
      page([focused, timelineEvent('older', '2026-05-30T12:00:00.000Z')]),
    ];

    const html = renderToStaticMarkup(
      createElement(TimelineFeed, {
        initialPage: page([]),
        filters: {},
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
      }),
    );

    expect(html.match(/<li>focused<\/li>/g)).toHaveLength(1);
    expect(html).toContain('<li>newer</li>');
    expect(html).toContain('<li>older</li>');
  });

  it('passes timezone into the infinite-query cache identity', () => {
    const initialPage = page([]);

    renderToStaticMarkup(
      createElement(TimelineFeed, {
        initialPage,
        filters: { from: '2026-06-22' },
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
        timezone: 'Europe/Tallinn',
      }),
    );

    expect(fakes.useTimelineInfiniteQuery).toHaveBeenCalledWith(
      { from: '2026-06-22', mode: 'moments' },
      initialPage,
      expect.objectContaining({ timezone: 'Europe/Tallinn' }),
    );
  });

  it('renders materialized headers across pages once each, with the deep-linked moment focused', () => {
    const header = (id: string, title: string): MomentHeader => ({
      id,
      momentId: `${id}-row`,
      anchorId: `tm-${id}`,
      kind: 'conversation',
      family: 'chat_session',
      eventClass: 'communication',
      visualWeight: 'story',
      source: 'telegram',
      sourceLabel: 'Telegram',
      actorLabel: 'Taylor',
      contextLabel: 'Launch',
      title,
      subtitle: null,
      preview: null,
      summary: null,
      aiGenerated: false,
      startedAt: '2026-06-03T12:00:00.000Z',
      endedAt: '2026-06-03T12:05:00.000Z',
      dateKey: '2026-06-03',
      eventCount: 2,
      metadata: { family: 'chat_session' },
    });
    fakes.pages = [
      page([], {
        headers: [header('moment:a', 'First'), header('moment:b', 'Second')],
        focusedMomentId: 'moment:b',
        pinnedMomentIds: ['moment:a'],
      }),
      page([], { headers: [header('moment:b', 'Second'), header('moment:c', 'Third')] }),
    ];

    const html = renderToStaticMarkup(
      createElement(TimelineFeed, {
        initialPage: page([]),
        filters: {},
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
        timezone: 'UTC',
      }),
    );

    expect(html).toContain('First');
    expect(html).toContain('Third');
    expect(fakes.timelineList).not.toHaveBeenCalled();
    expect(fakes.momentList).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: [
          expect.objectContaining({ id: 'moment:a' }),
          expect.objectContaining({ id: 'moment:b' }),
          expect.objectContaining({ id: 'moment:c' }),
        ],
        focusedMomentId: 'moment:b',
        pinnedMomentIds: new Set(['moment:a']),
      }),
    );
  });

  it('passes focused moment ids into the infinite-query cache identity', () => {
    const initialPage = page([]);

    renderToStaticMarkup(
      createElement(TimelineFeed, {
        initialPage,
        filters: { moment: 'moment:telegram:chat-a:2026-06-27:18:00' },
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
        focusMomentId: 'moment:telegram:chat-a:2026-06-27:18:00',
      }),
    );

    expect(fakes.useTimelineInfiniteQuery).toHaveBeenCalledWith(
      { moment: 'moment:telegram:chat-a:2026-06-27:18:00', mode: 'moments' },
      initialPage,
      expect.any(Object),
    );
    expect(fakes.timelineList).toHaveBeenCalledWith(
      expect.objectContaining({ focusMomentId: 'moment:telegram:chat-a:2026-06-27:18:00' }),
    );
  });

  it('hydrates and passes server-built moments to the timeline list', () => {
    const event = timelineEvent('raw-1', '2026-06-03T12:00:00.000Z');
    const serverMoment: WebTimelineMomentDto = {
      id: 'moment:server:raw-1',
      version: 'timeline_moment.v1',
      anchorId: 'tm-server',
      kind: 'integration_activity',
      dateKey: '2026-06-03',
      dateLabel: 'Today',
      timeLabel: '12:00',
      source: 'integration',
      sourceLabel: 'GitHub',
      sourceIcon: 'integration',
      eventClass: 'pulse',
      visualWeight: 'pulse',
      actorLabel: 'GitHub',
      contextLabel: 'CI',
      title: 'Server bundled CI activity',
      subtitle: null,
      preview: 'A server-made bundle.',
      confidence: 'deterministic',
      grouping: {
        strategy: 'provider_bundle',
        key: 'ci',
        sourceFamilies: ['integration'],
      },
      evidenceSummary: {
        rawEventCount: 1,
        sourceLabels: ['Integration'],
        actorLabels: ['GitHub'],
        contextLabels: ['CI'],
        timeRange: '12:00',
      },
      summary: 'Server bundled CI activity',
      rawEventIds: [event.id],
      impactItems: [],
      artifactClusters: [],
    };
    const initialPage = page([event], {
      version: 'timeline_moments_page.v1',
      groupingVersion: 'timeline_grouping.v1',
      mode: 'moments',
      moments: [serverMoment],
    });
    fakes.pages = [initialPage];

    const html = renderToStaticMarkup(
      createElement(TimelineFeed, {
        initialPage,
        filters: {},
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
      }),
    );

    expect(html).toContain('Server bundled CI activity');
    const listProps = fakes.timelineList.mock.calls.at(-1)?.[0] as {
      onEndReached?: unknown;
      serverMoments?: { title: string; rawEvents: TimelineEvent[] }[];
    };
    expect(listProps.serverMoments).toEqual([
      expect.objectContaining({
        title: 'Server bundled CI activity',
        rawEvents: [event],
      }),
    ]);
    expect(typeof listProps.onEndReached).toBe('function');
  });

  it('hydrates a later-page server moment from raw events delivered on an earlier page', () => {
    const earlier = timelineEvent('raw-early', '2026-06-03T12:00:00.000Z');
    const later = timelineEvent('raw-late', '2026-06-02T12:00:00.000Z');
    const crossPageMoment = {
      id: 'moment:server:cross-page',
      version: 'timeline_moment.v1',
      title: 'Cross-page bundle',
      rawEventIds: [earlier.id, later.id],
    } as unknown as WebTimelineMomentDto;
    const initialPage = page([earlier], { mode: 'moments', moments: [] });
    fakes.pages = [initialPage, page([later], { mode: 'moments', moments: [crossPageMoment] })];

    renderToStaticMarkup(
      createElement(TimelineFeed, {
        initialPage,
        filters: {},
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
      }),
    );

    const listProps = fakes.timelineList.mock.calls.at(-1)?.[0] as {
      serverMoments?: { title: string; rawEvents: TimelineEvent[] }[];
    };
    expect(listProps.serverMoments).toEqual([
      expect.objectContaining({ title: 'Cross-page bundle', rawEvents: [earlier, later] }),
    ]);
  });

  it('does not request another page from the list while one is already loading or none remain', () => {
    const initialPage = page([timelineEvent('event-1')]);
    const fetchNextPage = vi.fn(() => Promise.resolve());
    fakes.pages = [initialPage];
    const renderFeed = () =>
      renderToStaticMarkup(
        createElement(TimelineFeed, {
          initialPage,
          filters: {},
          currentUserId: 'user-1',
          isAdmin: false,
          members: [],
        }),
      );
    const reachEnd = () => {
      const listProps = fakes.timelineList.mock.calls.at(-1)?.[0] as { onEndReached?: () => void };
      listProps.onEndReached?.();
    };

    fakes.queryOverrides = { hasNextPage: true, isFetchingNextPage: true, fetchNextPage };
    renderFeed();
    reachEnd();
    fakes.queryOverrides = { hasNextPage: false, isFetchingNextPage: false, fetchNextPage };
    renderFeed();
    reachEnd();
    expect(fetchNextPage).not.toHaveBeenCalled();

    fakes.queryOverrides = { hasNextPage: true, isFetchingNextPage: false, fetchNextPage };
    renderFeed();
    reachEnd();
    expect(fetchNextPage).toHaveBeenCalledOnce();
  });

  it('passes source-event mode to fetching and the timeline list', () => {
    const initialPage = page([timelineEvent('event-1')]);
    fakes.pages = [initialPage];

    renderToStaticMarkup(
      createElement(TimelineFeed, {
        initialPage,
        filters: { source: 'integration' },
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
        mode: 'events',
      }),
    );

    expect(fakes.useTimelineInfiniteQuery).toHaveBeenCalledWith(
      { source: 'integration', mode: 'events' },
      initialPage,
      expect.any(Object),
    );
    expect(fakes.timelineList).toHaveBeenCalledWith(expect.objectContaining({ mode: 'events' }));
  });

  it('keeps loaded moments visible and offers retry when timeline refresh fails', () => {
    const initialPage = page([timelineEvent('event-1')]);
    const refetch = vi.fn();
    fakes.pages = [initialPage];
    fakes.queryOverrides = {
      isError: true,
      error: new Error('upstream timeout'),
      refetch,
    };

    render(
      createElement(TimelineFeed, {
        initialPage,
        filters: { source: 'integration' },
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
      }),
    );

    expect(screen.getByText('event-1')).toBeTruthy();
    expect(
      screen.getByText(
        'Timeline updates could not load. The current moments and filters are still available.',
      ),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Retry timeline' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('uses truthful recovery guidance when the initial timeline refresh has no moments', () => {
    const initialPage = page([]);
    const refetch = vi.fn();
    fakes.pages = [initialPage];
    fakes.queryOverrides = {
      isError: true,
      error: new Error('upstream timeout'),
      refetch,
    };

    render(
      createElement(TimelineFeed, {
        initialPage,
        filters: { source: 'integration' },
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
      }),
    );

    expect(screen.getByRole('alert').textContent).toContain(
      'Timeline updates could not load. Check your connection, then try again.',
    );
    expect(screen.queryByText('No older activity')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry timeline' }));
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('retries the failed next page without offering a competing load-more action', () => {
    const initialPage = page([timelineEvent('event-1')]);
    const fetchNextPage = vi.fn(() => Promise.resolve());
    const refetch = vi.fn();
    fakes.pages = [initialPage];
    fakes.queryOverrides = {
      isError: true,
      isFetchNextPageError: true,
      hasNextPage: true,
      error: new Error('upstream timeout'),
      fetchNextPage,
      refetch,
    };

    render(
      createElement(TimelineFeed, {
        initialPage,
        filters: { source: 'integration' },
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
      }),
    );

    expect(
      screen.getByText(
        'More timeline updates could not load. The current moments and filters are still available.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry loading more' }));

    expect(fetchNextPage).toHaveBeenCalledOnce();
    expect(refetch).not.toHaveBeenCalled();
  });

  it('shows a loading skeleton, not the empty state, while a view loads its first page', () => {
    fakes.pages = [];
    fakes.queryOverrides = { isLoading: true, isFetching: true, hasNextPage: false };

    render(
      createElement(TimelineFeed, {
        initialPage: page([]),
        filters: {},
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
        emptyLabel: 'No moments yet',
      }),
    );

    expect(screen.getByLabelText('Loading timeline')).toBeTruthy();
    expect(fakes.timelineList).not.toHaveBeenCalled();
    expect(screen.queryByText('No older activity')).toBeNull();
  });

  it('announces that older activity is exhausted without a Load more button', () => {
    const initialPage = page([timelineEvent('event-1')]);
    fakes.pages = [initialPage];

    render(
      createElement(TimelineFeed, {
        initialPage,
        filters: {},
        currentUserId: 'user-1',
        isAdmin: false,
        members: [],
      }),
    );

    const completionStatus = screen.getByRole('status');
    expect(completionStatus.textContent).toBe('No older activity');
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });
});
