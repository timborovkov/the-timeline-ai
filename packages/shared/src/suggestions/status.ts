export type SuggestionItemStatus = 'pending' | 'accepted' | 'rejected' | 'failed' | 'superseded';

/** Proposal item states a reviewer can still accept or reject. Client-safe: no database imports. */
export const ACTIONABLE_ITEM_STATUSES: SuggestionItemStatus[] = ['pending', 'failed'];
