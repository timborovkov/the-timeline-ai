import type { agentSuggestionTargetKind } from '@timeline/db';
import type { z } from 'zod';

import { UUID_RE } from '#src/identifiers.js';
import { recordFromUnknown } from '#src/objects/row.js';
import { boardItemUpdateKind, boardMembershipKind } from '#src/suggestions/kinds/board.js';
import { calendarEventKind } from '#src/suggestions/kinds/calendar.js';
import {
  identityFacetKind,
  objectNoteKind,
  objectRelationshipKind,
} from '#src/suggestions/kinds/memory.js';
import { objectKind, objectMergeKind, taskKind } from '#src/suggestions/kinds/object.js';
import { coerceMemberIdFields } from '#src/suggestions/proposal-payload.js';

export type ProposalOperation = 'create' | 'update' | 'archive_or_cancel' | 'merge';

export interface ProposalKindSpec {
  /** Noun naming the proposal on review surfaces. */
  label: string;
  /** Extraction models may draft this kind. */
  draftable: boolean;
  /** Timeline impact surface the accepted change appears on. */
  surface: 'object' | 'task' | 'calendar' | 'board';
  /** Payload schema per supported operation; null accepts the operation without one. */
  payloads: Partial<Record<ProposalOperation, z.ZodType | null>>;
  unsupportedOperation: string;
  /** Reason a non-create proposal without targetId cannot apply; null when the payload names the target. */
  missingTarget: string | null;
  /** Payload keys that identify the target, which a revision cannot change. */
  revisionLockedKeys: readonly string[];
  /** Repairs a drafted payload after member-id coercion. */
  normalizeDraft?: (payload: Record<string, unknown>) => Record<string, unknown>;
  /** Problems that make a normalized drafted payload unusable. */
  draftIssues?: (payload: Record<string, unknown>, operation: string | undefined) => string[];
}

type StoredTargetKind = (typeof agentSuggestionTargetKind.enumValues)[number];

// Key order is the extraction schema's targetKind enum order. `satisfies`
// fails typecheck unless the keys match the database enum exactly.
const KINDS = {
  task: taskKind,
  object: objectKind,
  calendar_event: calendarEventKind,
  object_note: objectNoteKind,
  board_membership: boardMembershipKind,
  board_item_update: boardItemUpdateKind,
  object_relationship: objectRelationshipKind,
  identity_facet: identityFacetKind,
  object_merge: objectMergeKind,
} satisfies Record<StoredTargetKind, ProposalKindSpec>;

export type ProposalTargetKind = keyof typeof KINDS;

export const PROPOSAL_KINDS: Readonly<Record<ProposalTargetKind, ProposalKindSpec>> = KINDS;

/** Reason a proposal cannot apply because it names no target, or null when it can. */
export function missingRequiredTargetReason(item: {
  operation: ProposalOperation;
  targetKind: ProposalTargetKind;
  targetId?: string | null;
}): string | null {
  if (item.operation === 'create' || item.targetId) return null;
  return PROPOSAL_KINDS[item.targetKind].missingTarget;
}

export function isProposalTargetKind(value: string): value is ProposalTargetKind {
  return Object.hasOwn(PROPOSAL_KINDS, value);
}

export type DraftableProposalKind = {
  [K in ProposalTargetKind]: (typeof KINDS)[K]['draftable'] extends true ? K : never;
}[ProposalTargetKind];

export const DRAFTABLE_PROPOSAL_KINDS = (Object.keys(KINDS) as ProposalTargetKind[]).filter(
  (kind): kind is DraftableProposalKind => KINDS[kind].draftable,
) as [DraftableProposalKind, ...DraftableProposalKind[]];

type ProposalPayload<K extends ProposalTargetKind> = K extends ProposalTargetKind
  ? {
      [O in keyof (typeof KINDS)[K]['payloads']]: (typeof KINDS)[K]['payloads'][O] extends z.ZodType
        ? z.output<(typeof KINDS)[K]['payloads'][O]>
        : undefined;
    }[keyof (typeof KINDS)[K]['payloads']]
  : never;

/** Parses a payload for an operation the kind supports, or throws its unsupported-operation error. */
export function parseProposalPayload<K extends ProposalTargetKind>(
  targetKind: K,
  operation: ProposalOperation,
  payload: unknown,
): ProposalPayload<K> {
  const spec = PROPOSAL_KINDS[targetKind];
  const schema = spec.payloads[operation];
  if (schema === undefined) throw new Error(spec.unsupportedOperation);
  return schema?.parse(payload) as ProposalPayload<K>;
}

export interface ProposalPayloadItem {
  operation?: string;
  targetKind: string;
  title?: string;
  proposedPayload: unknown;
}

export function normalizeProposalPayload(item: ProposalPayloadItem): Record<string, unknown> {
  const payload = coerceMemberIdFields(recordFromUnknown(item.proposedPayload));
  if (!isProposalTargetKind(item.targetKind)) return payload;
  return PROPOSAL_KINDS[item.targetKind].normalizeDraft?.(payload) ?? payload;
}

export function canonicalProposalPayloadIssues(item: ProposalPayloadItem): string[] {
  const payload = normalizeProposalPayload(item);
  const issues: string[] = [];
  for (const key of [
    'ownerUserId',
    'assigneeUserId',
    'fromEntityId',
    'toEntityId',
    'parentObjectId',
  ]) {
    const value = payload[key];
    if (value === null || value === undefined || value === '') continue;
    if (typeof value !== 'string' || !UUID_RE.test(value)) {
      issues.push(`${key} is not a UUID`);
    }
  }
  if (!isProposalTargetKind(item.targetKind)) return issues;
  return [
    ...issues,
    ...(PROPOSAL_KINDS[item.targetKind].draftIssues?.(payload, item.operation) ?? []),
  ];
}
