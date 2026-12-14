import { NIL_UUID } from '#src/identifiers.js';

/**
 * Qdrant payload filter matching `rawEventVisibleToUser` in visibility.ts: the team must
 * match, then at least one `should` branch (Qdrant requires one when `must` is present).
 * Owner/admin roles get no bypass here either. Do not add `min_should: 1`: Qdrant expects
 * `{ conditions, min_count }` there and would ignore or reject a bare integer.
 */
export function teamVisibilityFilter(teamId: string, userId: string): Record<string, unknown> {
  // A pseudo/system actor (nil UUID) is never the author, owner or recipient of
  // viewer-scoped vectors; give it the team-only audience explicitly.
  if (userId === NIL_UUID) return teamOnlyVisibilityFilter(teamId);
  return {
    must: [{ key: 'team_id', match: { value: teamId } }],
    should: [
      { key: 'visibility', match: { value: 'team' } },
      {
        must: [
          { key: 'visibility', match: { value: 'private' } },
          { key: 'author_user_id', match: { value: userId } },
        ],
      },
      {
        must: [
          { key: 'visibility', match: { value: 'private' } },
          { key: 'visibility_owner_user_id', match: { value: userId } },
        ],
      },
      {
        must: [
          { key: 'visibility', match: { value: 'specific_users' } },
          { key: 'visibility_user_ids', match: { any: [userId] } },
        ],
      },
      // Calendar visibility also admits the event's creator, who may not be
      // in its recipient list (`calendarEventDetailsVisibleToUser`). Calendar
      // points carry the creator as visibility owner; other sources do not
      // get this branch.
      {
        must: [
          { key: 'visibility', match: { value: 'specific_users' } },
          { key: 'source_kind', match: { value: 'calendar_event' } },
          { key: 'visibility_owner_user_id', match: { value: userId } },
        ],
      },
    ],
  };
}

/**
 * Team-audience vectors only. Background work (proposals, merges, summaries,
 * maintenance) must use this: private and specific_users vectors exist for
 * the viewer's own Ask/Search and never feed team-wide output.
 */
export function teamOnlyVisibilityFilter(teamId: string): Record<string, unknown> {
  return {
    must: [
      { key: 'team_id', match: { value: teamId } },
      { key: 'visibility', match: { value: 'team' } },
    ],
  };
}
