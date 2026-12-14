import type { ImpactItem, ImpactKind, TimelineMomentDiagnostic } from '@/lib/timeline-moments';
import { timelineMomentDiagnostics } from '@/lib/timeline-moments';
import type { TimelineEvent } from '@/lib/timeline-types';

interface TimelinePageData {
  items: TimelineEvent[];
  nextCursor: string | null;
  impactItems: Record<string, ImpactItem[]>;
  diagnostics: TimelinePageDiagnostics;
}

interface TimelinePageDiagnostics {
  mode: 'events';
  scannedPageCount: number;
  scannedRawEventCount: number;
  returnedRawEventCount: number;
  returnedMomentCount: null;
  maxScanPagesReached: boolean;
  boundaryCursorAdjusted: false;
  providerMetadata: TimelineProviderMetadataDiagnostics;
}

interface TimelineProviderMetadataDiagnostics {
  total: number;
  affectedEventCount: number;
  byProvider: Record<string, { count: number; missingFields: Record<string, number> }>;
  diagnostics: TimelineMomentDiagnostic[];
}

interface TimelinePageWindow {
  items: TimelineEvent[];
  nextCursor: string | null;
}

interface CollectTimelinePageOptions {
  cursor?: string | null;
  focusEventId?: string | null;
  impact?: ImpactKind[] | null;
  timezone?: string;
  limit?: number;
  maxScanPages?: number;
  fetchPage: (input: { cursor: string | null; limit: number }) => Promise<TimelinePageWindow>;
  fetchEventsByIds?: (eventIds: string[]) => Promise<TimelineEvent[]>;
  hydrateImpact: (eventIds: string[]) => Promise<Record<string, ImpactItem[]>>;
  /** Provider-metadata diagnostics inspect every returned event; opt in for debug views. */
  includeProviderMetadataDiagnostics?: boolean;
}

interface SerializableTimelineEvent {
  id: string;
  teamId: string;
  authorUserId: string | null;
  source: TimelineEvent['source'];
  contentText: string | null;
  contentAudioUrl: string | null;
  occurredAt: Date;
  createdAt: Date;
  visibility: TimelineEvent['visibility'];
  visibilityUserIds: string[] | null;
  visibilityOwnerUserId: string | null;
  sourceMetadata: unknown;
}

const DEFAULT_PAGE_SIZE = 30;
const DEFAULT_MAX_SCAN_PAGES = 10;

export function serializeTimelineEvent(event: SerializableTimelineEvent): TimelineEvent {
  return {
    ...event,
    occurredAt: event.occurredAt.toISOString(),
    createdAt: event.createdAt.toISOString(),
  };
}

/**
 * One page of the All events view: raw events, newest first. An impact filter
 * scans a bounded number of pages for events that carry the requested impact.
 */
export async function collectTimelinePage({
  cursor = null,
  focusEventId = null,
  impact = null,
  timezone,
  limit = DEFAULT_PAGE_SIZE,
  maxScanPages = DEFAULT_MAX_SCAN_PAGES,
  fetchPage,
  fetchEventsByIds,
  hydrateImpact,
  includeProviderMetadataDiagnostics = false,
}: CollectTimelinePageOptions): Promise<TimelinePageData> {
  const allowed = new Set(impact ?? []);
  const items: TimelineEvent[] = [];
  const impactItems: Record<string, ImpactItem[]> = {};
  let scanCursor = cursor;
  let nextCursor: string | null = null;
  let scannedPageCount = 0;
  let scannedRawEventCount = 0;
  let maxScanPagesReached = false;

  for (let scanned = 0; scanned < (allowed.size > 0 ? maxScanPages : 1); scanned++) {
    const page = await fetchPage({ cursor: scanCursor, limit });
    scannedPageCount += 1;
    scannedRawEventCount += page.items.length;
    const pageImpact = await hydrateImpact(page.items.map((event) => event.id));
    for (const event of page.items) {
      const eventImpact = pageImpact[event.id];
      if (allowed.size > 0 && !eventImpact?.some((item) => allowed.has(item.kind))) continue;
      items.push(event);
      if (eventImpact) impactItems[event.id] = eventImpact;
    }
    nextCursor = page.nextCursor;
    if (allowed.size === 0 || !nextCursor || items.length >= limit) break;
    if (scanned + 1 >= maxScanPages) maxScanPagesReached = true;
    scanCursor = nextCursor;
  }

  const withFocus = cursor
    ? items
    : await includeFocusedEvent(items, focusEventId, fetchEventsByIds);
  const pageIds = new Set(items.map((event) => event.id));
  const focusedIds = withFocus.filter((event) => !pageIds.has(event.id)).map((event) => event.id);
  if (focusedIds.length > 0) Object.assign(impactItems, await hydrateImpact(focusedIds));

  return {
    items: withFocus,
    nextCursor,
    impactItems,
    diagnostics: {
      mode: 'events',
      scannedPageCount,
      scannedRawEventCount,
      returnedRawEventCount: withFocus.length,
      returnedMomentCount: null,
      maxScanPagesReached,
      boundaryCursorAdjusted: false,
      providerMetadata: summarizeProviderMetadataDiagnostics(
        includeProviderMetadataDiagnostics ? withFocus : [],
        timezone,
      ),
    },
  };
}

function summarizeProviderMetadataDiagnostics(
  events: TimelineEvent[],
  timezone?: string,
): TimelineProviderMetadataDiagnostics {
  const diagnostics = timelineMomentDiagnostics(events, { timezone });
  const byProvider: TimelineProviderMetadataDiagnostics['byProvider'] = {};
  for (const diagnostic of diagnostics) {
    const provider = diagnostic.provider ?? diagnostic.source;
    const entry = byProvider[provider] ?? { count: 0, missingFields: {} };
    entry.count += 1;
    for (const field of diagnostic.missingFields) {
      entry.missingFields[field] = (entry.missingFields[field] ?? 0) + 1;
    }
    byProvider[provider] = entry;
  }
  return {
    total: diagnostics.length,
    affectedEventCount: new Set(diagnostics.map((diagnostic) => diagnostic.eventId)).size,
    byProvider,
    diagnostics,
  };
}

async function includeFocusedEvent(
  items: TimelineEvent[],
  focusEventId: string | null,
  fetchEventsByIds: CollectTimelinePageOptions['fetchEventsByIds'],
): Promise<TimelineEvent[]> {
  if (!focusEventId || items.some((event) => event.id === focusEventId) || !fetchEventsByIds) {
    return items;
  }
  const focused = await fetchEventsByIds([focusEventId]);
  if (focused.length === 0) return items;
  return [...focused, ...items].sort(
    (a, b) => new Date(b.occurredAt).getTime() - new Date(a.occurredAt).getTime(),
  );
}
