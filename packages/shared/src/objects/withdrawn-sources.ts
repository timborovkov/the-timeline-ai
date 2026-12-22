import type { Db } from '@timeline/db';

import { NIL_UUID } from '#src/identifiers.js';
import { childLogger } from '#src/logger.js';
import { invalidateObjectSummariesForRawEvent } from '#src/objects/summaries.js';
import { withTeam } from '#src/team-scope.js';

const log = childLogger('objects.withdrawn-sources');

/**
 * Clears and rebuilds summaries written from messages that were deleted or edited
 * at their source. Call it after that change commits. It never throws: reads
 * already hide such a summary, so a failure only delays the rebuild.
 */
export async function clearSummariesForWithdrawnEvents(
  db: Db,
  events: readonly { id: string; teamId: string }[],
  trigger: string,
): Promise<void> {
  for (const event of events) {
    try {
      const scope = withTeam(db, event.teamId, NIL_UUID, { skipMembershipCheck: true });
      await invalidateObjectSummariesForRawEvent(db, scope, event.id, { trigger });
    } catch (err) {
      log.warn({ err, rawEventId: event.id, trigger }, 'withdrawn source summary clear failed');
    }
  }
}
