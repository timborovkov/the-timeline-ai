'use client';

import { Video } from 'lucide-react';
import { useMemo, useState, useTransition } from 'react';

import { loadMeetingsPageAction } from '@/app/actions/collection-pages';
import { CollectionRow } from '@/components/collections/collection-row';
import { CollectionStatus } from '@/components/collections/collection-status';
import { InfiniteScroll } from '@/components/collections/infinite-scroll';
import { VirtualList } from '@/components/collections/virtual-list';
import { EmptyState } from '@/components/empty-state';
import { SkipScheduledMeetingButton } from '@/components/meeting-forms';
import { IntentLink } from '@/components/navigation-pending';
import { PinOverflowMenu } from '@/components/pins/pin-overflow-menu';
import { RelativeTimestamp, TimestampTooltip } from '@/components/relative-timestamp';
import { ItemActionGroup } from '@/components/ui/item-actions';
import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { formatCollectionCount } from '@/lib/collection-count';
import { formatDisplayDateParts, formatDisplayTime } from '@/lib/display-dates';
import { displayMeetingLabel, displaySourceLabel } from '@/lib/display-labels';
import { type CaptureFilter } from '@/lib/meeting-capture-filters';
import type { RegionalFormat } from '@/lib/regional-format';
import { recoverFromStaleServerAction } from '@/lib/stale-server-action';

export interface MeetingCaptureItem {
  id: string;
  title: string | null;
  platform: string;
  status: string;
  createdAt: string;
  scheduledStartAt: string | null;
  pinned: boolean;
}

const IN_PROGRESS_STATUSES = new Set(['pending', 'joining', 'active', 'processing']);

type CaptureRow =
  | { kind: 'group'; key: string; label: string }
  | { kind: 'meeting'; key: string; meeting: MeetingCaptureItem; current: boolean };

function meetingStartsAt(meeting: MeetingCaptureItem): string {
  return meeting.scheduledStartAt ?? meeting.createdAt;
}

function startTime(meeting: MeetingCaptureItem): number {
  return new Date(meetingStartsAt(meeting)).getTime();
}

/** In-progress captures, then upcoming ones (soonest first), then past captures by month. */
function groupCaptureRows(meetings: MeetingCaptureItem[], region: RegionalFormat): CaptureRow[] {
  const rows: CaptureRow[] = [];
  const pushBand = (key: string, label: string, items: MeetingCaptureItem[]) => {
    if (items.length === 0) return;
    rows.push({ kind: 'group', key, label });
    for (const meeting of items)
      rows.push({ kind: 'meeting', key: meeting.id, meeting, current: true });
  };
  pushBand(
    'group:in-progress',
    'In progress',
    meetings
      .filter((meeting) => IN_PROGRESS_STATUSES.has(meeting.status))
      .sort((a, b) => startTime(b) - startTime(a)),
  );
  pushBand(
    'group:upcoming',
    'Upcoming',
    meetings
      .filter((meeting) => meeting.status === 'scheduled')
      .sort((a, b) => startTime(a) - startTime(b)),
  );
  const past = meetings
    .filter(
      (meeting) => meeting.status !== 'scheduled' && !IN_PROGRESS_STATUSES.has(meeting.status),
    )
    .sort((a, b) => startTime(b) - startTime(a));
  let month: string | null = null;
  for (const meeting of past) {
    const label = formatDisplayDateParts(meetingStartsAt(meeting), region, {
      month: 'long',
      year: 'numeric',
    });
    if (label !== month) {
      month = label;
      rows.push({ kind: 'group', key: `group:${label}`, label });
    }
    rows.push({ kind: 'meeting', key: meeting.id, meeting, current: false });
  }
  return rows;
}

function matchesCaptureFilter(status: string, filter: CaptureFilter): boolean {
  switch (filter) {
    case 'scheduled':
      return status === 'scheduled';
    case 'in_progress':
      return ['pending', 'joining', 'active', 'processing'].includes(status);
    case 'completed':
      return ['completed', 'completed_partial'].includes(status);
    case 'attention':
      return status === 'failed';
    case 'ended':
      return ['skipped', 'no_show', 'cancelled'].includes(status);
    default:
      return true;
  }
}

export function MeetingCapturesList({
  initialMeetings,
  nextCursor,
  query,
  filter,
  hasActiveFilters,
  clearHref,
}: {
  initialMeetings: MeetingCaptureItem[];
  nextCursor: string | null;
  query: string;
  filter: CaptureFilter;
  hasActiveFilters: boolean;
  clearHref: string;
}) {
  const [extraMeetings, setExtraMeetings] = useState<MeetingCaptureItem[]>([]);
  const [extraCursor, setExtraCursor] = useState<string | null>(null);
  const [paged, setPaged] = useState(false);
  const meetings = useMemo(
    () => [...initialMeetings, ...extraMeetings],
    [extraMeetings, initialMeetings],
  );
  const cursor = paged ? extraCursor : nextCursor;
  const [error, setError] = useState<string | null>(null);
  const [loading, startLoading] = useTransition();
  const region = useRegionalFormat();
  const normalizedQuery = query.toLocaleLowerCase();
  const visibleMeetings = useMemo(
    () =>
      meetings.filter((meeting) => {
        const matchesQuery =
          !normalizedQuery ||
          [displayMeetingLabel(meeting), displaySourceLabel(meeting.platform), meeting.status].some(
            (value) => value.toLocaleLowerCase().includes(normalizedQuery),
          );
        return matchesQuery && matchesCaptureFilter(meeting.status, filter);
      }),
    [filter, meetings, normalizedQuery],
  );

  function loadMore(): void {
    if (!cursor || loading) return;
    startLoading(async () => {
      try {
        const page = await loadMeetingsPageAction({ cursor });
        if (page.error) {
          setError(page.error);
          return;
        }
        setError(null);
        setPaged(true);
        setExtraMeetings((current) => {
          const seen = new Set([...initialMeetings, ...current].map((meeting) => meeting.id));
          return [...current, ...page.meetings.filter((meeting) => !seen.has(meeting.id))];
        });
        setExtraCursor(page.nextCursor);
      } catch (error) {
        if (recoverFromStaleServerAction(error)) return;
        setError('Couldn’t load more meetings');
      }
    });
  }

  const rows = useMemo(() => groupCaptureRows(visibleMeetings, region), [region, visibleMeetings]);

  const countLabel =
    hasActiveFilters && cursor === null
      ? formatCollectionCount({
          matching: visibleMeetings.length,
          total: meetings.length,
          filtered: true,
        })
      : null;

  if (visibleMeetings.length === 0 && cursor === null && !loading) {
    return (
      <div className="space-y-3">
        {countLabel ? (
          <p className="px-2 pt-3 text-xs tabular-nums text-fg-muted sm:px-3">{countLabel}</p>
        ) : null}
        {<MeetingCapturesEmptyState hasActiveFilters={hasActiveFilters} clearHref={clearHref} />}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {countLabel ? (
        <p aria-live="polite" className="px-2 pt-3 text-xs tabular-nums text-fg-muted sm:px-3">
          {countLabel}
        </p>
      ) : null}
      <VirtualList
        items={rows}
        getItemKey={(row) => row.key}
        estimateSize={(row) => (row.kind === 'group' ? 36 : 68)}
        ariaLabel="Meeting captures"
        renderItem={(row) =>
          row.kind === 'group' ? (
            <h3
              data-slot="collection-group-header"
              className="bg-surface/70 px-2 py-2.5 text-xs font-medium leading-4 text-fg-muted sm:px-3"
            >
              {row.label}
            </h3>
          ) : (
            <MeetingCaptureRow meeting={row.meeting} current={row.current} region={region} />
          )
        }
      />
      <InfiniteScroll
        hasMore={cursor !== null}
        loading={loading}
        error={error}
        onLoadMore={loadMore}
        boundLabel="No more matching meetings"
        hideBound={visibleMeetings.length === 0}
      />
    </div>
  );
}

function MeetingDateTile({ value, region }: { value: string; region: RegionalFormat }) {
  return (
    <span
      aria-hidden="true"
      className="mt-3 flex size-10 flex-col items-center justify-center rounded-sm bg-surface-2 leading-none"
    >
      <span className="text-[10px] font-medium text-fg-dim">
        {formatDisplayDateParts(value, region, { weekday: 'short' })}
      </span>
      <span className="mt-1 font-mono text-sm tabular-nums text-fg">
        {formatDisplayDateParts(value, region, { day: 'numeric' })}
      </span>
    </span>
  );
}

function MeetingCaptureRow({
  meeting,
  current,
  region,
}: {
  meeting: MeetingCaptureItem;
  current: boolean;
  region: RegionalFormat;
}) {
  const label = displayMeetingLabel(meeting);
  const startsAt = meetingStartsAt(meeting);
  return (
    <CollectionRow>
      <CollectionRow.Leading>
        <MeetingDateTile value={startsAt} region={region} />
      </CollectionRow.Leading>
      <CollectionRow.Title>
        <IntentLink
          href={`/app/meetings/${meeting.id}`}
          className="block whitespace-normal [overflow-wrap:anywhere] rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal"
        >
          {label}
        </IntentLink>
      </CollectionRow.Title>
      <CollectionRow.Context>{displaySourceLabel(meeting.platform)}</CollectionRow.Context>
      <CollectionRow.Metadata>
        <>
          <TimestampTooltip value={startsAt}>
            <time dateTime={startsAt} className="font-mono text-[11px] tabular-nums text-fg-muted">
              {formatDisplayTime(startsAt, region)}
            </time>
          </TimestampTooltip>
          {current ? <RelativeTimestamp value={startsAt} /> : null}
          {/* Completed is the expected outcome; only states that differ need a label. */}
          {meeting.status === 'completed' ? null : <CollectionStatus value={meeting.status} />}
        </>
      </CollectionRow.Metadata>
      <CollectionRow.Actions>
        <ItemActionGroup label={`Actions for ${label}`}>
          {meeting.status === 'scheduled' ? (
            <SkipScheduledMeetingButton meetingId={meeting.id} />
          ) : null}
          <PinOverflowMenu
            target={{ kind: 'meeting', key: meeting.id }}
            title={label}
            initialPinned={meeting.pinned}
          />
        </ItemActionGroup>
      </CollectionRow.Actions>
    </CollectionRow>
  );
}

function MeetingCapturesEmptyState({
  hasActiveFilters,
  clearHref,
}: {
  hasActiveFilters: boolean;
  clearHref: string;
}) {
  return (
    <EmptyState
      icon={Video}
      title={hasActiveFilters ? 'No captures match these filters' : 'No meeting captures yet'}
      body={
        hasActiveFilters
          ? 'Try a different search or clear the filters to see every capture.'
          : 'Invite the notetaker for a meeting to capture its transcript and follow-up context here.'
      }
      href={hasActiveFilters ? clearHref : undefined}
      action={hasActiveFilters ? 'Clear filters' : undefined}
    />
  );
}
