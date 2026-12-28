import { isActionableSuggestionStatus } from '@/lib/suggestion-status';

export interface AttentionItem {
  status: string;
  operation: string;
  targetKind: string;
  proposedPayload: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  failureReason?: string | null;
}

export type ProposalPersonField = 'assignee' | 'owner';

export interface ApprovalAttention {
  text: string;
  /** Only a fault on our side is an error. Everything else is a decision for the reviewer. */
  system: boolean;
}

const SYSTEM_TEXT = 'Something went wrong while applying this change. Try accepting it again.';
// Proposals that failed before failures carried a kind only have their old message.
const OLD_PERSON_REASON = /^(?:assignee|owner)Name was not uniquely matched/;
const OLD_SYSTEM_REASON =
  /^failed query|violates .*constraint|connection terminated|ECONN|is not a function/i;

function failure(item: AttentionItem): Record<string, unknown> {
  const value = item.metadata?.apply_failure;
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

/** A name the proposal carries that does not belong to exactly one member. */
export function unmatchedPerson(
  item: AttentionItem,
): { field: ProposalPersonField; name: string } | null {
  if (!isActionableSuggestionStatus(item.status)) return null;
  if (item.targetKind !== 'task' && item.targetKind !== 'object') return null;
  if (item.operation !== 'create' && item.operation !== 'update') return null;
  for (const field of ['assignee', 'owner'] as const) {
    const name = item.proposedPayload[`${field}Name`];
    if (typeof name === 'string' && name.trim() && !item.proposedPayload[`${field}UserId`])
      return { field, name: name.trim() };
  }
  return null;
}

export function existingRecordId(item: AttentionItem): string | null {
  const { kind, recordId } = failure(item);
  return item.status === 'failed' && kind === 'existing_record' && typeof recordId === 'string'
    ? recordId
    : null;
}

export function approvalAttention(item: AttentionItem): ApprovalAttention | null {
  const reason = item.status === 'failed' ? (item.failureReason?.trim() ?? '') : '';
  const kind = failure(item).kind;
  const person = unmatchedPerson(item);
  const aboutPerson =
    !reason || kind === 'assignee' || kind === 'owner' || OLD_PERSON_REASON.test(reason);
  if (person && aboutPerson) {
    const unmatched = `Couldn’t match “${person.name}” to one person on the team.`;
    if (item.operation === 'update')
      return { text: `${unmatched} Choose the ${person.field}.`, system: false };
    return {
      text: `${unmatched} Accept to create it ${person.field === 'owner' ? 'without an owner' : 'unassigned'}, or choose someone.`,
      system: false,
    };
  }
  if (item.status !== 'failed') return null;
  if (!reason || OLD_PERSON_REASON.test(reason))
    return { text: 'Ready to accept again.', system: false };
  if (kind === 'system' || (kind === undefined && OLD_SYSTEM_REASON.test(reason)))
    return { text: SYSTEM_TEXT, system: true };
  return { text: reason, system: false };
}
