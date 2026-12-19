import { timelineMomentAssignment } from '#src/timeline-moments/assignment.js';
import type { TimelineMomentHeaderRow } from '#src/timeline-moments/header.js';
import type { TimelineMomentEvent } from '#src/timeline-moments/index.js';

/**
 * In-memory stand-in for `scope.timeline.listMomentsForEvents` in unit tests that mock the
 * team scope. Groups by the real assignment decision; chat sessions collapse per scope,
 * which is enough for callers that only consume membership and headers.
 */
export function fakeListMomentsForEvents(
  events: TimelineMomentEvent[],
  timezone = 'UTC',
): (eventIds: string[]) => Promise<{
  moments: TimelineMomentHeaderRow[];
  momentIdByEventId: Record<string, string>;
}> {
  return (eventIds) => {
    const wanted = new Set(eventIds);
    const moments = new Map<string, TimelineMomentHeaderRow>();
    const momentIdByEventId: Record<string, string> = {};
    for (const event of events) {
      if (!wanted.has(event.id)) continue;
      const assignment = timelineMomentAssignment(event, timezone);
      const key = assignment.strategy === 'keyed' ? assignment.key : assignment.groupScope;
      const id = `moment-${moments.size + 1}`;
      const occurredAt = new Date(event.occurredAt);
      const existing = [...moments.values()].find((row) => row.momentKey === key);
      const row: TimelineMomentHeaderRow = existing ?? {
        id,
        momentKey: key,
        kind: 'activity',
        eventClass: 'activity',
        visualWeight: 'standard',
        source: event.source,
        sourceLabel: event.source,
        actorLabel: '',
        contextLabel: '',
        deterministicTitle: key,
        deterministicSubtitle: null,
        deterministicPreview: null,
        aiTitle: null,
        aiSummary: null,
        startedAt: occurredAt,
        endedAt: occurredAt,
        eventCount: 0,
        metadata: { family: assignment.family },
      };
      row.eventCount += 1;
      if (occurredAt < row.startedAt) row.startedAt = occurredAt;
      if (occurredAt > row.endedAt) row.endedAt = occurredAt;
      moments.set(row.id, row);
      momentIdByEventId[event.id] = row.id;
    }
    return Promise.resolve({
      moments: [...moments.values()].sort((a, b) => b.endedAt.getTime() - a.endedAt.getTime()),
      momentIdByEventId,
    });
  };
}
