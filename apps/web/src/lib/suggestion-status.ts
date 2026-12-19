import { ACTIONABLE_ITEM_STATUSES } from '@timeline/shared/suggestions/status';

const ACTIONABLE_SUGGESTION_STATUSES = new Set<string>(ACTIONABLE_ITEM_STATUSES);

export function isActionableSuggestionStatus(status: string): boolean {
  return ACTIONABLE_SUGGESTION_STATUSES.has(status);
}
