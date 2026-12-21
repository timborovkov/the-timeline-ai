import { EVENT_VISIBILITIES } from '@timeline/db/contracts/workspace-access';
import { z } from 'zod';

import { fenceExternalContent } from '#src/agent/external-content.js';
import { proposalMetadata, defineAgentTool } from '#src/agent/tools/define.js';
import { CALENDAR_AVAILABILITIES, RECURRENCE_EDIT_SCOPES } from '#src/calendar/contract.js';
import { artifactRefCitation } from '#src/citation.js';
import { UUID_RE } from '#src/identifiers.js';
import { childLogger } from '#src/logger.js';
import { suggestionDedupeKey } from '#src/suggestions/index.js';
import { type TeamScope } from '#src/team-scope.js';
import {
  localDateFromInstant,
  localDateSpanToUtcRange,
  resolveTimePhrase,
  workspaceTimeContext,
} from '#src/time/index.js';

const log = childLogger('agent:tools');

const calendarVisibilitySchema = z.enum(EVENT_VISIBILITIES);
const calendarShowAsSchema = z.enum(CALENDAR_AVAILABILITIES);
const recurrenceEditModeSchema = z.enum(RECURRENCE_EDIT_SCOPES);

const executeCalendarCreateInput = z.object({
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).nullable().optional(),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  startDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  endDate: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  timezone: z.string().max(100).optional(),
  allDay: z.boolean().optional(),
  location: z.string().trim().max(500).nullable().optional(),
  showAs: calendarShowAsSchema.optional(),
  rrule: z.string().trim().max(2000).nullable().optional(),
  visibility: calendarVisibilitySchema.optional(),
  visibilityUserIds: z.array(z.string().regex(UUID_RE)).max(50).nullable().optional(),
  reminderMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  linkedEntityIds: z.array(z.string().regex(UUID_RE)).max(20).optional(),
  reason: z.string().trim().min(1).max(1000),
});

const calendarComparableValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string()),
]);

const executeCalendarUpdateInput = z.object({
  id: z.string().regex(UUID_RE),
  expectedCurrent: z.record(z.string(), calendarComparableValueSchema),
  patch: z.object({
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(2000).nullable().optional(),
    startAt: z.iso.datetime().optional(),
    endAt: z.iso.datetime().optional(),
    timezone: z.string().max(100).optional(),
    allDay: z.boolean().optional(),
    location: z.string().trim().max(500).nullable().optional(),
    showAs: calendarShowAsSchema.optional(),
    rrule: z.string().trim().max(2000).nullable().optional(),
    recurrenceEditMode: recurrenceEditModeSchema.optional(),
    visibility: calendarVisibilitySchema.optional(),
    visibilityUserIds: z.array(z.string().regex(UUID_RE)).max(50).nullable().optional(),
    reminderMinutes: z.number().int().min(0).max(1440).nullable().optional(),
  }),
  reason: z.string().trim().min(1).max(1000),
});

const executeCalendarCancelInput = z.object({
  id: z.string().regex(UUID_RE),
  expectedCurrent: z.object({
    title: z.string(),
    startAt: z.iso.datetime(),
    endAt: z.iso.datetime(),
  }),
  recurrenceEditMode: recurrenceEditModeSchema.optional(),
  reason: z.string().trim().min(1).max(1000),
});

function serializeCalendarEventRow(event: CalendarEventForComparison): Record<string, unknown> {
  return {
    id: event.id,
    citation: artifactRefCitation({ kind: 'calendar_event', id: event.id }),
    title: event.title,
    description: event.redacted ? null : event.description,
    start_at: event.startAt.toISOString(),
    end_at: event.endAt.toISOString(),
    timezone: event.timezone,
    all_day: event.allDay,
    location: event.redacted ? null : event.location,
    show_as: event.showAs,
    rrule: event.rrule,
    recurring_parent_id: event.recurringParentId,
    original_start_at: event.originalStartAt?.toISOString() ?? null,
    is_exception: event.isException,
    visibility: event.visibility,
    redacted: event.redacted,
  };
}

type CalendarEventForComparison = NonNullable<
  Awaited<ReturnType<TeamScope['calendar']['getCalendarEvent']>>
>;

function currentCalendarValue(event: CalendarEventForComparison, field: string): unknown {
  switch (field) {
    case 'title':
      return event.title;
    case 'description':
      return event.redacted ? null : event.description;
    case 'startAt':
      return event.startAt.toISOString();
    case 'endAt':
      return event.endAt.toISOString();
    case 'timezone':
      return event.timezone;
    case 'allDay':
      return event.allDay;
    case 'location':
      return event.redacted ? null : event.location;
    case 'showAs':
      return event.showAs;
    case 'rrule':
      return event.rrule;
    case 'visibility':
      return event.visibility;
    case 'visibilityUserIds':
      return event.visibilityUserIds ?? [];
    case 'reminderMinutes':
      return event.reminderMinutes;
    default:
      return undefined;
  }
}

function normalizeCalendarPatchValue(field: string, value: unknown): unknown {
  if (field === 'startAt' || field === 'endAt') {
    return typeof value === 'string' ? new Date(value).toISOString() : value;
  }
  if (field === 'visibilityUserIds') {
    return Array.isArray(value)
      ? value.filter((item): item is string => typeof item === 'string').sort()
      : [];
  }
  return value ?? null;
}

function calendarValuesMatch(left: unknown, right: unknown): boolean {
  return JSON.stringify(left ?? null) === JSON.stringify(right ?? null);
}

function buildCalendarPatch(
  patch: z.infer<typeof executeCalendarUpdateInput>['patch'],
): Parameters<TeamScope['calendar']['updateCalendarEvent']>[1] {
  const out: Parameters<TeamScope['calendar']['updateCalendarEvent']>[1] = {};
  if (patch.title !== undefined) out.title = patch.title;
  if (patch.description !== undefined) out.description = patch.description;
  if (patch.startAt !== undefined) out.startAt = new Date(patch.startAt);
  if (patch.endAt !== undefined) out.endAt = new Date(patch.endAt);
  if (patch.timezone !== undefined) out.timezone = patch.timezone;
  if (patch.allDay !== undefined) out.allDay = patch.allDay;
  if (patch.location !== undefined) out.location = patch.location;
  if (patch.showAs !== undefined) out.showAs = patch.showAs;
  if (patch.rrule !== undefined) out.rrule = patch.rrule;
  if (patch.recurrenceEditMode !== undefined) out.recurrenceEditMode = patch.recurrenceEditMode;
  if (patch.visibility !== undefined) out.visibility = patch.visibility;
  if (patch.visibilityUserIds !== undefined) out.visibilityUserIds = patch.visibilityUserIds;
  if (patch.reminderMinutes !== undefined) out.reminderMinutes = patch.reminderMinutes;
  return out;
}

async function normalizeCalendarCreateInput(
  scope: TeamScope,
  input: z.infer<typeof executeCalendarCreateInput>,
): Promise<Parameters<TeamScope['calendar']['createCalendarEvent']>[0]> {
  const settings = await scope.calendar.getCalendarSettings();
  const timezone = input.timezone ?? settings.defaultTimezone;
  const allDay = input.allDay ?? false;
  let startAt = input.startAt;
  let endAt = input.endAt;
  if (allDay) {
    const startDate = input.startDate ?? localDateFromInstant(input.startAt, timezone);
    let endDate = input.endDate ?? localDateFromInstant(input.endAt, timezone);
    if (endDate <= startDate) {
      const d = new Date(`${startDate}T00:00:00.000Z`);
      d.setUTCDate(d.getUTCDate() + 1);
      endDate = d.toISOString().slice(0, 10);
    }
    const range = localDateSpanToUtcRange(startDate, endDate, timezone);
    startAt = range.from.toISOString();
    endAt = range.to.toISOString();
  }
  const start = new Date(startAt);
  const end = new Date(endAt);
  if (end <= start) throw new Error('End time must be after start time');
  return {
    title: input.title,
    description: input.description ?? null,
    startAt: start,
    endAt: end,
    timezone,
    allDay,
    location: input.location ?? null,
    showAs: input.showAs ?? 'busy',
    rrule: input.rrule ?? null,
    visibility: input.visibility ?? 'team',
    visibilityUserIds: input.visibilityUserIds ?? null,
    reminderMinutes: input.reminderMinutes ?? null,
    ...(input.linkedEntityIds !== undefined ? { linkedEntityIds: input.linkedEntityIds } : {}),
  };
}

export const calendarTools = [
  defineAgentTool({
    name: 'list_calendar_events',
    capability: 'read',
    description:
      "List calendar events for this team within a date range. Returns id, title, start_at, end_at, timezone, location, visibility, recurrence, and tentative/proposal metadata. Use for 'what's on my calendar', 'what's scheduled this week', or 'any meetings Thursday'. Note: recurring events are materialized up to 3 months ahead; results may be incomplete for dates beyond that window.",
    inputSchema: z.object({
      from: z.iso.datetime().optional(),
      to: z.iso.datetime().optional(),
      limit: z.number().int().min(1).max(50).optional(),
    }),
    groups: ['calendar'],
    run: async ({ scope, currentDate }, input) => {
      const opts: Parameters<typeof scope.calendar.listCalendarEvents>[0] = {};
      if (input.from) opts.from = new Date(input.from);
      if (input.to) opts.to = new Date(input.to);
      if (!input.from && !input.to) opts.from = currentDate;
      if (input.limit) opts.limit = input.limit;
      const events = await scope.calendar.listCalendarEvents(opts);
      return {
        count: events.length,
        events: events.map((e) => ({
          id: e.id,
          ...(e.redacted
            ? {}
            : {
                pin_target: {
                  kind: 'calendar_event' as const,
                  key: e.recurringParentId ?? e.id,
                },
              }),
          citation: artifactRefCitation({ kind: 'calendar_event', id: e.id }),
          title: e.title,
          start_at: e.startAt.toISOString(),
          end_at: e.endAt.toISOString(),
          timezone: e.timezone,
          all_day: e.allDay,
          location: e.location,
          show_as: e.showAs,
          rrule: e.rrule,
          recurring_parent_id: e.recurringParentId,
          original_start_at: e.originalStartAt?.toISOString() ?? null,
          is_exception: e.isException,
          visibility: e.visibility,
          metadata: e.redacted ? {} : e.metadata,
          redacted: e.redacted,
          agent_suggested: e.agentSuggested,
        })),
      };
    },
  }),
  defineAgentTool({
    name: 'resolve_time_context',
    capability: 'read',
    description:
      'Resolve workspace-relative time phrases into exact local date spans and UTC query ranges. Use for relative dates like today, yesterday, last week, week 24, or next Tuesday before querying timeline/calendar tools.',
    inputSchema: z.object({
      phrase: z.string().trim().min(1).max(100).optional(),
      referenceDate: z.iso.datetime().optional(),
    }),
    groups: ['core'],
    run: async ({ scope, currentDate }, input) => {
      const settings = await scope.calendar.getCalendarSettings();
      const referenceDate = input.referenceDate ? new Date(input.referenceDate) : currentDate;
      const context = workspaceTimeContext(settings.defaultTimezone, referenceDate);
      const resolved = input.phrase
        ? resolveTimePhrase(input.phrase, {
            timezone: settings.defaultTimezone,
            referenceDate,
          })
        : null;
      return {
        context,
        resolved: resolved
          ? {
              phrase: resolved.phrase,
              timezone: resolved.timezone,
              local_start_date: resolved.localStartDate,
              local_end_date: resolved.localEndDate,
              from: resolved.from.toISOString(),
              to: resolved.to.toISOString(),
              explanation: resolved.explanation,
            }
          : null,
      };
    },
  }),
  defineAgentTool({
    name: 'get_calendar_event',
    capability: 'read',
    description:
      'Fetch one calendar event by UUID. Returns full details including description, timezone, location, and visibility. Use this to drill into a specific event after listing.',
    inputSchema: z.object({ id: z.string().regex(UUID_RE) }),
    groups: ['calendar'],
    run: async ({ scope }, { id }) => {
      const event = await scope.calendar.getCalendarEvent(id);
      if (!event) return { found: false };
      return {
        found: true,
        id: event.id,
        citation: artifactRefCitation({ kind: 'calendar_event', id: event.id }),
        title: event.title,
        description: event.redacted
          ? null
          : fenceExternalContent(event.description, {
              source: 'calendar',
              eventId: event.scheduledRawEventId ?? event.id,
            }),
        start_at: event.startAt.toISOString(),
        end_at: event.endAt.toISOString(),
        timezone: event.timezone,
        all_day: event.allDay,
        location: event.redacted ? null : event.location,
        show_as: event.showAs,
        rrule: event.rrule,
        recurring_parent_id: event.recurringParentId,
        original_start_at: event.originalStartAt?.toISOString() ?? null,
        is_exception: event.isException,
        visibility: event.visibility,
        metadata: event.redacted ? {} : event.metadata,
        redacted: event.redacted,
        agent_suggested: event.agentSuggested,
        created_by_user_id: event.createdByUserId,
      };
    },
  }),
  defineAgentTool({
    name: 'execute_calendar_create',
    capability: 'mutation',
    userApproval: 'required',
    description:
      'Approval-required dashboard action. Directly create a canonical calendar event after the user approves in chat. Use only for explicit scheduling commands. Resolves all-day local dates with the workspace timezone and does NOT create a background approval queue item.',
    inputSchema: executeCalendarCreateInput,
    groups: ['actions'],
    run: async ({ scope }, input) => {
      const event = await scope.calendar.createCalendarEvent(
        await normalizeCalendarCreateInput(scope, input),
      );
      return {
        ok: true,
        calendar_event_id: event.id,
        calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: event.id }),
        event: serializeCalendarEventRow(event),
        message: `Created calendar event: ${event.title}.`,
      };
    },
  }),
  defineAgentTool({
    name: 'execute_calendar_update',
    capability: 'mutation',
    userApproval: 'required',
    description:
      'Approval-required dashboard action. Directly update an existing calendar event after the user approves in chat. Use only for explicit update/move/reschedule commands. First call get_calendar_event, then pass expectedCurrent values for every field in patch so stale state is rejected. This does NOT create a background approval queue item.',
    inputSchema: executeCalendarUpdateInput,
    groups: ['actions'],
    run: async ({ scope, options }, input) => {
      const event = await scope.calendar.getCalendarEvent(input.id);
      if (!event) return { ok: false, error: 'not_found' };
      if (event.source !== 'internal') {
        return {
          ok: false,
          error: 'read_only_imported',
          message:
            'Imported calendar events are read-only. Change them in the source calendar instead.',
          calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: input.id }),
        };
      }
      const staleFields: Record<string, { expected: unknown; current: unknown }> = {};
      for (const field of Object.keys(input.patch)) {
        if (field === 'recurrenceEditMode') continue;
        if (!(field in input.expectedCurrent)) {
          staleFields[field] = {
            expected: 'missing_expected_current',
            current: currentCalendarValue(event, field),
          };
          continue;
        }
        const expected = normalizeCalendarPatchValue(field, input.expectedCurrent[field]);
        const current = normalizeCalendarPatchValue(field, currentCalendarValue(event, field));
        if (!calendarValuesMatch(current, expected)) {
          staleFields[field] = { expected, current };
        }
      }
      if (Object.keys(staleFields).length > 0) {
        return {
          ok: false,
          error: 'stale_state',
          message:
            'The calendar event changed since this action was prepared. Re-read the event before retrying.',
          calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: input.id }),
          stale_fields: staleFields,
        };
      }
      const updated = await scope.calendar.updateCalendarEvent(
        input.id,
        buildCalendarPatch(input.patch),
      );
      if (!updated) return { ok: false, error: 'not_found' };
      const reconciledApprovals =
        updated.changedFields.length > 0
          ? await scope.suggestions
              .reconcileCanonicalChange({
                targetKind: 'calendar_event',
                targetId: input.id,
                operation: 'update',
                patch: Object.fromEntries(updated.changedFields.map((field) => [field, true])),
                reason:
                  'The chat agent updated this calendar event after explicit in-chat approval.',
              })
              .catch((err: unknown) => {
                const safeError = options.sanitizeError?.(err) ?? err;
                log.warn(
                  { err: safeError, calendarEventId: input.id },
                  'calendar update reconcile failed',
                );
                options.onToolError?.(safeError, {
                  tool: 'execute_calendar_update:reconcile',
                });
                return 0;
              })
          : 0;
      return {
        ok: true,
        calendar_event_id: updated.id,
        calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: updated.id }),
        event: serializeCalendarEventRow(updated),
        changed_fields: updated.changedFields,
        reconciled_approvals: reconciledApprovals,
        message:
          updated.changedFields.length === 0
            ? `No change needed for calendar event: ${event.title}.`
            : `Updated calendar event: ${updated.title}.`,
      };
    },
  }),
  defineAgentTool({
    name: 'execute_calendar_cancel',
    capability: 'mutation',
    userApproval: 'required',
    description:
      'Approval-required dashboard action. Directly cancel/delete an existing calendar event after the user approves in chat. Use only for explicit cancellation commands. First call get_calendar_event, then pass expected title/start/end so stale state is rejected. This does NOT create a background approval queue item.',
    inputSchema: executeCalendarCancelInput,
    groups: ['actions'],
    run: async ({ scope, options }, input) => {
      const event = await scope.calendar.getCalendarEvent(input.id);
      if (!event) return { ok: false, error: 'not_found' };
      if (event.source !== 'internal') {
        return {
          ok: false,
          error: 'read_only_imported',
          message:
            'Imported calendar events are read-only. Change them in the source calendar instead.',
          calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: input.id }),
        };
      }
      const staleFields: Record<string, { expected: unknown; current: unknown }> = {};
      for (const [field, expectedRaw] of Object.entries(input.expectedCurrent)) {
        const expected = normalizeCalendarPatchValue(field, expectedRaw);
        const current = normalizeCalendarPatchValue(field, currentCalendarValue(event, field));
        if (!calendarValuesMatch(current, expected)) {
          staleFields[field] = { expected, current };
        }
      }
      if (Object.keys(staleFields).length > 0) {
        return {
          ok: false,
          error: 'stale_state',
          message:
            'The calendar event changed since this cancellation was prepared. Re-read the event before retrying.',
          calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: input.id }),
          stale_fields: staleFields,
        };
      }
      const deleted = await scope.calendar.deleteCalendarEvent(input.id, {
        ...(input.recurrenceEditMode ? { recurrenceEditMode: input.recurrenceEditMode } : {}),
      });
      if (!deleted) return { ok: false, error: 'not_found' };
      const reconciledApprovals = await scope.suggestions
        .reconcileCanonicalChange({
          targetKind: 'calendar_event',
          targetId: input.id,
          operation: 'archive_or_cancel',
          reason: 'The chat agent cancelled this calendar event after explicit in-chat approval.',
        })
        .catch((err: unknown) => {
          const safeError = options.sanitizeError?.(err) ?? err;
          log.warn(
            { err: safeError, calendarEventId: input.id },
            'calendar cancel reconcile failed',
          );
          options.onToolError?.(safeError, { tool: 'execute_calendar_cancel:reconcile' });
          return 0;
        });
      return {
        ok: true,
        calendar_event_id: input.id,
        calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: input.id }),
        cancelled: true,
        reconciled_approvals: reconciledApprovals,
        message: `Cancelled calendar event: ${event.title}.`,
      };
    },
  }),
  defineAgentTool({
    name: 'suggest_calendar_event',
    capability: 'proposal',
    description:
      "Propose a new calendar event. Records an approval-queue suggestion only; it does not create the canonical event until a human accepts it. Date-only scheduling should be represented as an all-day event with startDate and exclusive endDate. Use rrule for recurring schedules. Use showAs='tentative' and a shared proposalGroupId for proposed alternative slots.",
    inputSchema: z.object({
      title: z.string().trim().min(1).max(200),
      startAt: z.iso.datetime(),
      endAt: z.iso.datetime(),
      startDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      endDate: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional(),
      timezone: z.string().max(100).optional(),
      allDay: z.boolean().optional(),
      description: z.string().trim().max(1000).optional(),
      location: z.string().trim().max(500).optional(),
      showAs: z.enum(CALENDAR_AVAILABILITIES).optional(),
      rrule: z.string().trim().max(2000).optional(),
      visibility: z.enum(['team', 'private']).optional(),
      reminderMinutes: z.number().int().min(0).max(1440).optional(),
      proposalGroupId: z.string().trim().max(120).optional(),
      proposalStatus: z.enum(['tentative', 'confirmed']).optional(),
      proposalRole: z.enum(['slot', 'selected_slot']).optional(),
    }),
    groups: ['suggestions', 'actions'],
    run: async ({ scope, options }, input) => {
      const settings = await scope.calendar.getCalendarSettings();
      const timezone = input.timezone ?? settings.defaultTimezone;
      const allDay = input.allDay ?? false;
      let startAt = input.startAt;
      let endAt = input.endAt;
      let startDate = input.startDate;
      let endDate = input.endDate;
      if (allDay) {
        startDate = input.startDate ?? localDateFromInstant(input.startAt, timezone);
        endDate = input.endDate ?? localDateFromInstant(input.endAt, timezone);
        if (endDate <= startDate) {
          const d = new Date(`${startDate}T00:00:00.000Z`);
          d.setUTCDate(d.getUTCDate() + 1);
          endDate = d.toISOString().slice(0, 10);
        }
        const range = localDateSpanToUtcRange(startDate, endDate, timezone);
        startAt = range.from.toISOString();
        endAt = range.to.toISOString();
      }
      const visibility =
        options.toolMode === 'proposal_only' ? 'team' : (input.visibility ?? 'team');
      const dedupeKey = suggestionDedupeKey({
        tool: 'suggest_calendar_event',
        title: input.title,
        startAt,
        endAt,
        timezone,
        allDay,
        visibility,
        reminderMinutes: input.reminderMinutes ?? null,
        location: input.location ?? null,
        description: input.description ?? null,
        showAs: input.showAs ?? 'busy',
        rrule: input.rrule ?? null,
        proposalGroupId: input.proposalGroupId ?? null,
      });
      const suggestion = await scope.suggestions.createOrMergeSuggestionBundle({
        source: 'chat',
        title: `Create calendar event: ${input.title}`,
        summary: input.description ?? null,
        reason: 'The chat conversation implies a scheduled commitment.',
        confidence: 'medium',
        dedupeKey,
        visibility,
        ...(options.toolMode === 'proposal_only'
          ? { visibilityOwnerUserId: null, visibilityUserIds: null }
          : {}),
        metadata: proposalMetadata(options, { tool: 'suggest_calendar_event' }),
        items: [
          {
            operation: 'create',
            targetKind: 'calendar_event',
            title: input.title,
            dedupeKey,
            proposedPayload: {
              title: input.title,
              startAt,
              endAt,
              ...(startDate ? { startDate } : {}),
              ...(endDate ? { endDate } : {}),
              timezone,
              allDay,
              description: input.description ?? null,
              location: input.location ?? null,
              showAs: input.showAs ?? 'busy',
              rrule: input.rrule ?? null,
              visibility,
              reminderMinutes: input.reminderMinutes ?? null,
              ...(input.proposalGroupId ? { proposalGroupId: input.proposalGroupId } : {}),
              ...(input.proposalStatus ? { proposalStatus: input.proposalStatus } : {}),
              ...(input.proposalRole ? { proposalRole: input.proposalRole } : {}),
            },
          },
        ],
      });
      return {
        ok: true,
        id: suggestion.id,
        message: `Calendar suggestion recorded. A teammate can review at /app/approvals.`,
      };
    },
  }),
  defineAgentTool({
    name: 'propose_calendar_update',
    capability: 'proposal',
    description:
      'Propose a refinement or cancellation for an existing calendar event. Records an approval-queue suggestion only. Use after get_calendar_event verifies the current value.',
    inputSchema: z.object({
      id: z.string().regex(UUID_RE),
      patch: z
        .object({
          title: z.string().trim().min(1).max(200).optional(),
          description: z.string().trim().max(1000).nullable().optional(),
          startAt: z.iso.datetime().optional(),
          endAt: z.iso.datetime().optional(),
          timezone: z.string().max(100).optional(),
          allDay: z.boolean().optional(),
          location: z.string().trim().max(500).nullable().optional(),
          showAs: z.enum(CALENDAR_AVAILABILITIES).optional(),
          rrule: z.string().trim().max(2000).nullable().optional(),
          recurrenceEditMode: z.enum(RECURRENCE_EDIT_SCOPES).optional(),
          visibility: z.enum(['team', 'private']).optional(),
          reminderMinutes: z.number().int().min(0).max(1440).nullable().optional(),
          proposalGroupId: z.string().trim().max(120).optional(),
          proposalStatus: z.enum(['tentative', 'confirmed']).optional(),
          proposalRole: z.enum(['slot', 'selected_slot']).optional(),
        })
        .optional(),
      cancel: z.boolean().optional(),
      reason: z.string().trim().max(500).optional(),
    }),
    groups: ['suggestions', 'actions'],
    run: async ({ scope, options }, input) => {
      const event = await scope.calendar.getCalendarEvent(input.id);
      if (!event) return { ok: false, message: 'Calendar event not found' };
      if (event.source !== 'internal') {
        return {
          ok: false,
          error: 'read_only_imported',
          message:
            'Imported calendar events are read-only. Change them in the source calendar instead.',
          calendar_citation: artifactRefCitation({ kind: 'calendar_event', id: input.id }),
        };
      }
      if (options.toolMode === 'proposal_only' && input.patch?.visibility === 'private') {
        return { ok: false, error: 'team_visibility_required' };
      }
      const operation = input.cancel ? 'archive_or_cancel' : 'update';
      const payload = input.cancel ? {} : (input.patch ?? {});
      const dedupeKey = suggestionDedupeKey({
        tool: 'propose_calendar_update',
        id: input.id,
        operation,
        payload,
      });
      const suggestion = await scope.suggestions.createOrMergeSuggestionBundle({
        source: 'chat',
        title: `${input.cancel ? 'Cancel' : 'Update'} calendar event: ${event.title}`,
        summary: input.reason ?? null,
        reason: input.reason ?? 'The chat conversation implies a calendar refinement.',
        confidence: 'medium',
        dedupeKey,
        visibility: options.toolMode === 'proposal_only' ? 'team' : event.visibility,
        visibilityOwnerUserId: options.toolMode === 'proposal_only' ? null : event.createdByUserId,
        visibilityUserIds: options.toolMode === 'proposal_only' ? null : event.visibilityUserIds,
        metadata: proposalMetadata(options, { tool: 'propose_calendar_update' }),
        items: [
          {
            operation,
            targetKind: 'calendar_event',
            targetId: input.id,
            title: `${input.cancel ? 'Cancel' : 'Update'} ${event.title}`,
            dedupeKey,
            proposedPayload: payload,
          },
        ],
      });
      return {
        ok: true,
        id: suggestion.id,
        message: 'Calendar update suggestion recorded. A teammate can review at /app/approvals.',
      };
    },
  }),
];
