import {
  toTimelineMomentHeader,
  type TimelineMomentHeader,
  type TimelineMomentHeaderRow,
} from '@timeline/shared/timeline-moments/header';

import type { ImpactItem, ImpactKind } from '@/lib/timeline-moments';

const DEFAULT_LIMIT = 30;
/** An impact filter reads member facts per page; stop after this many pages. */
const IMPACT_SCAN_PAGES = 10;

interface CollectTimelineMomentHeaderPageOptions {
  cursor?: string | null;
  impact?: ImpactKind[] | null;
  focusEventId?: string | null;
  focusMomentId?: string | null;
  timezone: string;
  limit?: number;
  fetchMoments: (input: {
    cursor: string | null;
    limit: number;
  }) => Promise<{ items: TimelineMomentHeaderRow[]; nextCursor: string | null }>;
  fetchMomentEventIds: (momentIds: string[]) => Promise<Record<string, string[]>>;
  hydrateImpact: (eventIds: string[]) => Promise<Record<string, ImpactItem[]>>;
  fetchMomentByPublicId: (publicId: string) => Promise<TimelineMomentHeaderRow | null>;
  fetchMomentForEvent: (eventId: string) => Promise<TimelineMomentHeaderRow | null>;
}

export interface TimelineMomentHeaderPageData {
  headers: TimelineMomentHeader[];
  nextCursor: string | null;
  /** Public id of the moment a deep link targets, when it is visible. */
  focusedMomentId: string | null;
}

async function impactMatches(
  rows: TimelineMomentHeaderRow[],
  allowed: ReadonlySet<ImpactKind>,
  options: Pick<CollectTimelineMomentHeaderPageOptions, 'fetchMomentEventIds' | 'hydrateImpact'>,
): Promise<TimelineMomentHeaderRow[]> {
  if (rows.length === 0) return [];
  const memberIds = await options.fetchMomentEventIds(rows.map((row) => row.id));
  const impact = await options.hydrateImpact(Object.values(memberIds).flat());
  return rows.filter((row) =>
    (memberIds[row.id] ?? []).some((eventId) =>
      (impact[eventId] ?? []).some((item) => allowed.has(item.kind)),
    ),
  );
}

/**
 * One page of materialized moment headers. Without an impact filter this is a
 * single keyset read; an impact filter scans a bounded number of pages.
 */
export async function collectTimelineMomentHeaderPage(
  options: CollectTimelineMomentHeaderPageOptions,
): Promise<TimelineMomentHeaderPageData> {
  const limit = options.limit ?? DEFAULT_LIMIT;
  const allowed = new Set(options.impact ?? []);
  let rows: TimelineMomentHeaderRow[] = [];
  let nextCursor: string | null = null;

  if (allowed.size === 0) {
    const page = await options.fetchMoments({ cursor: options.cursor ?? null, limit });
    rows = page.items;
    nextCursor = page.nextCursor;
  } else {
    let cursor = options.cursor ?? null;
    for (let scanned = 0; scanned < IMPACT_SCAN_PAGES; scanned++) {
      const page = await options.fetchMoments({ cursor, limit });
      rows.push(...(await impactMatches(page.items, allowed, options)));
      nextCursor = page.nextCursor;
      if (!nextCursor || rows.length >= limit) break;
      cursor = nextCursor;
    }
  }

  let focused: TimelineMomentHeaderRow | null = null;
  if (!options.cursor) {
    if (options.focusMomentId) focused = await options.fetchMomentByPublicId(options.focusMomentId);
    if (!focused && options.focusEventId) {
      focused = await options.fetchMomentForEvent(options.focusEventId);
    }
  }
  if (focused && !rows.some((row) => row.id === focused.id)) {
    rows = [...rows, focused].sort(
      (a, b) => b.endedAt.getTime() - a.endedAt.getTime() || b.id.localeCompare(a.id),
    );
  }

  return {
    headers: rows.map((row) => toTimelineMomentHeader(row, options.timezone)),
    nextCursor,
    focusedMomentId: focused ? toTimelineMomentHeader(focused, options.timezone).id : null,
  };
}
