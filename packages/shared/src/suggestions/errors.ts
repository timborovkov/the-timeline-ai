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

/** What a reviewer has to settle before a failed proposal can apply. */
export type ApplyFailureDetail =
  | { kind: 'assignee' | 'owner' | 'review' | 'system' }
  | { kind: 'existing_record'; recordId: string };

export class SuggestionNeedsReviewError extends ExpectedSuggestionApplyFailure {
  readonly detail: ApplyFailureDetail;

  constructor(message: string, detail: ApplyFailureDetail) {
    super(message);
    this.detail = detail;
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
    err instanceof ExpectedSuggestionApplyFailure ||
    err instanceof z.ZodError ||
    isCanonicalObjectNameConflict(err) ||
    isObjectNotFoundError(err)
  );
}

/** Database, network and programming errors, whose text means nothing to a reviewer. */
function isSystemFailure(err: unknown): boolean {
  let current = err;
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    if (current instanceof TypeError || current instanceof RangeError) return true;
    const { code, cause } = current as { code?: unknown; cause?: unknown };
    if (typeof code === 'string' && /^(?:[0-9A-Z]{5}|E[A-Z]+)$/.test(code)) return true;
    current = cause;
  }
  return false;
}

export function applyFailureDetail(err: unknown): ApplyFailureDetail {
  if (err instanceof SuggestionNeedsReviewError) return err.detail;
  return { kind: !isExpectedApplyFailure(err) && isSystemFailure(err) ? 'system' : 'review' };
}

export function suggestionApplyFailureReason(err: unknown): string {
  if (isObjectNotFoundError(err)) {
    return 'The target workspace object no longer exists. Reject this proposal or recreate it against a current object.';
  }
  if (isCanonicalObjectNameConflict(err)) {
    return 'A record with this name already exists. Reject this proposal, or change its name.';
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
  if (applyFailureDetail(err).kind === 'system')
    return 'Something went wrong while applying this change. Try accepting it again.';
  return err instanceof Error ? err.message : 'Failed to apply suggestion';
}
