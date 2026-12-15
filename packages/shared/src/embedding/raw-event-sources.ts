import { rawEvents } from '@timeline/db';
import { notInArray, type SQL } from 'drizzle-orm';

/**
 * Raw-event sources whose writers never queue an event-scope embed. Calendar
 * raw events are found through their `calendar_event` points, and system
 * events record workspace writes that are indexed as object, change and
 * entity points. Coverage, re-embed and stuck-job recovery skip them so they
 * do not report drift or queue points the live writers never create.
 */
export const RAW_EVENT_SOURCES_WITHOUT_EVENT_EMBED = ['calendar', 'system'] as const;

/** SQL filter for raw events the live writers embed at event scope. */
export function rawEventSourceEmbedded(): SQL {
  return notInArray(rawEvents.source, [...RAW_EVENT_SOURCES_WITHOUT_EVENT_EMBED]);
}

export function rawEventSourceHasEventEmbed(source: string): boolean {
  return !(RAW_EVENT_SOURCES_WITHOUT_EVENT_EMBED as readonly string[]).includes(source);
}
