'use client';

import { useMemo, type ComponentProps } from 'react';

import { InfiniteScroll } from '@/components/collections/infinite-scroll';
import { InlineError } from '@/components/inline-error';
import { TimelineFeedSkeleton } from '@/components/loading-states';
import { TimelineList } from '@/components/timeline-list';
import { useTimelineMode } from '@/components/timeline-mode';
import { TimelineMomentList } from '@/components/timeline-moment-list';
import { useWorkspaceTimezone } from '@/components/workspace-timezone-context';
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
  /** Per-view empty states, for pages that switch views on the client. */
  emptyStates?: Record<
    'moments' | 'events',
    { emptyLabel: string; emptyAction: { href: string; label: string; body: string } }
  >;
  impactFilter?: ImpactKind | ImpactKind[] | 'all';
  focusEventId?: string | null;
  focusMomentId?: string | null;
  live?: boolean;
  timezone?: string;
  mode?: 'moments' | 'events';
}

type TimelineMode = 'moments' | 'events';

const EMPTY_PAGES: TimelinePage[] = [];
const EMPTY_AUTHORS: ComponentProps<typeof TimelineList>['authorMap'] = new Map();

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

/** Merges the loaded pages into the maps both timeline renderers read. */
function useTimelinePageData(pages: TimelinePage[], mode: TimelineMode) {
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
  const headers = useMemo(() => {
    if (
      mode !== 'moments' ||
      pages.length === 0 ||
      !pages.every((page) => Array.isArray(page.headers))
    ) {
      return null;
    }
    const seen = new Set<string>();
    return pages.flatMap((page) =>
      (page.headers ?? []).filter((header) => {
        if (seen.has(header.id)) return false;
        seen.add(header.id);
        return true;
      }),
    );
  }, [pages, mode]);
  const focusedHeaderId = pages[0]?.focusedMomentId ?? null;
  const serverMoments = useMemo(
    () => (headers ? undefined : hydrateServerMoments(pages, mode)),
    [headers, pages, mode],
  );
  const pinnedMomentIds = useMemo(
    () => new Set(pages.flatMap((page) => page.pinnedMomentIds ?? [])),
    [pages],
  );
  return {
    events,
    authorMap,
    audioUrlMap,
    impactItemsByEventId,
    artifactClustersByEventId,
    capturedFilesByEventId,
    headers,
    focusedHeaderId,
    serverMoments,
    pinnedMomentIds,
  };
}

export function TimelineFeed({
  initialPage,
  filters,
  live = true,
  emptyLabel,
  emptyAction,
  emptyStates,
  mode: modeProp = 'moments',
  ...rest
}: Props) {
  const mode = useTimelineMode()?.mode ?? modeProp;
  const query = useTimelineInfiniteQuery({ ...filters, mode }, initialPage, {
    enabled: live,
    timezone: rest.timezone,
  });
  const pages = query.data?.pages ?? EMPTY_PAGES;
  // A view opened for the first time has no page yet; its empty state would flash.
  if (pages.length === 0 && query.isLoading) {
    return <TimelineFeedSkeleton count={rest.compact ? 3 : 8} />;
  }
  return (
    <LoadedTimelineFeed
      {...rest}
      query={query}
      pages={pages}
      mode={mode}
      emptyLabel={emptyStates?.[mode].emptyLabel ?? emptyLabel}
      emptyAction={emptyStates?.[mode].emptyAction ?? emptyAction}
    />
  );
}

type LoadedTimelineFeedProps = Omit<
  Props,
  'initialPage' | 'filters' | 'live' | 'emptyStates' | 'mode'
> & {
  query: ReturnType<typeof useTimelineInfiniteQuery>;
  pages: TimelinePage[];
  mode: TimelineMode;
};

function LoadedTimelineFeed({
  query,
  pages,
  mode,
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
  timezone,
}: LoadedTimelineFeedProps) {
  const workspaceTimezone = useWorkspaceTimezone();
  const {
    events,
    authorMap,
    audioUrlMap,
    impactItemsByEventId,
    artifactClustersByEventId,
    capturedFilesByEventId,
    headers,
    focusedHeaderId,
    serverMoments,
    pinnedMomentIds,
  } = useTimelinePageData(pages, mode);
  const hasTimelineContent =
    events.length > 0 || (serverMoments?.length ?? 0) > 0 || (headers?.length ?? 0) > 0;
  const loadMore = compact
    ? undefined
    : () => {
        // The virtualizer reports the end on every scroll frame near the bottom.
        if (!query.hasNextPage || query.isFetchingNextPage) return;
        void query.fetchNextPage();
      };

  return (
    <div className="space-y-3">
      {headers ? (
        <MomentHeadersView
          headers={typeof maxMoments === 'number' ? headers.slice(0, maxMoments) : headers}
          loading={query.isFetching}
          pinnedMomentIds={pinnedMomentIds}
          focusedMomentId={focusedHeaderId}
          compact={compact}
          onEndReached={loadMore}
          currentUserId={currentUserId}
          isAdmin={isAdmin}
          members={members}
          timezone={timezone ?? workspaceTimezone}
          emptyLabel={emptyLabel}
          emptyAction={emptyAction}
        />
      ) : (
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
          onEndReached={loadMore}
        />
      )}
      <TimelineFeedFooter query={query} compact={compact} hasTimelineContent={hasTimelineContent} />
    </div>
  );
}

function TimelineFeedFooter({
  query,
  compact,
  hasTimelineContent,
}: {
  query: ReturnType<typeof useTimelineInfiniteQuery>;
  compact: boolean;
  hasTimelineContent: boolean;
}) {
  const hasLoadMoreError = query.isFetchNextPageError && hasTimelineContent;
  return (
    <>
      {query.isError ? (
        <TimelineLoadError
          hasLoadMoreError={hasLoadMoreError}
          hasTimelineContent={hasTimelineContent}
          queryErrorDetails={query.error instanceof Error ? query.error.message : undefined}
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
    </>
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

function MomentHeadersView({
  loading,
  emptyLabel,
  emptyAction,
  ...listProps
}: ComponentProps<typeof TimelineMomentList> & {
  loading: boolean;
  emptyLabel: Props['emptyLabel'];
  emptyAction: Props['emptyAction'];
}) {
  if (listProps.headers.length > 0 || loading) return <TimelineMomentList {...listProps} />;
  return (
    <TimelineList
      events={[]}
      authorMap={EMPTY_AUTHORS}
      currentUserId={listProps.currentUserId}
      isAdmin={listProps.isAdmin}
      serverMoments={[]}
      emptyLabel={emptyLabel}
      emptyAction={emptyAction}
      mode="moments"
    />
  );
}
