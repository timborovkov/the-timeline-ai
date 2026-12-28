import type { CalendarEventWithRedaction, CreateCalendarEventInput } from '#src/calendar/index.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { stableStringify } from '#src/suggestions/dedupe-key.js';
import { calendarCreatePayload } from '#src/suggestions/kinds/calendar.js';
import { LOCAL_DATE_RE } from '#src/suggestions/lifecycle-payload.js';
import { normalizeCalendarProposalAliases } from '#src/suggestions/proposal-payload.js';
import type {
  CalendarResolutionEventSummary,
  CalendarResolutionHint,
  SuggestionBundle,
  SuggestionItem,
} from '#src/suggestions/types.js';
import { localDateFromInstant, localDateSpanToUtcRange } from '#src/time/index.js';

const CALENDAR_SUBJECT_STOPWORDS = new Set([
  'and',
  'audit',
  'auditing',
  'calendar',
  'call',
  'discussion',
  'discuss',
  'event',
  'for',
  'kanssa',
  'meeting',
  'model',
  'operating',
  'palaveri',
  'pipeline',
  'regarding',
  'review',
  'scheduled',
  'tapaaminen',
  'team',
  'teams',
  'the',
  'with',
]);
const CALENDAR_SEMANTIC_MATCH_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const CALENDAR_MATCH_PAGE_SIZE = 200;

export function normalizeCalendarPayload(
  item: { title: string; proposedPayload: unknown },
  opts: {
    fallbackTitle: boolean;
    defaultTimezone?: string;
    inferAllDayFromDateOnly?: boolean;
    materializeDefaultTimezone?: boolean;
  },
): Record<string, unknown> {
  const payload =
    item.proposedPayload &&
    typeof item.proposedPayload === 'object' &&
    !Array.isArray(item.proposedPayload)
      ? (item.proposedPayload as Record<string, unknown>)
      : {};
  const normalized = normalizeCalendarProposalAliases(payload);
  if (!Object.hasOwn(normalized, 'title') && opts.fallbackTitle) normalized.title = item.title;
  if (
    opts.inferAllDayFromDateOnly === true &&
    !Object.hasOwn(normalized, 'allDay') &&
    typeof normalized.startDate === 'string' &&
    LOCAL_DATE_RE.test(normalized.startDate) &&
    !Object.hasOwn(normalized, 'startAt') &&
    !Object.hasOwn(normalized, 'endAt')
  ) {
    normalized.allDay = true;
  }
  if (
    normalized.allDay === true &&
    typeof normalized.startDate === 'string' &&
    LOCAL_DATE_RE.test(normalized.startDate) &&
    (typeof normalized.endDate !== 'string' || LOCAL_DATE_RE.test(normalized.endDate)) &&
    !Object.hasOwn(normalized, 'startAt') &&
    !Object.hasOwn(normalized, 'endAt')
  ) {
    const timezone =
      typeof normalized.timezone === 'string'
        ? normalized.timezone
        : (opts.defaultTimezone ?? 'UTC');
    const endDate =
      typeof normalized.endDate === 'string'
        ? normalized.endDate
        : oneDayAfter(normalized.startDate);
    const range = localDateSpanToUtcRange(normalized.startDate, endDate, timezone);
    if (!Object.hasOwn(normalized, 'startAt')) normalized.startAt = range.from.toISOString();
    if (!Object.hasOwn(normalized, 'endAt')) normalized.endAt = range.to.toISOString();
    if (opts.materializeDefaultTimezone === true && !Object.hasOwn(normalized, 'timezone')) {
      normalized.timezone = timezone;
    }
  }
  return normalized;
}

export function oneDayAfter(date: string): string {
  const d = new Date(`${date}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

export function normalizeAllDayRange(payload: {
  startAt: string;
  endAt: string;
  timezone: string;
  startDate?: string;
  endDate?: string;
}): {
  startAt: Date;
  endAt: Date;
} {
  const startDate = payload.startDate ?? localDateFromInstant(payload.startAt, payload.timezone);
  let endDate = payload.endDate ?? localDateFromInstant(payload.endAt, payload.timezone);
  if (endDate <= startDate) endDate = oneDayAfter(startDate);
  const range = localDateSpanToUtcRange(startDate, endDate, payload.timezone);
  return { startAt: range.from, endAt: range.to };
}

function calendarSubjectTokens(...values: (string | null | undefined)[]): Set<string> {
  return new Set(
    values
      .join(' ')
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^\p{Letter}\p{Number}\s]/gu, ' ')
      .split(/\s+/)
      .filter((token) => token.length >= 4 && !CALENDAR_SUBJECT_STOPWORDS.has(token)),
  );
}

function normalizeCalendarSubject(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{Letter}\p{Number}\s]/gu, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function sameInstant(left: Date, right: Date): boolean {
  return left.getTime() === right.getTime();
}

function sameNullableStringArray(
  left: string[] | null | undefined,
  right: string[] | null | undefined,
): boolean {
  const normalize = (value: string[] | null | undefined) => [...(value ?? [])].sort();
  return stableStringify(normalize(left)) === stableStringify(normalize(right));
}

function sameCalendarVisibilityAudience(
  candidate: CalendarEventWithRedaction,
  proposed: CreateCalendarEventInput,
): boolean {
  const proposedVisibility = proposed.visibility ?? 'team';
  if (candidate.visibility !== proposedVisibility) return false;
  if (proposedVisibility !== 'specific_users') return true;
  return sameNullableStringArray(candidate.visibilityUserIds, proposed.visibilityUserIds);
}

function calendarEventSummary(event: CalendarEventWithRedaction): CalendarResolutionEventSummary {
  return {
    id: event.id,
    title: event.title,
    description: event.redacted ? null : event.description,
    startAt: event.startAt,
    endAt: event.endAt,
    timezone: event.timezone,
    allDay: event.allDay,
    location: event.redacted ? null : event.location,
    showAs: event.showAs,
    visibility: event.visibility,
    rrule: event.rrule,
  };
}

function compareCalendarReuseCandidates(
  left: CalendarEventWithRedaction,
  right: CalendarEventWithRedaction,
): number {
  if (left.agentSuggested !== right.agentSuggested) return left.agentSuggested ? 1 : -1;
  if (left.source !== right.source) return left.source === 'internal' ? -1 : 1;
  const createdAtDelta = left.createdAt.getTime() - right.createdAt.getTime();
  if (createdAtDelta !== 0) return createdAtDelta;
  return left.id.localeCompare(right.id);
}

function calendarCreateResolutionDetails(
  proposed: CreateCalendarEventInput,
  candidates: CalendarEventWithRedaction[],
): CalendarResolutionHint {
  const proposedTokens = calendarSubjectTokens(proposed.title, proposed.description);
  const proposalMetadata = proposed.metadata ?? {};
  const isProposalSlot =
    proposed.showAs === 'tentative' ||
    typeof proposalMetadata.proposalGroupId === 'string' ||
    typeof proposalMetadata.proposalStatus === 'string' ||
    typeof proposalMetadata.proposalRole === 'string';
  const semanticMatches: CalendarEventWithRedaction[] = [];
  const exactMatches: CalendarEventWithRedaction[] = [];
  for (const candidate of candidates) {
    if (candidate.redacted || candidate.deletedAt) continue;
    if (!sameCalendarVisibilityAudience(candidate, proposed)) continue;
    const candidateTokens = calendarSubjectTokens(candidate.title, candidate.description);
    const sharedTokens = [...proposedTokens].filter((token) => candidateTokens.has(token));
    const sameNormalizedTitle =
      normalizeCalendarSubject(candidate.title) === normalizeCalendarSubject(proposed.title);
    if (
      !isProposalSlot &&
      sameNormalizedTitle &&
      sameInstant(candidate.startAt, proposed.startAt) &&
      sameInstant(candidate.endAt, proposed.endAt) &&
      candidate.allDay === (proposed.allDay ?? false) &&
      candidate.description === (proposed.description ?? null) &&
      candidate.timezone === (proposed.timezone ?? 'UTC') &&
      candidate.location === (proposed.location ?? null) &&
      candidate.showAs === (proposed.showAs ?? 'busy') &&
      candidate.rrule === (proposed.rrule ?? null) &&
      candidate.reminderMinutes === (proposed.reminderMinutes ?? null) &&
      (proposed.linkedEntityIds?.length ?? 0) === 0
    ) {
      exactMatches.push(candidate);
      continue;
    }
    if (sharedTokens.length === 0) continue;
    if (isProposalSlot) continue;
    semanticMatches.push(candidate);
  }
  const exactMatch = [...exactMatches].sort(compareCalendarReuseCandidates)[0];
  if (exactMatch) {
    return { kind: 'exact_duplicate_reuse', event: calendarEventSummary(exactMatch) };
  }
  const semanticMatch = semanticMatches[0];
  if (semanticMatches.length === 1 && semanticMatch) {
    return { kind: 'semantic_update_candidate', event: calendarEventSummary(semanticMatch) };
  }
  if (semanticMatches.length > 1) {
    return { kind: 'ambiguous_match', events: semanticMatches.map(calendarEventSummary) };
  }
  return { kind: 'new_event' };
}

export function calendarCreateResolution(
  proposed: CreateCalendarEventInput,
  candidates: CalendarEventWithRedaction[],
): { event: CalendarResolutionEventSummary; action: 'reuse' } | null {
  const details = calendarCreateResolutionDetails(proposed, candidates);
  if (details.kind === 'exact_duplicate_reuse') return { event: details.event, action: 'reuse' };
  return null;
}

export function normalizeCalendarCreateSuggestionItem(
  item: { proposedPayload: unknown; title: string; id: string },
  defaultTimezone: string,
): CreateCalendarEventInput {
  const normalizedCreatePayload = normalizeCalendarPayload(item, {
    fallbackTitle: true,
    defaultTimezone,
    inferAllDayFromDateOnly: true,
    materializeDefaultTimezone: true,
  });
  const parsed = calendarCreatePayload.parse(normalizedCreatePayload);
  const normalizedRange = parsed.allDay
    ? normalizeAllDayRange({
        startAt: parsed.startAt,
        endAt: parsed.endAt,
        timezone: parsed.timezone,
        ...(parsed.startDate ? { startDate: parsed.startDate } : {}),
        ...(parsed.endDate ? { endDate: parsed.endDate } : {}),
      })
    : { startAt: new Date(parsed.startAt), endAt: new Date(parsed.endAt) };
  const input: CreateCalendarEventInput = {
    title: parsed.title,
    description: parsed.description ?? null,
    startAt: normalizedRange.startAt,
    endAt: normalizedRange.endAt,
    timezone: parsed.timezone,
    allDay: parsed.allDay,
    location: parsed.location ?? null,
    showAs: parsed.showAs ?? 'busy',
    rrule: parsed.rrule ?? null,
    visibility: parsed.visibility,
    visibilityUserIds: parsed.visibilityUserIds ?? null,
    reminderMinutes: parsed.reminderMinutes ?? null,
    agentSuggested: false,
    metadata: {
      ...(parsed.metadata ?? {}),
      ...(parsed.proposalGroupId ? { proposalGroupId: parsed.proposalGroupId } : {}),
      ...(parsed.proposalStatus ? { proposalStatus: parsed.proposalStatus } : {}),
      ...(parsed.proposalRole ? { proposalRole: parsed.proposalRole } : {}),
      agent_suggestion_item_id: item.id,
    },
  };
  if (parsed.linkedEntityIds !== undefined) input.linkedEntityIds = parsed.linkedEntityIds;
  return input;
}

interface CalendarWindow {
  from: Date;
  to: Date;
}

function calendarMatchWindow(input: CreateCalendarEventInput): CalendarWindow {
  return {
    from: new Date(input.startAt.getTime() - CALENDAR_SEMANTIC_MATCH_WINDOW_MS),
    to: new Date(input.endAt.getTime() + CALENDAR_SEMANTIC_MATCH_WINDOW_MS),
  };
}

function mergeCalendarWindows(windows: CalendarWindow[]): CalendarWindow[] {
  const merged: CalendarWindow[] = [];
  for (const window of [...windows].sort((a, b) => a.from.getTime() - b.from.getTime())) {
    const last = merged.at(-1);
    if (!last || window.from > last.to) merged.push({ ...window });
    else if (window.to > last.to) last.to = window.to;
  }
  return merged;
}

async function listCalendarEventsInWindow(
  ctx: SuggestionContext,
  window: CalendarWindow,
): Promise<CalendarEventWithRedaction[]> {
  const events: CalendarEventWithRedaction[] = [];
  let offset = 0;
  let hasMore = true;
  while (hasMore) {
    const page = await ctx.calendar.listCalendarEventPage({
      ...window,
      limit: CALENDAR_MATCH_PAGE_SIZE,
      offset,
      order: 'asc',
    });
    events.push(...page.events);
    offset += page.events.length;
    hasMore = page.events.length === CALENDAR_MATCH_PAGE_SIZE && offset < page.total;
  }
  return events;
}

export async function listCalendarCreateResolutionCandidates(
  ctx: SuggestionContext,
  input: CreateCalendarEventInput,
): Promise<CalendarEventWithRedaction[]> {
  return listCalendarEventsInWindow(ctx, calendarMatchWindow(input));
}

async function createResolutionHints(
  ctx: SuggestionContext,
  items: SuggestionItem[],
): Promise<[string, CalendarResolutionHint][]> {
  if (items.length === 0) return [];
  const { defaultTimezone } = await ctx.calendar.getCalendarSettings();
  const proposals = items.flatMap((item) => {
    try {
      const input = normalizeCalendarCreateSuggestionItem(item, defaultTimezone);
      return [{ id: item.id, input, window: calendarMatchWindow(input) }];
    } catch {
      return [];
    }
  });
  // Proposals cluster in time, so overlapping windows share one read.
  const events = (
    await Promise.all(
      mergeCalendarWindows(proposals.map((proposal) => proposal.window)).map((window) =>
        listCalendarEventsInWindow(ctx, window),
      ),
    )
  ).flat();
  return proposals.map(({ id, input, window }) => [
    id,
    calendarCreateResolutionDetails(
      input,
      events.filter((event) => event.endAt >= window.from && event.startAt < window.to),
    ),
  ]);
}

async function targetResolutionHints(
  ctx: SuggestionContext,
  items: SuggestionItem[],
): Promise<[string, CalendarResolutionHint][]> {
  const ids = [...new Set(items.flatMap((item) => (item.targetId ? [item.targetId] : [])))];
  const events = ids.length
    ? await ctx.calendar.listCalendarEvents({ ids, limit: ids.length })
    : [];
  const byId = new Map(events.map((event) => [event.id, event]));
  return items.map((item) => {
    const event = item.targetId ? byId.get(item.targetId) : undefined;
    return [
      item.id,
      event
        ? { kind: 'target_event', event: calendarEventSummary(event) }
        : { kind: 'missing_target' },
    ];
  });
}

export async function withCalendarResolutionHints(
  ctx: SuggestionContext,
  bundles: SuggestionBundle[],
): Promise<SuggestionBundle[]> {
  const items = bundles
    .flatMap((bundle) => bundle.items)
    .filter((item) => item.targetKind === 'calendar_event');
  const hints = new Map(
    (
      await Promise.all([
        createResolutionHints(
          ctx,
          items.filter((item) => item.operation === 'create'),
        ),
        targetResolutionHints(
          ctx,
          items.filter((item) => item.operation !== 'create'),
        ),
      ])
    ).flat(),
  );
  return bundles.map((bundle) => ({
    ...bundle,
    items: bundle.items.map((item) => {
      const calendarResolutionHint = hints.get(item.id);
      return calendarResolutionHint ? { ...item, calendarResolutionHint } : item;
    }),
  }));
}
