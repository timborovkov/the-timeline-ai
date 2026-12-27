import { rawEvents } from '@timeline/db';
import { type SQL, sql } from 'drizzle-orm';

import { AGENT_MEMORY_WEBHOOK_NAME, MCP_REMEMBER_ORIGIN } from '#src/timeline/agent-capture.js';

/** SQL twin of `agentSurfaceLabel` for reads that do not load metadata; null when no agent sent the event. */
export function agentSurfaceLabelSql(): SQL<string | null> {
  return sql<string | null>`CASE
    WHEN ${rawEvents.source} = 'ingest_webhook' AND ${rawEvents.sourceMetadata} ->> 'ingest_origin' = ${MCP_REMEMBER_ORIGIN}
      THEN COALESCE(${rawEvents.sourceMetadata} #>> '{agent,harness}', ${rawEvents.sourceMetadata} #>> '{agent,connection}', 'Agent')
    WHEN ${rawEvents.source} = 'ingest_webhook' AND ${rawEvents.sourceMetadata} ->> 'ingest_webhook_name' = ${AGENT_MEMORY_WEBHOOK_NAME}
      THEN COALESCE(${rawEvents.sourceMetadata} #>> '{agent,harness}', ${AGENT_MEMORY_WEBHOOK_NAME}::text)
  END`;
}

/** The event's source for display: the agent's product for agent notes, the raw source otherwise. */
export function displaySourceSql(): SQL<string> {
  return sql<string>`COALESCE(${agentSurfaceLabelSql()}, ${rawEvents.source}::text)`;
}
