import type { agentSuggestionItems } from '@timeline/db';
import { z } from 'zod';

import { isObjectNotFoundError } from '#src/mutation-errors.js';
import { postgresError } from '#src/postgres-errors.js';

const EXPECTED_SUGGESTION_APPLY_FAILURE_CODE = 'TIMELINE_EXPECTED_SUGGESTION_APPLY_FAILURE';
const PROPOSAL_REVISION_CONFLICT_CODE = 'TIMELINE_PROPOSAL_REVISION_CONFLICT';
const PROPOSAL_REVISION_CONFLICT_MESSAGE =
  'Proposal changed repeatedly while it was being revised. Try again.';
const ENTITY_CANONICAL_NAME_UNIQUE_CONSTRAINT = 'entities_team_type_canonical_name_unq';

export function isCanonicalObjectNameConflict(error: unknown): boolean {
  const failure = postgresError(error);
  return (
    failure?.code === '23505' && failure.constraint === ENTITY_CANONICAL_NAME_UNIQUE_CONSTRAINT
  );
}

export class ExpectedSuggestionApplyFailure extends Error {
  readonly code = EXPECTED_SUGGESTION_APPLY_FAILURE_CODE;

  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'ExpectedSuggestionApplyFailure';
  }
}

export class ProposalRevisionConflictError extends Error {
  readonly code = PROPOSAL_REVISION_CONFLICT_CODE;

  constructor() {
    super(PROPOSAL_REVISION_CONFLICT_MESSAGE);
    this.name = 'ProposalRevisionConflictError';
  }
}

export class TransactionalSuggestionApplyFailure extends Error {
  readonly claimedItem: typeof agentSuggestionItems.$inferSelect;
  readonly preClaimUpdatedAt: string;
  readonly failureReason: string;
  readonly applyError: unknown;
  constructor(
    claimedItem: typeof agentSuggestionItems.$inferSelect,
    preClaimUpdatedAt: string,
    failureReason: string,
    applyError: unknown,
  ) {
    super(failureReason, { cause: applyError });
    this.name = 'TransactionalSuggestionApplyFailure';
    this.claimedItem = claimedItem;
    this.preClaimUpdatedAt = preClaimUpdatedAt;
    this.failureReason = failureReason;
    this.applyError = applyError;
  }
}

export function isExpectedApplyFailure(err: unknown): boolean {
  return (
    err instanceof z.ZodError || isCanonicalObjectNameConflict(err) || isObjectNotFoundError(err)
  );
}

export function suggestionApplyFailureReason(err: unknown): string {
  if (isObjectNotFoundError(err)) {
    return 'The target workspace object no longer exists. Reject this proposal or recreate it against a current object.';
  }
  if (isCanonicalObjectNameConflict(err)) {
    return 'A workspace object with this name already exists. Reject this proposal or update the existing object instead.';
  }
  if (err instanceof z.ZodError) {
    const missingPaths = new Set(
      err.issues
        .filter(
          (issue) =>
            issue.code === 'invalid_type' &&
            issue.expected === 'string' &&
            issue.message.includes('received undefined'),
        )
        .map((issue) => issue.path.join('.')),
    );
    if (missingPaths.has('startAt') || missingPaths.has('endAt')) {
      return 'Calendar proposal is missing a start or end time. Reject it or revise the source details before accepting.';
    }
    if (missingPaths.has('canonicalName')) {
      return 'Workspace memory proposal is missing a name. Reject it or revise the source details before accepting.';
    }
    if (err.issues.some((issue) => issue.path.join('.') === 'dueAt')) {
      return 'This proposal has an invalid due date. Reject it or update the source details, then regenerate it.';
    }
    const issueText = err.issues
      .map((issue) => {
        const path = issue.path.length > 0 ? issue.path.join('.') : 'payload';
        return `${path}: ${issue.message}`;
      })
      .join('; ');
    return `Invalid suggestion payload: ${issueText}`;
  }
  return err instanceof Error ? err.message : 'Failed to apply suggestion';
}
