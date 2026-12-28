import { identitiesConflict } from '#src/suggestions/identity-resolution.js';

/** Client-safe: the approvals list and acceptance must agree on what counts as a version. */
export interface TaskCreateProposal {
  id: string;
  operation: string;
  targetKind: string;
  targetId: string | null;
  title: string;
  proposedPayload: unknown;
  createdAt: Date | string;
}

function payloadOf(item: TaskCreateProposal): Record<string, unknown> {
  return item.proposedPayload && typeof item.proposedPayload === 'object'
    ? (item.proposedPayload as Record<string, unknown>)
    : {};
}

function text(value: unknown): string {
  return typeof value === 'string'
    ? value.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim()
    : '';
}

export function isTaskCreateProposal(item: TaskCreateProposal): boolean {
  if (item.operation !== 'create' || item.targetId) return false;
  if (item.targetKind === 'task') return true;
  const type = payloadOf(item).type;
  return item.targetKind === 'object' && typeof type === 'string' && type.trim() === 'task';
}

export function taskProposalName(item: TaskCreateProposal): string {
  return text(payloadOf(item).canonicalName) || text(item.title);
}

function projectsDiffer(left: Record<string, unknown>, right: Record<string, unknown>): boolean {
  if (typeof left.parentObjectId === 'string' && typeof right.parentObjectId === 'string')
    return left.parentObjectId !== right.parentObjectId;
  const leftName = text(left.createProjectName) || text(left.projectName);
  const rightName = text(right.createProjectName) || text(right.projectName);
  return Boolean(leftName && rightName && leftName !== rightName);
}

/**
 * Two proposals that would create the same task. Only an exact name counts, and a
 * different project or tracker identity keeps them apart. Callers compare audiences.
 */
export function areTaskVersions(left: TaskCreateProposal, right: TaskCreateProposal): boolean {
  if (left.id === right.id || !isTaskCreateProposal(left) || !isTaskCreateProposal(right))
    return false;
  const name = taskProposalName(left);
  if (!name || name !== taskProposalName(right)) return false;
  const leftPayload = payloadOf(left);
  const rightPayload = payloadOf(right);
  if (projectsDiffer(leftPayload, rightPayload)) return false;
  return !identitiesConflict(
    { id: left.id, type: 'task', canonicalName: name, metadata: leftPayload.metadata },
    { id: right.id, type: 'task', canonicalName: name, metadata: rightPayload.metadata },
  );
}

export function isNewerProposal(
  candidate: Pick<TaskCreateProposal, 'id' | 'createdAt'>,
  than: Pick<TaskCreateProposal, 'id' | 'createdAt'>,
): boolean {
  const difference = new Date(candidate.createdAt).getTime() - new Date(than.createdAt).getTime();
  return difference > 0 || (difference === 0 && candidate.id > than.id);
}

/** Proposals with different readers are never versions of each other. */
export function audienceKey(proposal: {
  visibility: string;
  visibilityOwnerUserId: string | null;
  visibilityUserIds: string[] | null;
}): string {
  return JSON.stringify([
    proposal.visibility,
    proposal.visibilityOwnerUserId,
    [...(proposal.visibilityUserIds ?? [])].sort(),
  ]);
}
