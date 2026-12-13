import { calendarEvents, rawEvents } from '@timeline/db';
import { sql } from 'drizzle-orm';

/** Full details are required for mutations and pins; ordinary reads may return busy blocks. */
export function calendarEventDetailsVisibleToUser(userId: string) {
  return sql`(
    ${calendarEvents.visibility} = 'team'
    OR ${calendarEvents.createdByUserId} = ${userId}::uuid
    OR (${calendarEvents.visibility} = 'specific_users' AND ${userId}::uuid = ANY(${calendarEvents.visibilityUserIds}))
  )`;
}

/**
 * Raw-event access a calendar creator keeps for an event they shared only with
 * others: calendar visibility admits the creator, while the generated raw
 * events list just the recipients. Limited to calendar-generated rows so a
 * calendar link can never reopen a narrowed source message.
 */
export function calendarCreatorRawEventAccess(teamId: string, userId: string) {
  return sql`(${rawEvents.source} = 'calendar' AND EXISTS (
    SELECT 1 FROM ${calendarEvents}
    WHERE ${calendarEvents.teamId} = ${teamId}
      AND ${calendarEvents.deletedAt} IS NULL
      AND ${calendarEvents.createdByUserId} = ${userId}::uuid
      AND (${calendarEvents.startAtRawEventId} = ${rawEvents.id}
        OR ${calendarEvents.scheduledRawEventId} = ${rawEvents.id})
  ))`;
}
