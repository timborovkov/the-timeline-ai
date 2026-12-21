import { users } from '@timeline/db';
import type { SavedMeetingRow } from '@timeline/shared/meetings';
import { inArray } from 'drizzle-orm';
import { Search, Video } from 'lucide-react';
import type { Metadata } from 'next';

import { CollectionRow } from '@/components/collections/collection-row';
import { CollectionStatus } from '@/components/collections/collection-status';
import { CollectionToolbar } from '@/components/collections/collection-toolbar';
import { DebouncedFilterForm } from '@/components/debounced-filter-form';
import { EmptyState } from '@/components/empty-state';
import {
  ArchiveSavedMeetingButton,
  EditSavedMeetingForm,
  JoinSavedMeetingButton,
} from '@/components/meeting-forms';
import { MeetingCapturesList } from '@/components/meetings/meeting-captures-list';
import { MeetingCreateDialog } from '@/components/meetings/meeting-create-dialog';
import { ParamLink, PendingRegion } from '@/components/navigation-pending';
import { PageHeader } from '@/components/page-header';
import { PinOverflowMenu } from '@/components/pins/pin-overflow-menu';
import { Button } from '@/components/ui/button';
import { ItemActionGroup } from '@/components/ui/item-actions';
import { NativeSelect } from '@/components/ui/native-select';
import { requirePageScope } from '@/lib/action-scope';
import { formatCollectionCount } from '@/lib/collection-count';
import { loadMeetingCapturesPage } from '@/lib/collection-page-loaders';
import { db } from '@/lib/db';
import { displayMeetingLabel, displayMemberLabel, displaySourceLabel } from '@/lib/display-labels';
import { CAPTURE_FILTERS, type CaptureFilter } from '@/lib/meeting-capture-filters';
import { timezoneOptions } from '@/lib/timezones';

export const metadata: Metadata = {
  title: 'Meetings',
  description: 'Schedule and review meeting notes.',
};

type MeetingTab = 'captures' | 'saved';
const MEETING_FILTER_FORM_ID = 'meeting-filters';
const SAVED_TAB_PARAMS = { tab: 'saved' };
interface MemberOption {
  id: string;
  label: string;
}

function queryValue(value: string | undefined): string {
  return value?.trim().slice(0, 120) ?? '';
}

function captureFilter(value: string | undefined): CaptureFilter {
  return CAPTURE_FILTERS.some((filter) => filter.value === value)
    ? (value as CaptureFilter)
    : 'all';
}

function meetingHref({
  tab,
  query,
  filter,
}: {
  tab: MeetingTab;
  query?: string;
  filter?: CaptureFilter;
}): string {
  const params = new URLSearchParams();
  if (tab === 'saved') params.set('tab', 'saved');
  if (query) params.set('q', query);
  if (tab === 'captures' && filter && filter !== 'all') params.set('status', filter);
  const search = params.toString();
  return search ? `/app/meetings?${search}` : '/app/meetings';
}

function meetingTabLinkClass(active: boolean): string {
  return `rounded-t-sm px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal focus-visible:ring-offset-2 ${
    active
      ? 'border-b-2 border-signal font-medium text-fg'
      : 'text-muted-foreground hover:bg-surface-2 hover:text-fg'
  }`;
}

export default async function MeetingsPage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string; q?: string; status?: string }>;
}) {
  const { scope } = await requirePageScope();
  await scope.requireMembership();

  const params = (await searchParams) ?? {};
  const tab = params.tab === 'saved' ? 'saved' : 'captures';
  const query = queryValue(params.q);
  const filter = tab === 'captures' ? captureFilter(params.status) : 'all';

  const [capturePage, savedMeetings, usedMinutes, settings, calendarSettings, defaultRow, members] =
    await Promise.all([
      tab === 'captures'
        ? loadMeetingCapturesPage(scope, null)
        : Promise.resolve({ meetings: [], nextCursor: null }),
      tab === 'saved' ? scope.meetings.listSavedMeetings() : Promise.resolve([]),
      scope.meetings.getCurrentMonthMinutes(),
      scope.meetings.getMeetingSettings(),
      scope.calendar.getCalendarSettings(),
      scope.timeline.resolveVisibilityDefault('meeting'),
      scope.timeline.listMembers(),
    ]);
  const memberIds = members.map((m) => m.userId);
  const pinStatePromise = scope.pins.isPinnedMany(
    savedMeetings.map((meeting) => ({ kind: 'saved_meeting' as const, key: meeting.id })),
  );
  const memberUsersPromise =
    memberIds.length > 0
      ? db
          .select({ id: users.id, name: users.name, email: users.email })
          .from(users)
          .where(inArray(users.id, memberIds))
      : Promise.resolve([]);
  const [pinState, memberUsers] = await Promise.all([pinStatePromise, memberUsersPromise]);
  const memberUserMap = new Map(memberUsers.map((u) => [u.id, u] as const));
  const memberOptions = members.map((m) => {
    const u = memberUserMap.get(m.userId);
    return { id: m.userId, label: displayMemberLabel(u) };
  });
  const cap = settings.meetingMinutesCap;
  const filteredSavedMeetings = filterSavedMeetings(savedMeetings, query);
  const hasCaptureFilters = tab === 'captures' && (Boolean(query) || filter !== 'all');
  const hasSavedSearch = Boolean(query);
  const clearCurrentViewHref = meetingHref({ tab });
  // Server and browser ICU data can use different names for the same zone.
  const timezones = timezoneOptions(calendarSettings.defaultTimezone);

  return (
    <div data-app-width="collection" className="space-y-4">
      <PageHeader
        variant="collection"
        title="Meetings"
        subtitle="Invite the silent notetaker or manage meeting links for automatic capture."
        metadata={[
          {
            label: 'This month',
            value:
              cap !== null
                ? `${String(usedMinutes)} of ${String(cap)} minutes`
                : `${String(usedMinutes)} minutes`,
            mono: true,
          },
        ]}
        trailing={
          <MeetingCreateDialog
            key={tab}
            kind={tab}
            defaultVisibility={defaultRow.visibility}
            defaultVisibilityUserIds={defaultRow.visibilityUserIds}
            defaultTimezone={calendarSettings.defaultTimezone}
            timezones={timezones}
            members={memberOptions}
          />
        }
      />

      <MeetingsViewNavigation tab={tab} />

      {/* The toolbar sits flush against the first group band. */}
      <div>
        <MeetingSearchControls
          clearHref={clearCurrentViewHref}
          filter={filter}
          hasItems={capturePage.meetings.length + savedMeetings.length > 0}
          hasActiveFilters={tab === 'captures' ? hasCaptureFilters : hasSavedSearch}
          query={query}
          tab={tab}
        />

        <PendingRegion>
          {tab === 'saved' ? (
            <SavedMeetingsSection
              clearHref={clearCurrentViewHref}
              hasSearch={hasSavedSearch}
              meetings={filteredSavedMeetings}
              members={memberOptions}
              pinState={pinState}
              timezone={calendarSettings.defaultTimezone}
              timezones={timezones}
              totalCount={savedMeetings.length}
            />
          ) : (
            <MeetingCapturesSection
              clearHref={clearCurrentViewHref}
              filter={filter}
              hasActiveFilters={hasCaptureFilters}
              meetings={capturePage.meetings}
              nextCursor={capturePage.nextCursor}
              query={query}
            />
          )}
        </PendingRegion>
      </div>
    </div>
  );
}

function filterSavedMeetings(savedMeetings: SavedMeetingRow[], query: string): SavedMeetingRow[] {
  const normalizedQuery = query.toLocaleLowerCase();
  return savedMeetings.filter((meeting) => {
    if (!normalizedQuery) return true;
    return [
      displayMeetingLabel(meeting),
      meeting.description ?? '',
      displaySourceLabel(meeting.platform),
      ...meeting.aliases,
    ].some((value) => value.toLocaleLowerCase().includes(normalizedQuery));
  });
}

function MeetingsViewNavigation({ tab }: { tab: MeetingTab }) {
  return (
    <nav data-slot="collection-tabs" aria-label="Meeting views" className="flex gap-1">
      <ParamLink
        href="/app/meetings"
        aria-current={tab === 'captures' ? 'page' : undefined}
        className={meetingTabLinkClass(tab === 'captures')}
      >
        Captures
      </ParamLink>
      <ParamLink
        href="/app/meetings?tab=saved"
        aria-current={tab === 'saved' ? 'page' : undefined}
        className={meetingTabLinkClass(tab === 'saved')}
      >
        Saved
      </ParamLink>
    </nav>
  );
}

function MeetingSearchControls({
  clearHref,
  filter,
  hasActiveFilters,
  hasItems,
  query,
  tab,
}: {
  clearHref: string;
  filter: CaptureFilter;
  hasActiveFilters: boolean;
  hasItems: boolean;
  query: string;
  tab: MeetingTab;
}) {
  if (!hasItems && !hasActiveFilters) return null;

  return (
    <DebouncedFilterForm
      id={MEETING_FILTER_FORM_ID}
      basePath="/app/meetings"
      // The status select mounts only while Filters is open, so searches keep it here.
      preservedParams={
        tab === 'saved' ? SAVED_TAB_PARAMS : filter !== 'all' ? { status: filter } : undefined
      }
    >
      <search>
        <CollectionToolbar
          activeFilters={[
            ...(query
              ? [
                  {
                    key: 'query',
                    label: 'Search',
                    value: query,
                    href: meetingHref({ tab, filter }),
                  },
                ]
              : []),
            ...(tab === 'captures' && filter !== 'all'
              ? [
                  {
                    key: 'status',
                    label: 'Status',
                    value:
                      CAPTURE_FILTERS.find((option) => option.value === filter)?.label ?? filter,
                    href: meetingHref({ tab, query }),
                  },
                ]
              : []),
          ]}
        >
          <CollectionToolbar.Search>
            <label className="relative block min-w-0">
              <span className="sr-only">
                {tab === 'saved' ? 'Search saved meetings' : 'Search captures'}
              </span>
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-fg-dim"
              />
              <input
                id="meeting-search"
                name="q"
                type="search"
                defaultValue={query}
                placeholder={
                  tab === 'saved'
                    ? 'Search title, alias, or platform'
                    : 'Search title, platform, or status'
                }
                className="h-9 w-full rounded-sm border-0 bg-transparent py-1 pl-8 pr-2 text-sm text-fg outline-none transition-colors placeholder:text-fg-dim focus-visible:ring-2 focus-visible:ring-signal/40"
              />
            </label>
          </CollectionToolbar.Search>
          {tab === 'captures' ? (
            <CollectionToolbar.Filters>
              <label className="block max-w-xs space-y-1">
                <span className="block text-[11px] text-fg-dim">Capture status</span>
                {/* Filters render in a portal, so the select joins the form by id. */}
                <NativeSelect
                  id="capture-status"
                  name="status"
                  form={MEETING_FILTER_FORM_ID}
                  defaultValue={filter === 'all' ? '' : filter}
                >
                  {CAPTURE_FILTERS.map((option) => (
                    <option key={option.value} value={option.value === 'all' ? '' : option.value}>
                      {option.label}
                    </option>
                  ))}
                </NativeSelect>
              </label>
            </CollectionToolbar.Filters>
          ) : null}
          {hasActiveFilters ? (
            <CollectionToolbar.ClearAll>
              <Button asChild size="sm" variant="ghost">
                <ParamLink href={clearHref}>Clear filters</ParamLink>
              </Button>
            </CollectionToolbar.ClearAll>
          ) : null}
        </CollectionToolbar>
      </search>
    </DebouncedFilterForm>
  );
}

function SavedMeetingsSection({
  clearHref,
  hasSearch,
  meetings,
  members,
  pinState,
  timezone,
  timezones,
  totalCount,
}: {
  clearHref: string;
  hasSearch: boolean;
  meetings: SavedMeetingRow[];
  members: MemberOption[];
  pinState: Record<string, boolean>;
  timezone: string;
  timezones: readonly string[];
  totalCount: number;
}) {
  return (
    <section aria-labelledby="saved-meetings-heading">
      <h2 id="saved-meetings-heading" className="sr-only">
        Saved meetings
      </h2>
      {hasSearch ? (
        <p aria-live="polite" className="px-2 pt-3 text-xs tabular-nums text-fg-muted sm:px-3">
          {formatCollectionCount({
            matching: meetings.length,
            total: totalCount,
            filtered: true,
          })}
        </p>
      ) : null}
      {meetings.length === 0 ? (
        <EmptyState
          icon={Video}
          title={hasSearch ? 'No saved meetings match your search' : 'No saved meeting links yet'}
          body={
            hasSearch
              ? 'Try a different search or clear it to see every saved meeting.'
              : 'Save a meeting link to keep its details, permissions, and recurring schedule together.'
          }
          href={hasSearch ? clearHref : undefined}
          action={hasSearch ? 'Clear filters' : undefined}
        />
      ) : (
        <ul aria-label="Saved meetings">
          {meetings.map((saved) => (
            <li
              id={`saved-meeting-${saved.id}`}
              key={saved.id}
              // The row and its Edit details disclosure share one full-bleed rule.
              data-slot="collection-band"
              className="scroll-mt-24 border-b border-border/80"
            >
              <CollectionRow className="border-b-0">
                <CollectionRow.Title>{displayMeetingLabel(saved)}</CollectionRow.Title>
                {saved.description || saved.aliases.length > 0 ? (
                  <CollectionRow.Subtitle>
                    {saved.description ?? saved.aliases.join(', ')}
                  </CollectionRow.Subtitle>
                ) : null}
                <CollectionRow.Context>{displaySourceLabel(saved.platform)}</CollectionRow.Context>
                <CollectionRow.Metadata>
                  <CollectionStatus
                    value={saved.autoJoinEnabled ? 'active' : 'manual'}
                    label={saved.autoJoinEnabled ? 'Auto-join' : 'Manual join'}
                  />
                </CollectionRow.Metadata>
                <CollectionRow.Actions>
                  <ItemActionGroup label={`Actions for ${displayMeetingLabel(saved)}`}>
                    <JoinSavedMeetingButton query={saved.aliases[0] ?? saved.title} />
                    <PinOverflowMenu
                      target={{ kind: 'saved_meeting', key: saved.id }}
                      title={displayMeetingLabel(saved)}
                      initialPinned={pinState[`saved_meeting:${saved.id}`] ?? false}
                    />
                    <ArchiveSavedMeetingButton savedMeetingId={saved.id} />
                  </ItemActionGroup>
                </CollectionRow.Actions>
              </CollectionRow>
              <details className="px-3 pb-3">
                <summary className="cursor-pointer py-1.5 text-xs text-fg-dim hover:text-fg">
                  Edit details
                </summary>
                <div className="pt-2">
                  <EditSavedMeetingForm
                    saved={saved}
                    defaultTimezone={timezone}
                    timezones={timezones}
                    members={members}
                  />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function MeetingCapturesSection({
  clearHref,
  filter,
  hasActiveFilters,
  meetings,
  nextCursor,
  query,
}: {
  clearHref: string;
  filter: CaptureFilter;
  hasActiveFilters: boolean;
  meetings: {
    id: string;
    title: string | null;
    platform: string;
    status: string;
    createdAt: string;
    scheduledStartAt: string | null;
    pinned: boolean;
  }[];
  nextCursor: string | null;
  query: string;
}) {
  return (
    <section aria-labelledby="meeting-captures-heading">
      {/* Upcoming and month bands carry the visible structure. */}
      <h2 id="meeting-captures-heading" className="sr-only">
        Meeting captures
      </h2>
      <MeetingCapturesList
        clearHref={clearHref}
        filter={filter}
        hasActiveFilters={hasActiveFilters}
        initialMeetings={meetings}
        nextCursor={nextCursor}
        query={query}
      />
    </section>
  );
}
