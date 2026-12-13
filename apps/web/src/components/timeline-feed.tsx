'use client';

import { useMemo } from 'react';

import { InfiniteScroll } from '@/components/collections/infinite-scroll';
import { InlineError } from '@/components/inline-error';
import { TimelineList } from '@/components/timeline-list';
import { useTimelineInfiniteQuery } from '@/hooks/use-paginated-queries';
import type {
  ImpactKind,
  ImpactItem,
  TimelineMoment,
  WebTimelineMomentDto,
} from '@/lib/timeline-moments';
import type { TimelineEvent, TimelinePage } from '@/lib/timeline-types';

interface Props {
  initialPage: TimelinePage;
  filters: {
    author?: string | null;
    from?: string | null;
    to?: string | null;
    source?: string | null;
    origin?: string | null;
    impact?: string | null;
    event?: string | null;
    moment?: string | null;
    mode?: 'moments' | 'events';
  };
  currentUserId: string;
  isAdmin: boolean;
  members: { id: string; label: string }[];
  compact?: boolean;
  maxMoments?: number;
  emptyLabel?: string;
  emptyAction?: { href: string; label: string; body: string };
  impactFilter?: ImpactKind | ImpactKind[] | 'all';
  focusEventId?: string | null;
  focusMomentId?: string | null;
  live?: boolean;
  timezone?: string;
  mode?: 'moments' | 'events';
}

function hydrateServerMoment(
  moment: WebTimelineMomentDto,
  rawEventsById: Map<string, TimelineEvent>,
): TimelineMoment | null {
  const rawEvents = moment.rawEventIds.map((eventId) => rawEventsById.get(eventId));
  if (rawEvents.some((event) => event === undefined)) return null;
  return { ...moment, rawEvents: rawEvents as TimelineEvent[] };
}

function hydrateServerMoments(
  pages: TimelinePage[],
  mode: 'moments' | 'events',
): TimelineMoment[] | undefined {
  if (mode !== 'moments') return undefined;

  const rawEventsById = new Map<string, TimelineEvent>();
  for (const page of pages) {
    for (const event of page.items) rawEventsById.set(event.id, event);
  }

  const hydratedMoments: TimelineMoment[] = [];
  const seen = new Set<string>();
  let sawServerMoments = false;

  for (const page of pages) {
    if (!Array.isArray(page.moments)) {
      if (page.items.length > 0) return undefined;
      continue;
    }

    sawServerMoments = true;
    for (const moment of page.moments) {
      if (seen.has(moment.id)) continue;
      const hydrated = hydrateServerMoment(moment, rawEventsById);
      if (hydrated === null) return undefined;
      hydratedMoments.push(hydrated);
      seen.add(moment.id);
    }
  }

  return sawServerMoments ? hydratedMoments : undefined;
}

export function TimelineFeed({
  initialPage,
  filters,
  currentUserId,
  isAdmin,
  members,
  compact = false,
  maxMoments,
  emptyLabel,
  emptyAction,
  impactFilter = 'all',
  focusEventId = null,
  focusMomentId = null,
  live = true,
  timezone,
  mode = 'moments',
}: Props) {
  const query = useTimelineInfiniteQuery({ ...filters, mode }, initialPage, {
    enabled: live,
    timezone,
  });
  const pages = query.data.pages;
  const events = useMemo(() => {
    const seen = new Set<string>();
    return pages.flatMap((page) =>
      page.items.filter((event) => {
        if (seen.has(event.id)) return false;
        seen.add(event.id);
        return true;
      }),
    );
  }, [pages]);
  const authorMap = useMemo(
    () =>
      new Map(
        pages.flatMap((page) =>
          Object.entries(page.authors).map(([id, author]) => [id, author] as const),
        ),
      ),
    [pages],
  );
  const audioUrlMap = useMemo(
    () =>
      new Map(
        pages.flatMap((page) => Object.entries(page.audioUrls).map(([id, url]) => [id, url])),
      ),
    [pages],
  );
  const impactItemsByEventId = useMemo(
    () =>
      Object.fromEntries(pages.flatMap((page) => Object.entries(page.impactItems))) as Record<
        string,
        ImpactItem[]
      >,
    [pages],
  );
  const artifactClustersByEventId = useMemo(
    () => Object.fromEntries(pages.flatMap((page) => Object.entries(page.artifactClusters))),
    [pages],
  );
  const capturedFilesByEventId = useMemo(
    () =>
      Object.fromEntries(
        pages.flatMap((page) => Object.entries(page.capturedFiles)),
      ) as TimelinePage['capturedFiles'],
    [pages],
  );
  const serverMoments = useMemo(() => hydrateServerMoments(pages, mode), [pages, mode]);
  const pinnedMomentIds = useMemo(
    () => new Set(pages.flatMap((page) => page.pinnedMomentIds ?? [])),
    [pages],
  );
  const queryErrorDetails = query.error instanceof Error ? query.error.message : undefined;
  const hasTimelineContent = events.length > 0 || (serverMoments?.length ?? 0) > 0;
  const hasLoadMoreError = query.isFetchNextPageError && hasTimelineContent;

  return (
    <div className="space-y-3">
      <TimelineList
        events={events}
        authorMap={authorMap}
        audioUrlMap={audioUrlMap}
        currentUserId={currentUserId}
        isAdmin={isAdmin}
        members={members}
        compact={compact}
        maxMoments={maxMoments}
        serverMoments={serverMoments}
        pinnedMomentIds={pinnedMomentIds}
        emptyLabel={emptyLabel}
        emptyAction={emptyAction}
        impactFilter={impactFilter}
        impactItemsByEventId={impactItemsByEventId}
        artifactClustersByEventId={artifactClustersByEventId}
        capturedFilesByEventId={capturedFilesByEventId}
        focusEventId={focusEventId}
        focusMomentId={focusMomentId}
        timezone={timezone}
        mode={mode}
        onEndReached={
          compact
            ? undefined
            : () => {
                // The virtualizer reports the end on every scroll frame near the bottom.
                if (!query.hasNextPage || query.isFetchingNextPage) return;
                void query.fetchNextPage();
              }
        }
      />
      {query.isError ? (
        <TimelineLoadError
          hasLoadMoreError={hasLoadMoreError}
          hasTimelineContent={hasTimelineContent}
          queryErrorDetails={queryErrorDetails}
          query={query}
        />
      ) : null}
      {!compact && !(query.isError && (!hasTimelineContent || hasLoadMoreError)) ? (
        <InfiniteScroll
          hasMore={query.hasNextPage}
          loading={query.isFetchingNextPage}
          onLoadMore={() => {
            void query.fetchNextPage();
          }}
          boundLabel="No older activity"
        />
      ) : null}
    </div>
  );
}

function TimelineLoadError({
  hasLoadMoreError,
  hasTimelineContent,
  queryErrorDetails,
  query,
}: {
  hasLoadMoreError: boolean;
  hasTimelineContent: boolean;
  queryErrorDetails: string | undefined;
  query: ReturnType<typeof useTimelineInfiniteQuery>;
}) {
  return (
    <InlineError
      message={
        hasLoadMoreError
          ? 'More timeline updates could not load. The current moments and filters are still available.'
          : hasTimelineContent
            ? 'Timeline updates could not load. The current moments and filters are still available.'
            : 'Timeline updates could not load. Check your connection, then try again.'
      }
      details={queryErrorDetails}
      onRetry={() => {
        if (hasLoadMoreError) {
          void query.fetchNextPage();
          return;
        }
        void query.refetch();
      }}
      retryLabel={hasLoadMoreError ? 'Retry loading more' : 'Retry timeline'}
      retrying={hasLoadMoreError ? query.isFetchingNextPage : query.isRefetching}
    />
  );
}
