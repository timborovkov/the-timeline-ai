import { users } from '@timeline/db';
import { UUID_RE } from '@timeline/shared/identifiers';
import { withTeam } from '@timeline/shared/team-scope';
import type { TimelineMomentHeader } from '@timeline/shared/timeline-moments/header';
import { inArray } from 'drizzle-orm';
import { X } from 'lucide-react';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import type { ComponentProps } from 'react';

import { CollectionToolbar } from '@/components/collections/collection-toolbar';
import { DebouncedFilterForm } from '@/components/debounced-filter-form';
import { FilterMultiSelect } from '@/components/filter-multi-select';
import { PendingRegion } from '@/components/navigation-pending';
import { ScrollableNav } from '@/components/scrollable-nav';
import { TimelineFeed } from '@/components/timeline-feed';
import {
  TimelineModeInput,
  TimelineModeLink,
  TimelineModeProvider,
  TimelineModeToggle,
} from '@/components/timeline-mode';
import { TimelineSearchField } from '@/components/timeline-search-field';
import { TimelineSourceFilterControls } from '@/components/timeline-source-filter-controls';
import { TimelineToolbarFrame } from '@/components/timeline-toolbar-frame';
import { requirePageScope } from '@/lib/action-scope';
import { db } from '@/lib/db';
import { displayMemberLabel } from '@/lib/display-labels';
import { signTimelineAudioUrls } from '@/lib/timeline-audio';
import { listTimelineCapturedFilesByEventId } from '@/lib/timeline-captured-files';
import {
  TIMELINE_IMPACT_FILTERS,
  TIMELINE_PRESETS,
  TIMELINE_UPCOMING_DAYS,
  isTimelinePresetActive,
  parseTimelineImpacts,
  parseTimelineOrigins,
  parseTimelineSources,
  resolveTimelineDateWindow,
  timelineHref,
  timelineOriginOptions,
  timelineOriginValue,
  timelineSourceValues,
} from '@/lib/timeline-controls';
import { collectTimelineMomentHeaderPage } from '@/lib/timeline-moment-header-page';
import { collectTimelinePage, serializeTimelineEvent } from '@/lib/timeline-page';

export const metadata: Metadata = {
  title: 'Timeline',
  description: 'Explore and filter the team timeline.',
};

interface Props {
  searchParams: Promise<{
    author?: string;
    from?: string;
    to?: string;
    source?: string;
    origin?: string;
    impact?: string;
    event?: string;
    q?: string;
    mode?: string;
    moment?: string;
  }>;
}

type SearchParams = Awaited<Props['searchParams']>;
type TimelineMode = 'moments' | 'events';
type TimelineUserMap = Map<string, { id: string; name: string | null; email: string }>;
interface TimelineMember {
  userId: string;
}
type TimelineFeedProps = ComponentProps<typeof TimelineFeed>;
interface TimelineBaseParams extends Record<string, string | null | undefined> {
  author: string | null;
  from: string | null;
  impact: string | null;
  mode: string | null;
  origin: string | null;
  source: string | null;
  to: string | null;
}

function parseTimelineMode(input: string | undefined): TimelineMode {
  return input === 'events' ? 'events' : 'moments';
}

function parseMomentId(input: string | undefined): string | undefined {
  if (!input || input.length > 500) return undefined;
  return input.startsWith('moment:') ? input : undefined;
}

function parseUuid(input: string | undefined): string | undefined {
  if (!input) return undefined;
  return UUID_RE.test(input) ? input : undefined;
}

function parseUuids(input: string | undefined): string[] {
  if (!input) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input.split(',')) {
    const part = raw.trim();
    if (UUID_RE.test(part) && !seen.has(part)) {
      seen.add(part);
      out.push(part);
    }
  }
  return out;
}

function toDateInputValue(input: string | undefined): string {
  return input && /^\d{4}-\d{2}-\d{2}$/.test(input) ? input : '';
}

export default async function TimelinePage({ searchParams }: Props) {
  const {
    sp,
    members,
    userMap,
    baseParams,
    hasFilters,
    hasPanelFilters,
    sourceFilters,
    sourceFilterValue,
    originFilterValue,
    originOptions,
    impactFilters,
    impactFilterValue,
    focusEventId,
    focusMomentId,
    authorFilterValue,
    events,
    headers,
    focusedMomentId,
    pinnedMomentIds,
    timelinePage,
    userRows,
    audioUrlMap,
    artifactClusters,
    capturedFiles,
    session,
    isAdmin,
    timezone,
    mode,
    dateWindow,
  } = await loadTimelinePage({ searchParams });
  return (
    <div data-app-width="collection" data-app-layout="flush-top" className="relative">
      <h1 className="sr-only">Timeline</h1>
      <TimelineBrowserSection
        sp={sp}
        members={members}
        userMap={userMap}
        baseParams={baseParams}
        hasFilters={hasFilters}
        hasPanelFilters={hasPanelFilters}
        sourceFilters={sourceFilters}
        sourceFilterValue={sourceFilterValue}
        originFilterValue={originFilterValue}
        originOptions={originOptions}
        impactFilters={impactFilters}
        impactFilterValue={impactFilterValue}
        focusEventId={focusEventId}
        focusMomentId={focusMomentId}
        authorFilterValue={authorFilterValue}
        events={events}
        headers={headers}
        focusedMomentId={focusedMomentId}
        pinnedMomentIds={pinnedMomentIds}
        nextCursor={timelinePage.nextCursor}
        userRows={userRows}
        audioUrlMap={audioUrlMap}
        impactItems={timelinePage.impactItems}
        artifactClusters={artifactClusters}
        capturedFiles={capturedFiles}
        currentUserId={session.user.id}
        isAdmin={isAdmin}
        timezone={timezone}
        mode={mode}
        todayInput={dateWindow.todayInput}
        maxUpcomingInput={dateWindow.maxUpcomingInput}
      />
    </div>
  );
}

function TimelineBrowserSection({
  sp,
  members,
  userMap,
  baseParams,
  hasFilters,
  hasPanelFilters,
  sourceFilters,
  sourceFilterValue,
  originFilterValue,
  originOptions,
  impactFilters,
  impactFilterValue,
  focusEventId,
  focusMomentId,
  authorFilterValue,
  events,
  headers,
  focusedMomentId,
  pinnedMomentIds,
  nextCursor,
  userRows,
  audioUrlMap,
  impactItems,
  artifactClusters,
  capturedFiles,
  currentUserId,
  isAdmin,
  timezone,
  mode,
  todayInput,
  maxUpcomingInput,
}: {
  sp: SearchParams;
  members: TimelineMember[];
  userMap: TimelineUserMap;
  baseParams: TimelineBaseParams;
  hasFilters: boolean;
  hasPanelFilters: boolean;
  sourceFilters: ReturnType<typeof parseTimelineSources>;
  sourceFilterValue: string;
  originFilterValue: string;
  originOptions: ReturnType<typeof timelineOriginOptions>;
  impactFilters: ReturnType<typeof parseTimelineImpacts>;
  impactFilterValue: string;
  focusEventId: string | undefined;
  focusMomentId: string | undefined;
  authorFilterValue: string;
  events: TimelineFeedProps['initialPage']['items'];
  headers: TimelineMomentHeader[];
  focusedMomentId: string | null;
  pinnedMomentIds: string[];
  nextCursor: TimelineFeedProps['initialPage']['nextCursor'];
  userRows: { id: string; name: string | null; email: string }[];
  audioUrlMap: Map<string, string>;
  impactItems: TimelineFeedProps['initialPage']['impactItems'];
  artifactClusters: TimelineFeedProps['initialPage']['artifactClusters'];
  capturedFiles: TimelineFeedProps['initialPage']['capturedFiles'];
  currentUserId: string;
  isAdmin: boolean;
  timezone: string;
  mode: TimelineMode;
  todayInput: string;
  maxUpcomingInput: string;
}) {
  return (
    <TimelineModeProvider>
      <section>
        <TimelineToolbarFrame>
          <TimelineFilterPanel
            members={members}
            userMap={userMap}
            baseParams={baseParams}
            hasPanelFilters={hasPanelFilters}
            sourceFilterValue={sourceFilterValue}
            originFilterValue={originFilterValue}
            originOptions={originOptions}
            impactFilterValue={impactFilterValue}
            authorFilterValue={authorFilterValue}
            fromValue={toDateInputValue(sp.from)}
            toValue={toDateInputValue(sp.to)}
            todayInput={todayInput}
            maxUpcomingInput={maxUpcomingInput}
            sourceFilters={sourceFilters}
            impactFilters={impactFilters}
            hasOriginFilter={Boolean(originFilterValue)}
          />
        </TimelineToolbarFrame>
        <PendingRegion>
          <TimelineFeed
            initialPage={{
              version: 'timeline_moments_page.v1',
              groupingVersion: 'timeline_grouping.v1',
              mode,
              ...(mode === 'moments' ? { headers, focusedMomentId } : {}),
              pinnedMomentIds,
              items: events,
              nextCursor,
              authors: Object.fromEntries(userRows.map((row) => [row.id, row])),
              audioUrls: Object.fromEntries(audioUrlMap),
              impactItems,
              artifactClusters,
              capturedFiles,
            }}
            filters={{
              author: authorFilterValue || null,
              from: sp.from ?? null,
              to: sp.to ?? null,
              source: sourceFilterValue || null,
              origin: originFilterValue || null,
              impact: impactFilterValue || null,
              event: focusEventId ?? null,
              moment: focusMomentId ?? null,
            }}
            currentUserId={currentUserId}
            isAdmin={isAdmin}
            members={members.map((member) => {
              const user = userMap.get(member.userId);
              return { id: member.userId, label: displayMemberLabel(user) };
            })}
            impactFilter={impactFilters}
            focusEventId={focusEventId ?? null}
            focusMomentId={focusMomentId ?? null}
            timezone={timezone}
            mode={mode}
            emptyStates={{
              moments: timelineEmptyState(hasFilters, 'moments'),
              events: timelineEmptyState(hasFilters, 'events'),
            }}
          />
        </PendingRegion>
      </section>
    </TimelineModeProvider>
  );
}

function TimelineFilterPanel({
  members,
  userMap,
  baseParams,
  hasPanelFilters,
  sourceFilterValue,
  originFilterValue,
  originOptions,
  impactFilterValue,
  authorFilterValue,
  fromValue,
  toValue,
  todayInput,
  maxUpcomingInput,
  sourceFilters,
  impactFilters,
  hasOriginFilter,
}: {
  members: TimelineMember[];
  userMap: TimelineUserMap;
  baseParams: TimelineBaseParams;
  hasPanelFilters: boolean;
  sourceFilterValue: string;
  originFilterValue: string;
  originOptions: ReturnType<typeof timelineOriginOptions>;
  impactFilterValue: string;
  authorFilterValue: string;
  fromValue: string;
  toValue: string;
  todayInput: string;
  maxUpcomingInput: string;
  sourceFilters: ReturnType<typeof parseTimelineSources>;
  impactFilters: ReturnType<typeof parseTimelineImpacts>;
  hasOriginFilter: boolean;
}) {
  const formId = 'timeline-collection-filters';
  const upcomingHref = timelineHref(baseParams, {
    from: todayInput,
    to: maxUpcomingInput,
  });
  const upcomingActive = fromValue === todayInput && toValue === maxUpcomingInput;
  const activePreset = TIMELINE_PRESETS.find((preset) =>
    isTimelinePresetActive(preset, {
      sourceFilters,
      impactCount: impactFilters.length,
      hasOriginFilter,
    }),
  );
  const upcomingCurrent = upcomingActive && (!activePreset || 'all' in activePreset);
  const currentPreset = upcomingCurrent ? 'Upcoming' : activePreset?.label;
  const upcomingClassName = `inline-flex min-h-9 items-center rounded-sm px-2.5 text-xs font-medium transition-colors ${upcomingActive ? 'bg-signal-soft text-signal' : 'text-fg-muted hover:bg-surface hover:text-fg'}`;
  return (
    <DebouncedFilterForm id={formId} basePath="/app/timeline">
      <TimelineModeInput />
      <CollectionToolbar
        activeFilters={
          hasPanelFilters
            ? [
                {
                  key: 'filters',
                  label: 'Timeline filters',
                  value: upcomingActive
                    ? `Upcoming · ${String(TIMELINE_UPCOMING_DAYS)} days`
                    : 'On',
                  // The server's baseParams miss a client-side switch to All events.
                  clear: (
                    <TimelineModeLink
                      href={timelineHref(baseParams, {
                        author: null,
                        from: null,
                        to: null,
                        source: null,
                        origin: null,
                        impact: null,
                      })}
                      scroll={false}
                      aria-label="Remove timeline filters"
                      className="inline-flex size-6 items-center justify-center rounded-sm hover:bg-bg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50"
                    >
                      <X aria-hidden="true" className="size-3" />
                    </TimelineModeLink>
                  ),
                },
              ]
            : []
        }
      >
        <CollectionToolbar.Search>
          <TimelineSearchField
            source={sourceFilterValue || null}
            from={fromValue || null}
            to={toValue || null}
          />
        </CollectionToolbar.Search>
        <CollectionToolbar.Filters>
          <div className="flex min-w-0 flex-wrap items-end gap-2">
            <TimelineSourceFilterControls
              key={`timeline-source-filters:${sourceFilterValue}:${originFilterValue}`}
              source={sourceFilterValue}
              origin={originFilterValue}
              originOptions={originOptions}
              form={formId}
            />
            <FilterMultiSelect
              key={`timeline-impact:${impactFilterValue}`}
              name="impact"
              label="Impact"
              defaultValue={impactFilterValue}
              placeholder="All impact"
              options={TIMELINE_IMPACT_FILTERS.map((value) => ({ value, label: value }))}
              form={formId}
            />
            <FilterMultiSelect
              key={`timeline-author:${authorFilterValue}`}
              name="author"
              label="Author"
              defaultValue={authorFilterValue}
              placeholder="Everyone"
              options={members.map((member) => {
                const user = userMap.get(member.userId);
                return {
                  value: member.userId,
                  label: displayMemberLabel(user),
                };
              })}
              form={formId}
            />
            <TimelineDateField name="from" label="From" value={fromValue} form={formId} />
            <TimelineDateField
              name="to"
              label="To"
              value={toValue}
              form={formId}
              max={maxUpcomingInput}
            />
            <TimelineModeLink
              href={upcomingHref}
              aria-current={upcomingActive ? 'page' : undefined}
              className={upcomingClassName}
            >
              Upcoming · {TIMELINE_UPCOMING_DAYS} days
            </TimelineModeLink>
          </div>
        </CollectionToolbar.Filters>

        <CollectionToolbar.View>
          <TimelineModeToggle />
        </CollectionToolbar.View>
      </CollectionToolbar>
      <div data-slot="collection-band" className="border-b border-border">
        <ScrollableNav
          label="Timeline presets"
          cue="Swipe or scroll for more timeline filters."
          activeKey={currentPreset}
          className="py-1"
          itemsClassName="gap-1.5"
        >
          <TimelineModeLink
            href={upcomingHref}
            aria-current={upcomingCurrent ? 'page' : undefined}
            className={upcomingClassName}
          >
            Upcoming · {TIMELINE_UPCOMING_DAYS} days
          </TimelineModeLink>
          {TIMELINE_PRESETS.map((preset) => {
            const href =
              'all' in preset
                ? timelineHref(baseParams, { source: null, origin: null, impact: null })
                : timelineHref(baseParams, { source: preset.source, origin: null, impact: null });
            const active = preset === activePreset;
            return (
              <TimelineModeLink
                key={preset.label}
                href={href}
                aria-current={preset.label === currentPreset ? 'page' : undefined}
                className={`inline-flex min-h-11 items-center rounded-sm px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:min-h-9 ${active ? 'bg-signal-soft text-signal' : 'text-fg-muted hover:bg-surface hover:text-fg'}`}
              >
                {preset.label}
              </TimelineModeLink>
            );
          })}
        </ScrollableNav>
      </div>
      <div className="sr-only">
        {hasPanelFilters ? (
          <TimelineModeLink
            href={timelineHref(baseParams, {
              author: null,
              from: null,
              to: null,
              source: null,
              origin: null,
              impact: null,
            })}
            className="inline-flex h-9 items-center rounded-sm border border-border bg-bg px-3 text-sm text-fg-muted transition-colors hover:border-border-strong hover:text-fg"
          >
            Clear
          </TimelineModeLink>
        ) : null}
      </div>
    </DebouncedFilterForm>
  );
}

function TimelineDateField({
  name,
  label,
  value,
  form,
  max,
}: {
  name: string;
  label: string;
  value: string;
  form?: string;
  max?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className="text-xs font-medium text-fg-muted">{label}</span>
      <input
        type="date"
        name={name}
        defaultValue={value}
        form={form}
        max={max}
        className="h-9 rounded-sm border border-border bg-bg px-2 text-sm font-mono focus-visible:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/40 focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
      />
    </label>
  );
}

async function loadTimelinePage({ searchParams }: Props) {
  const { session, active } = await requirePageScope();

  const sp = await searchParams;
  if (sp.q?.trim()) {
    const next = new URLSearchParams({ q: sp.q.trim() });
    if (sp.source) next.set('source', sp.source);
    if (sp.from) next.set('from', sp.from);
    if (sp.to) next.set('to', sp.to);
    redirect(`/app/search?${next.toString()}`);
  }

  const scope = withTeam(db, active.teamId, session.user.id);
  const [role, calendarSettings] = await Promise.all([
    scope.requireMembership(),
    scope.calendar.getCalendarSettings(),
  ]);
  const isAdmin = role === 'owner' || role === 'admin';
  const timezone = calendarSettings.defaultTimezone;

  const authorFilters = parseUuids(sp.author);
  const authorFilterValue = authorFilters.join(',');
  const sourceFilters = parseTimelineSources(sp.source);
  const sourceFilterValue = sourceFilters.join(',');
  const originFilters = parseTimelineOrigins(sp.origin);
  const originFilterValue = originFilters.map(timelineOriginValue).join(',');
  if (originFilters.length > 0 && sourceFilters.length > 0) {
    redirect(timelineHref({ ...sp, source: null }, { origin: originFilterValue }));
  }
  const sourceValues = originFilters.length > 0 ? undefined : timelineSourceValues(sourceFilters);
  const impactFilters = parseTimelineImpacts(sp.impact);
  const impactFilterValue = impactFilters.join(',');
  const focusEventId = parseUuid(sp.event);
  const focusMomentId = parseMomentId(sp.moment);
  const mode = parseTimelineMode(sp.mode);
  const dateWindow = resolveTimelineDateWindow(sp, timezone);
  if (dateWindow.wasUpcomingClamped) {
    redirect(timelineHref(sp, { to: dateWindow.effectiveToInput }));
  }
  const fromFilter = dateWindow.from;
  const toQueryFilter = dateWindow.to;

  const [headerPage, eventsPage, members, sourceFacets] = await Promise.all([
    mode === 'moments'
      ? collectTimelineMomentHeaderPage({
          impact: impactFilters,
          focusEventId,
          focusMomentId,
          timezone,
          fetchMoments: ({ cursor, limit }) =>
            scope.timeline.listMomentsPage({
              authorUserId: authorFilters.length > 0 ? authorFilters : undefined,
              from: fromFilter,
              to: toQueryFilter,
              source: sourceValues,
              origins: originFilters,
              cursor: cursor ?? undefined,
              limit,
            }),
          fetchMomentEventIds: (momentIds) => scope.timeline.listMomentEventIds(momentIds),
          hydrateImpact: (eventIds) => scope.timeline.listImpactItems(eventIds),
          fetchMomentByPublicId: (publicId) => scope.timeline.getMomentByPublicId(publicId),
          fetchMomentForEvent: (eventId) => scope.timeline.getMomentForEvent(eventId),
        })
      : null,
    mode === 'events'
      ? collectTimelinePage({
          impact: impactFilters,
          focusEventId,
          timezone,
          fetchPage: async ({ cursor, limit }) => {
            const page = await scope.timeline.listEventsPage({
              authorUserId: authorFilters.length > 0 ? authorFilters : undefined,
              from: fromFilter,
              to: toQueryFilter,
              source: sourceValues,
              origins: originFilters,
              cursor: cursor ?? undefined,
              limit,
            });
            return {
              items: page.items.map(serializeTimelineEvent),
              nextCursor: page.nextCursor,
            };
          },
          fetchEventsByIds: async (eventIds) =>
            (await scope.timeline.getEventsByIds(eventIds)).map(serializeTimelineEvent),
          hydrateImpact: (eventIds) => scope.timeline.listImpactItems(eventIds),
        })
      : null,
    scope.timeline.listMembers(),
    scope.timeline.listSourceFacets(),
  ]);
  const timelinePage = eventsPage ?? {
    items: [],
    nextCursor: headerPage?.nextCursor ?? null,
    impactItems: {},
  };
  const headers = headerPage?.headers ?? [];
  const focusedMomentId = headerPage?.focusedMomentId ?? null;
  const events = timelinePage.items;
  const eventIds = events.map((event) => event.id);

  const userIds = Array.from(
    new Set([
      ...events.map((e) => e.authorUserId).filter((v): v is string => v !== null),
      ...members.map((m) => m.userId),
    ]),
  );
  const [userRows, audioUrls, capturedFiles, artifactClusters] = await Promise.all([
    userIds.length > 0
      ? db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(inArray(users.id, userIds))
      : Promise.resolve([]),
    signTimelineAudioUrls(events),
    listTimelineCapturedFilesByEventId(scope, eventIds),
    scope.timeline.listArtifactClusters(eventIds),
  ]);
  const userMap = new Map(userRows.map((m) => [m.id, m] as const));
  const audioUrlMap = new Map(Object.entries(audioUrls));

  const hasPanelFilters =
    authorFilters.length > 0 ||
    fromFilter !== undefined ||
    Boolean(dateWindow.effectiveToInput) ||
    sourceFilters.length > 0 ||
    originFilters.length > 0 ||
    impactFilters.length > 0;
  const hasFilters = hasPanelFilters;
  const originOptions = timelineOriginOptions(sourceFacets);
  const momentPinState: Record<string, boolean> =
    headers.length > 0
      ? await scope.pins.isPinnedMany(
          headers.map((header) => ({ kind: 'timeline_moment' as const, key: header.id })),
        )
      : {};
  const pinnedMomentIds = headers.flatMap((header) =>
    momentPinState[`timeline_moment:${header.id}`] ? [header.id] : [],
  );
  const baseParams = {
    author: authorFilterValue || null,
    from: sp.from ?? null,
    impact: impactFilterValue || null,
    source: sourceFilterValue || null,
    to: sp.to ?? null,
    event: focusEventId ?? null,
    moment: focusMomentId ?? null,
    mode: mode === 'events' ? 'events' : null,
    origin: originFilterValue || null,
  };

  return {
    sp,
    members,
    userMap,
    baseParams,
    hasFilters,
    hasPanelFilters,
    sourceFilters,
    sourceFilterValue,
    originFilterValue,
    originOptions,
    impactFilters,
    impactFilterValue,
    focusEventId,
    focusMomentId,
    authorFilterValue,
    events,
    headers,
    focusedMomentId,
    pinnedMomentIds,
    timelinePage,
    userRows,
    audioUrlMap,
    artifactClusters,
    capturedFiles,
    session,
    isAdmin,
    timezone,
    mode,
    dateWindow,
  };
}

function timelineEmptyState(hasFilters: boolean, mode: TimelineMode) {
  return {
    emptyLabel: hasFilters
      ? mode === 'events'
        ? 'No events match this view'
        : 'No moments match this view'
      : mode === 'events'
        ? 'No events yet'
        : 'No moments yet',
    emptyAction: {
      href: hasFilters ? '/app/timeline' : '/app#capture',
      label: hasFilters ? 'Clear timeline filters' : 'Capture first event',
      body: hasFilters
        ? mode === 'events'
          ? 'The archive is still intact. Clear the filters or broaden your search to see more events.'
          : 'The archive is still intact. Clear the filters or broaden your search to see more moments.'
        : 'Start from Home with one raw note, decision, or follow-up.',
    },
  };
}
