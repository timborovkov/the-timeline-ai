import { objectSummaries } from '@timeline/db';
import { sql, type SQL } from 'drizzle-orm';

import { documentSummarySourcesAreCurrent } from '#src/documents/visibility.js';

/** Condition on the `raw_events AS source_event` alias: the whole team can see it. */
export function sourceEventIsVisible(teamId: string): SQL {
  return sql`source_event.team_id = ${teamId}
    AND source_event.visibility = 'team'
    AND COALESCE(source_event.source_metadata ->> 'deleted', 'false') <> 'true'`;
}

/** The stored summary cites a message, or a fact from one, that the team cannot see. */
export function summaryCitesHiddenSource(teamId: string): SQL<boolean> {
  const visible = sourceEventIsVisible(teamId);
  // Compared as uuid so each lookup uses the primary key, not a scan of every event.
  const refId = sql`CASE WHEN pg_input_is_valid(summary_ref ->> 'id', 'uuid')
    THEN (summary_ref ->> 'id')::uuid END`;
  return sql<boolean>`EXISTS (
    SELECT 1 FROM jsonb_array_elements(${objectSummaries.sourceRefs}) AS summary_ref
    WHERE (
      summary_ref ->> 'kind' = 'timeline_event'
      AND NOT EXISTS (
        SELECT 1 FROM raw_events AS source_event
        WHERE source_event.id = ${refId} AND ${visible}
      )
    ) OR (
      summary_ref ->> 'kind' = 'fact'
      AND NOT EXISTS (
        SELECT 1 FROM facts AS source_fact
        JOIN raw_events AS source_event ON source_event.id = source_fact.raw_event_id
        WHERE source_fact.id = ${refId} AND ${visible}
      )
    )
  )`;
}

/**
 * Required wherever stored summary text is read. Messages are hidden and removed
 * through many paths, and not all of them can clear the summary at once.
 */
export function summarySourcesAreCurrent(teamId: string): SQL {
  return sql`(${documentSummarySourcesAreCurrent(teamId, objectSummaries.sourceRefs)}
    AND NOT ${summaryCitesHiddenSource(teamId)})`;
}
