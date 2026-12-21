'use client';

import { useQuery } from '@tanstack/react-query';
import {
  timelineMomentCountCue,
  type TimelineMomentHeader,
} from '@timeline/shared/timeline-moments/header';
import { ChevronRight, PanelRightOpen } from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

import { ChatViewContextBinder } from '@/components/chat/chat-view-context';
import { VirtualList } from '@/components/collections/virtual-list';
import { useInspector } from '@/components/inspector-context';
import { ParamLink } from '@/components/navigation-pending';
import { PinOverflowMenu } from '@/components/pins/pin-overflow-menu';
import { MomentInspectorPanel, TimelineDayLabel } from '@/components/timeline-list';
import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { readJson } from '@/lib/api-response';
import { getAppMainScrollElement } from '@/lib/app-scroll';
import { chatViewLabel } from '@/lib/chat-view';
import { formatDisplayDateParts, formatDisplayTime } from '@/lib/display-dates';
import { queryKeys } from '@/lib/query-keys';
import type { RegionalFormat } from '@/lib/regional-format';
import {
  MOMENT_KIND_ICON,
  displayMomentTitle,
  momentInspectorTitle,
} from '@/lib/timeline-moment-display';
import {
  buildTimelineMomentFromGroup,
  buildTimelineMoments,
  type TimelineMoment,
} from '@/lib/timeline-moments';
import type { TimelineMomentEventsPayload } from '@/lib/timeline-types';
import { cn } from '@/lib/utils';

interface InspectorDeps {
  currentUserId: string;
  isAdmin: boolean;
  members: { id: string; label: string }[];
  timezone: string;
}

interface Props extends InspectorDeps {
  headers: TimelineMomentHeader[];
  pinnedMomentIds: ReadonlySet<string>;
  focusedMomentId: string | null;
  compact?: boolean;
  onEndReached?: (() => void) | undefined;
}

type Row =
  { kind: 'day'; header: TimelineMomentHeader } | { kind: 'moment'; header: TimelineMomentHeader };

const STICKY_DATE_BAND = {
  isHeader: (row: Row) => row.kind === 'day',
  className: 'sticky top-[var(--timeline-toolbar-height,2.75rem)] z-10',
};

/** Loads one moment's events; cached per moment so re-expanding is instant. */
export function useTimelineMomentEvents(momentId: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.timelineMomentEvents(momentId),
    enabled,
    queryFn: async ({ signal }) =>
      readJson<TimelineMomentEventsPayload>(
        await fetch(`/api/timeline/moments/${encodeURIComponent(momentId)}/events`, { signal }),
      ),
  });
}

function authorMapFor(payload: TimelineMomentEventsPayload) {
  return new Map(Object.entries(payload.authors));
}

/** The full moment for the Inspector: the header's identity and headline over its events. */
function momentFromHeader(
  header: TimelineMomentHeader,
  payload: TimelineMomentEventsPayload,
  timezone: string,
): TimelineMoment | null {
  const built = buildTimelineMomentFromGroup(header.id, payload.items, authorMapFor(payload), {
    now: new Date(),
    hydrated: payload.impactItems,
    artifactClustersByEventId: payload.artifactClusters,
    timezone,
    groupingMode: 'moments',
    hasAuthoritativeHydration: true,
  });
  if (!built) return null;
  return {
    ...built,
    id: header.id,
    anchorId: header.anchorId,
    kind: header.kind,
    title: header.title,
    subtitle: header.subtitle ?? built.subtitle,
    preview: header.preview ?? built.preview,
    summary: header.summary ?? built.summary,
  };
}

/** One single-event moment per member, oldest first, as the expanded rows read. */
function childMoments(payload: TimelineMomentEventsPayload, timezone: string): TimelineMoment[] {
  return buildTimelineMoments(payload.items, authorMapFor(payload), {
    impactItemsByEventId: payload.impactItems,
    artifactClustersByEventId: payload.artifactClusters,
    timezone,
    groupingMode: 'events',
  }).reverse();
}

function inspectorPanelProps(
  moment: TimelineMoment,
  payload: TimelineMomentEventsPayload,
  deps: InspectorDeps,
) {
  return {
    moment,
    audioUrlMap: new Map(Object.entries(payload.audioUrls)),
    capturedFilesByEventId: payload.capturedFiles,
    currentUserId: deps.currentUserId,
    isAdmin: deps.isAdmin,
    members: deps.members,
    timezone: deps.timezone,
  };
}

function inspectorFor(
  moment: TimelineMoment,
  payload: TimelineMomentEventsPayload,
  deps: InspectorDeps,
) {
  const props = inspectorPanelProps(moment, payload, deps);
  return {
    id: moment.id,
    kind: moment.sourceLabel,
    title: momentInspectorTitle(moment),
    render: () => <MomentInspectorPanel {...props} />,
  };
}

function MomentInspectorLoader({
  header,
  deps,
}: {
  header: TimelineMomentHeader;
  deps: InspectorDeps;
}) {
  const query = useTimelineMomentEvents(header.momentId, true);
  if (query.isError) {
    return (
      <div className="space-y-2 text-sm text-fg-muted">
        <p>This moment's events could not load.</p>
        <button
          type="button"
          onClick={() => {
            void query.refetch();
          }}
          className="text-xs text-fg underline underline-offset-2 hover:text-signal"
        >
          Try again
        </button>
      </div>
    );
  }
  if (!query.data) return <p className="text-sm text-fg-muted">Loading events…</p>;
  const moment = momentFromHeader(header, query.data, deps.timezone);
  if (!moment)
    return <p className="text-sm text-fg-muted">These events are no longer available.</p>;
  return <MomentInspectorPanel {...inspectorPanelProps(moment, query.data, deps)} />;
}

function headerInspectorContent(header: TimelineMomentHeader, deps: InspectorDeps) {
  return {
    id: header.id,
    kind: header.sourceLabel,
    title: header.title,
    render: () => <MomentInspectorLoader header={header} deps={deps} />,
  };
}

function timeLabel(header: TimelineMomentHeader, region: RegionalFormat): string {
  const format = (value: string) => {
    const day = formatDisplayDateParts(
      value,
      { ...region, locale: 'sv-SE' },
      { year: 'numeric', month: '2-digit', day: '2-digit' },
    );
    return day === header.dateKey
      ? formatDisplayTime(value, region)
      : formatDisplayDateParts(value, region, {
          month: 'short',
          day: 'numeric',
          hour: 'numeric',
          minute: '2-digit',
        });
  };
  const start = format(header.startedAt);
  const end = format(header.endedAt);
  return start === end ? start : `${start}–${end}`;
}

function subtitleParts(header: TimelineMomentHeader): string[] {
  const seen = new Set<string>([header.title.trim().toLowerCase()]);
  const parts: string[] = [];
  for (const part of [
    header.sourceLabel,
    header.actorLabel,
    header.contextLabel,
    timelineMomentCountCue(header),
  ]) {
    const key = part?.trim().toLowerCase();
    if (!part || !key || seen.has(key)) continue;
    seen.add(key);
    parts.push(part);
  }
  return parts;
}

function MomentChildRows({
  header,
  deps,
  selectedId,
  onCollapse,
}: {
  header: TimelineMomentHeader;
  deps: InspectorDeps;
  selectedId: string | null;
  onCollapse: () => void;
}) {
  const region = useRegionalFormat();
  const inspector = useInspector();
  const query = useTimelineMomentEvents(header.momentId, true);
  const children = useMemo(
    () => (query.data ? childMoments(query.data, deps.timezone) : []),
    [query.data, deps.timezone],
  );
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape') return;
    event.stopPropagation();
    onCollapse();
  };

  return (
    <div
      id={`${header.anchorId}-events`}
      role="region"
      aria-label={`Events in ${header.title}`}
      onKeyDown={onKeyDown}
      className="pb-2 md:pl-[6rem]"
    >
      {query.isError ? (
        <p className="py-2 text-xs text-fg-muted">
          Events could not load.{' '}
          <button
            type="button"
            onClick={() => {
              void query.refetch();
            }}
            className="text-fg underline underline-offset-2 hover:text-signal"
          >
            Try again
          </button>
        </p>
      ) : !query.data ? (
        <p aria-live="polite" className="py-2 text-xs text-fg-muted">
          Loading {header.eventCount} events…
        </p>
      ) : (
        <>
          <ol className="border-l border-border">
            {children.map((child) => {
              const event = child.rawEvents[0];
              if (!event) return null;
              const selected = child.id === selectedId;
              return (
                <li key={child.id} id={`ev-${event.id}`} className="scroll-mt-24">
                  <button
                    type="button"
                    aria-current={selected ? 'true' : undefined}
                    onClick={() => {
                      inspector.show(inspectorFor(child, query.data, deps));
                    }}
                    className={cn(
                      'grid w-full grid-cols-[3.75rem_minmax(0,1fr)] items-baseline gap-x-3 rounded-sm py-1.5 pr-2 pl-3 text-left transition-colors hover:bg-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong',
                      selected && 'bg-surface shadow-[inset_2px_0_0_var(--signal)]',
                    )}
                  >
                    <time className="font-mono text-[11px] tabular-nums text-fg-dim">
                      {formatDisplayTime(event.occurredAt, region)}
                    </time>
                    <span className="min-w-0 truncate text-xs leading-5 text-fg-muted">
                      <span className="text-fg">{child.actorLabel}</span>
                      {' · '}
                      {displayMomentTitle(child)}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
          {query.data.truncated ? (
            <p className="pt-1 pl-3 text-xs text-fg-dim">
              Showing the newest {query.data.items.length} of {header.eventCount} events. Inspect
              the moment for its sources.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

// Memoized so inspector changes re-render only the rows whose selection flips.
function MomentRowTitle({
  header,
  parts,
  expanded,
}: {
  header: TimelineMomentHeader;
  parts: string[];
  /** Null for single-event rows, which have no disclosure. */
  expanded: boolean | null;
}) {
  const pulse = header.visualWeight === 'pulse';
  return (
    <>
      {expanded === null ? null : (
        <ChevronRight
          aria-hidden="true"
          className={cn(
            'mt-0.5 size-4 shrink-0 text-fg-dim transition-transform duration-150 motion-reduce:transition-none',
            expanded && 'rotate-90',
          )}
        />
      )}
      <span className="min-w-0 flex-1">
        <span
          className={cn(
            'block break-words text-sm leading-5',
            pulse ? 'truncate text-fg-muted' : 'line-clamp-2 font-medium text-fg',
          )}
        >
          {header.title}
        </span>
        {parts.length > 0 ? (
          <span className="mt-0.5 block truncate text-xs leading-4 text-fg-dim">
            {parts.join(' · ')}
          </span>
        ) : null}
      </span>
    </>
  );
}

function MomentRowActions({
  header,
  pinned,
  onInspect,
}: {
  header: TimelineMomentHeader;
  pinned: boolean;
  onInspect: (() => void) | null;
}) {
  return (
    <div className="absolute right-2 top-2.5 flex items-center gap-0.5">
      {onInspect ? (
        <button
          type="button"
          aria-label={`Inspect ${header.title}`}
          title="Inspect"
          onClick={onInspect}
          className="inline-flex size-8 items-center justify-center rounded-sm text-fg-dim opacity-0 transition-opacity hover:bg-surface-2 hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong group-hover:opacity-100 aria-[current=true]:opacity-100"
        >
          <PanelRightOpen aria-hidden="true" className="size-4" />
        </button>
      ) : null}
      <PinOverflowMenu
        target={{ kind: 'timeline_moment', key: header.id }}
        title={header.title}
        initialPinned={pinned}
        overflowClassName="opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
      />
    </div>
  );
}

const MomentHeaderRow = memo(function MomentHeaderRow({
  header,
  deps,
  expanded,
  selected,
  selectedChildId,
  pinned,
  onToggle,
}: {
  header: TimelineMomentHeader;
  deps: InspectorDeps;
  expanded: boolean;
  selected: boolean;
  selectedChildId: string | null;
  pinned: boolean;
  onToggle: (header: TimelineMomentHeader) => void;
}) {
  const region = useRegionalFormat();
  const inspector = useInspector();
  const toggleRef = useRef<HTMLButtonElement>(null);
  const KindIcon = MOMENT_KIND_ICON[header.kind];
  const pulse = header.visualWeight === 'pulse';
  const multi = header.eventCount > 1;
  const time = timeLabel(header, region);
  const parts = subtitleParts(header);
  const openInspector = () => {
    inspector.show(headerInspectorContent(header, deps));
  };

  return (
    <div
      data-slot="collection-row"
      id={header.anchorId}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group relative -mx-3 scroll-mt-24 border-b border-border/80 px-3 transition-colors',
        !expanded && 'hover:bg-surface',
        pulse ? 'min-h-11' : 'min-h-12',
        selected && 'bg-surface shadow-[inset_2px_0_0_var(--signal)] timeline-row-selected',
      )}
      data-moment-id={header.id}
      data-visual-weight={header.visualWeight}
      data-event-class={header.eventClass}
    >
      {selected ? (
        <ChatViewContextBinder
          viewKey={`timeline:${header.id}`}
          kind="timeline-moment"
          href={`/app/timeline?moment=${encodeURIComponent(header.id)}#${header.anchorId}`}
          label={chatViewLabel(header.title, 'Timeline moment')}
          timelineMomentId={header.id}
        />
      ) : null}
      <div
        className={cn(
          'grid grid-cols-[3.5rem_minmax(0,1fr)] items-start gap-x-3 md:grid-cols-[4.5rem_1rem_minmax(0,1fr)]',
          pulse ? 'py-2.5' : 'py-3',
        )}
      >
        <time
          data-visual-dynamic="timeline-time"
          className="pt-0.5 font-mono text-[11px] tabular-nums leading-5 text-fg-dim"
        >
          {time}
        </time>
        <KindIcon
          aria-hidden="true"
          className="mt-0.5 hidden size-4 shrink-0 text-fg-dim md:block"
        />
        <div className={cn('min-w-0', multi ? 'pr-16' : 'pr-8')}>
          <button
            ref={toggleRef}
            type="button"
            aria-expanded={multi ? expanded : undefined}
            aria-controls={multi && expanded ? `${header.anchorId}-events` : undefined}
            aria-label={[header.title, header.preview, time, ...parts].filter(Boolean).join(' · ')}
            onClick={() => {
              if (multi) onToggle(header);
              else openInspector();
            }}
            className="flex w-full items-start gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong"
          >
            <MomentRowTitle header={header} parts={parts} expanded={multi ? expanded : null} />
          </button>
        </div>
      </div>
      <MomentRowActions header={header} pinned={pinned} onInspect={multi ? openInspector : null} />
      {multi && expanded ? (
        <MomentChildRows
          header={header}
          deps={deps}
          selectedId={selectedChildId}
          onCollapse={() => {
            onToggle(header);
            toggleRef.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
});

function CompactMomentRow({
  header,
  pinned,
  selected,
}: {
  header: TimelineMomentHeader;
  pinned: boolean;
  selected: boolean;
}) {
  const region = useRegionalFormat();
  const href = `/app/timeline?moment=${encodeURIComponent(header.id)}#${header.anchorId}`;
  return (
    <li
      id={header.anchorId}
      aria-current={selected ? 'true' : undefined}
      className={cn(
        'group relative -mx-3 scroll-mt-24 border-b border-border px-3 transition-colors hover:bg-surface',
        selected && 'bg-surface shadow-[inset_2px_0_0_var(--signal)]',
      )}
      data-moment-id={header.id}
    >
      <ParamLink
        href={href}
        pendingRegion={false}
        className="grid min-h-9 min-w-0 grid-cols-[auto_1fr] items-center gap-x-3 gap-y-1 py-3 text-left sm:flex sm:gap-3 sm:py-1.5"
      >
        <span
          data-visual-dynamic="timeline-time"
          className="shrink-0 font-mono text-xs tabular-nums text-fg-dim sm:min-w-[4.75rem] sm:text-[11px]"
        >
          {timeLabel(header, region)}
        </span>
        <span className="max-w-[8rem] shrink-0 truncate text-[11px] text-fg-muted">
          {header.sourceLabel}
        </span>
        <span className="order-first col-span-2 min-w-0 pr-6 text-sm leading-5 text-fg underline decoration-fg-dim underline-offset-2 group-hover:text-signal group-hover:decoration-signal sm:order-none sm:flex-1 sm:truncate sm:pr-0">
          {header.title}
        </span>
      </ParamLink>
      <div className="absolute right-2 top-1.5 flex items-center">
        <PinOverflowMenu
          target={{ kind: 'timeline_moment', key: header.id }}
          title={header.title}
          initialPinned={pinned}
          overflowClassName="opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100"
        />
      </div>
    </li>
  );
}

function DayLabel({ header, timezone }: { header: TimelineMomentHeader; timezone: string }) {
  return (
    <TimelineDayLabel
      dateKey={header.dateKey}
      occurredAt={header.endedAt}
      // Server and first client render agree on a clock-free label; the day label then
      // switches to Today/Yesterday in the browser.
      fallbackLabel={formatDisplayDateParts(
        header.dateKey,
        { timezone, locale: 'en-US' },
        { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' },
      )}
      timezone={timezone}
    />
  );
}

function dayGroups(headers: TimelineMomentHeader[]): [string, TimelineMomentHeader[]][] {
  const groups = new Map<string, TimelineMomentHeader[]>();
  for (const header of headers) {
    const group = groups.get(header.dateKey);
    if (group) group.push(header);
    else groups.set(header.dateKey, [header]);
  }
  return [...groups.entries()];
}

/**
 * Materialized moments, newest first. A multi-event row expands in place to
 * its events; an event row or the Inspect action opens the Inspector.
 */
export function TimelineMomentList({
  headers,
  pinnedMomentIds,
  focusedMomentId,
  compact = false,
  onEndReached,
  currentUserId,
  isAdmin,
  members,
  timezone,
}: Props) {
  const inspector = useInspector();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(focusedMomentId ? [focusedMomentId] : []),
  );
  const deps = useMemo<InspectorDeps>(
    () => ({ currentUserId, isAdmin, members, timezone }),
    [currentUserId, isAdmin, members, timezone],
  );
  const groups = useMemo(() => dayGroups(headers), [headers]);
  const rows = useMemo(
    () =>
      groups.flatMap(([, group]): Row[] => {
        const first = group[0];
        return first
          ? [
              { kind: 'day', header: first },
              ...group.map((header): Row => ({ kind: 'moment', header })),
            ]
          : [];
      }),
    [groups],
  );
  const toggle = useCallback((header: TimelineMomentHeader) => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(header.id)) next.delete(header.id);
      else next.add(header.id);
      return next;
    });
  }, []);
  const inspectedId = inspector.open ? (inspector.content?.id ?? null) : null;

  const autoOpened = useRef<string | null>(null);
  const showInspector = inspector.show;
  useEffect(() => {
    if (compact || !focusedMomentId || autoOpened.current === focusedMomentId) return;
    const header = headers.find((candidate) => candidate.id === focusedMomentId);
    if (!header) return;
    autoOpened.current = focusedMomentId;
    showInspector(headerInspectorContent(header, deps));
  }, [compact, deps, focusedMomentId, headers, showInspector]);

  if (compact) {
    return (
      <div aria-label="Recent timeline moments" data-timeline-mode="moments">
        {groups.map(([dateKey, group]) => (
          <section key={dateKey} aria-labelledby={`timeline-date-${dateKey}`}>
            <h2
              id={`timeline-date-${dateKey}`}
              className="-mx-3 bg-bg px-3 py-1 font-mono text-[10px] uppercase tracking-[0.14em] text-fg-dim"
            >
              {group[0] ? <DayLabel header={group[0]} timezone={timezone} /> : dateKey}
            </h2>
            <ol>
              {group.map((header) => (
                <CompactMomentRow
                  key={header.id}
                  header={header}
                  pinned={pinnedMomentIds.has(header.id)}
                  selected={header.id === focusedMomentId}
                />
              ))}
            </ol>
          </section>
        ))}
      </div>
    );
  }

  return (
    <div aria-label="Timeline moments" data-timeline-mode="moments">
      <VirtualList
        items={rows}
        getItemKey={(row) => (row.kind === 'day' ? `day:${row.header.dateKey}` : row.header.id)}
        estimateSize={(row) =>
          row.kind === 'day' ? 36 : row.header.visualWeight === 'pulse' ? 52 : 64
        }
        getScrollElement={getAppMainScrollElement}
        offsetWithinScrollElement
        onEndReached={onEndReached}
        stickyGroupHeader={STICKY_DATE_BAND}
        renderItem={(row) =>
          row.kind === 'day' ? (
            <h2
              data-slot="collection-group-header"
              className="-mx-3 bg-surface px-3 py-2.5 text-xs font-medium text-fg-muted"
            >
              <DayLabel header={row.header} timezone={timezone} />
            </h2>
          ) : (
            <MomentHeaderRow
              header={row.header}
              deps={deps}
              expanded={expanded.has(row.header.id)}
              selected={row.header.id === inspectedId || row.header.id === focusedMomentId}
              selectedChildId={expanded.has(row.header.id) ? inspectedId : null}
              pinned={pinnedMomentIds.has(row.header.id)}
              onToggle={toggle}
            />
          )
        }
      />
    </div>
  );
}
