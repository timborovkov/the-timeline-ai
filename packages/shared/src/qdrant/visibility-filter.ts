/**
 * Qdrant payload filter matching `rawEventVisibleToUser` in visibility.ts: the team must
 * match, then at least one `should` branch (Qdrant requires one when `must` is present).
 * Owner/admin roles get no bypass here either.
 */
export function teamVisibilityFilter(teamId: string, userId: string): Record<string, unknown> {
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
    ],
  };
}
