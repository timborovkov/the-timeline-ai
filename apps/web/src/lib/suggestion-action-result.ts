import type { ActionState } from '@/lib/action-result';

export interface SuggestionActionState extends ActionState {
  failedItemIds?: string[];
  accepted?: number;
  /** Accepted proposals that another version or an existing record already covered. */
  merged?: number;
  revisedItem?: {
    id: string;
    status: string;
    title: string;
    description: string | null;
    proposedPayload: Record<string, unknown>;
  };
}
