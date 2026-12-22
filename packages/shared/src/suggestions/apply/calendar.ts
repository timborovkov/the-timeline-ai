import type { agentSuggestionItems } from '@timeline/db';

import type { UpdateCalendarEventInput } from '#src/calendar/index.js';
import {
  calendarCreateResolution,
  listCalendarCreateResolutionCandidates,
  normalizeAllDayRange,
  normalizeCalendarCreateSuggestionItem,
  normalizeCalendarPayload,
} from '#src/suggestions/calendar-resolution.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { calendarUpdatePayload } from '#src/suggestions/kinds/calendar.js';

export async function applyCalendarEventItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  const targetId = item.targetId;
  if (item.operation === 'create') {
    const settings = await ctx.calendar.getCalendarSettings();
    const input = normalizeCalendarCreateSuggestionItem(item, settings.defaultTimezone);
    const resolution = calendarCreateResolution(
      input,
      await listCalendarCreateResolutionCandidates(ctx, input),
    );
    if (resolution) {
      return resolution.event.id;
    }
    const created = await ctx.calendar.createCalendarEvent(input);
    return created.id;
  }
  if (!targetId) throw new Error('Target id is required');
  if (item.operation === 'update') {
    const event = await ctx.calendar.getCalendarEvent(targetId);
    const defaultTimezone =
      event?.timezone ?? (await ctx.calendar.getCalendarSettings()).defaultTimezone;
    const parsed = calendarUpdatePayload.parse(
      normalizeCalendarPayload(item, {
        fallbackTitle: false,
        defaultTimezone,
        inferAllDayFromDateOnly: event?.allDay ?? false,
        materializeDefaultTimezone: false,
      }),
    );
    const patch: UpdateCalendarEventInput = {};
    if (parsed.title !== undefined) patch.title = parsed.title;
    if (parsed.description !== undefined) patch.description = parsed.description;
    const effectiveAllDay = parsed.allDay ?? event?.allDay ?? false;
    if (effectiveAllDay && parsed.startAt !== undefined && parsed.endAt !== undefined) {
      const normalizedRange = normalizeAllDayRange({
        startAt: parsed.startAt,
        endAt: parsed.endAt,
        timezone: parsed.timezone ?? event?.timezone ?? 'UTC',
        ...(parsed.startDate ? { startDate: parsed.startDate } : {}),
        ...(parsed.endDate ? { endDate: parsed.endDate } : {}),
      });
      patch.startAt = normalizedRange.startAt;
      patch.endAt = normalizedRange.endAt;
    } else {
      if (parsed.startAt !== undefined) patch.startAt = new Date(parsed.startAt);
      if (parsed.endAt !== undefined) patch.endAt = new Date(parsed.endAt);
    }
    if (parsed.timezone !== undefined) patch.timezone = parsed.timezone;
    if (parsed.allDay !== undefined) patch.allDay = parsed.allDay;
    if (parsed.location !== undefined) patch.location = parsed.location;
    if (parsed.showAs !== undefined) patch.showAs = parsed.showAs;
    if (parsed.rrule !== undefined) patch.rrule = parsed.rrule;
    if (parsed.recurrenceEditMode !== undefined)
      patch.recurrenceEditMode = parsed.recurrenceEditMode;
    if (parsed.visibility !== undefined) patch.visibility = parsed.visibility;
    if (parsed.visibilityUserIds !== undefined) patch.visibilityUserIds = parsed.visibilityUserIds;
    if (parsed.reminderMinutes !== undefined) patch.reminderMinutes = parsed.reminderMinutes;
    if (
      parsed.metadata !== undefined ||
      parsed.proposalGroupId !== undefined ||
      parsed.proposalStatus !== undefined ||
      parsed.proposalRole !== undefined
    ) {
      patch.metadata = {
        ...(parsed.metadata ?? {}),
        ...(parsed.proposalGroupId ? { proposalGroupId: parsed.proposalGroupId } : {}),
        ...(parsed.proposalStatus ? { proposalStatus: parsed.proposalStatus } : {}),
        ...(parsed.proposalRole ? { proposalRole: parsed.proposalRole } : {}),
      };
    }
    const updated = await ctx.calendar.updateCalendarEvent(targetId, patch);
    if (!updated) {
      throw new Error(
        'Imported calendar events are read-only. Change them in the source calendar instead.',
      );
    }
    return updated.id;
  }
  const parsed = calendarUpdatePayload.parse(
    normalizeCalendarPayload(item, { fallbackTitle: false }),
  );
  const deleted = await ctx.calendar.deleteCalendarEvent(
    targetId,
    parsed.recurrenceEditMode ? { recurrenceEditMode: parsed.recurrenceEditMode } : {},
  );
  if (!deleted) {
    throw new Error(
      'Imported calendar events are read-only. Change them in the source calendar instead.',
    );
  }
  return targetId;
}
