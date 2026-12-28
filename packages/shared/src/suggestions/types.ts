import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import { z } from 'zod';

import type { MaintainedRecordField } from '#src/objects/types.js';
import { uuid } from '#src/suggestions/kinds/fields.js';
import type { ProposalOperation, ProposalTargetKind } from '#src/suggestions/kinds/index.js';
import type { SuggestionItemStatus } from '#src/suggestions/status.js';
import type { AgentIdentity } from '#src/timeline/agent-capture.js';

export type Visibility = EventVisibility;
export type SuggestionStatus =
  'pending' | 'partially_resolved' | 'accepted' | 'rejected' | 'superseded';
export type ItemStatus = SuggestionItemStatus;
export type Operation = ProposalOperation;
export type TargetKind = ProposalTargetKind;

export type ProjectionOutputTerminalStatus = 'applied' | 'rejected' | 'superseded' | 'failed';

interface VerifiedTaskClaim {
  rawEventId: string;
  contextRawEventId?: string;
  identityRawEventId?: string;
  assertedAt: string;
  value: string | null;
}

export interface AutomaticApproval {
  revision: string;
  nativeStatus?: { rawEventId: string; assertedAt: Date };
  relationship?: {
    fromEntityId: string;
    toEntityId: string;
    kind: 'related' | 'child';
  };
}

export interface SuggestionItemInput {
  operation: Operation;
  targetKind: TargetKind;
  targetId?: string | null;
  title: string;
  description?: string | null;
  dedupeKey: string;
  proposedPayload: Record<string, unknown>;
  evidenceRawEventIds?: string[];
  relationshipEvidence?: z.infer<typeof groundedRelationshipSchema>;
  plannedDateEvidence?: VerifiedTaskClaim;
  taskFieldEvidence?: Partial<Record<MaintainedRecordField, VerifiedTaskClaim>>;
}

export interface SuggestionEvidenceInput {
  rawEventId: string;
  quote?: string | null;
  metadata?: Record<string, unknown>;
}

export interface CreateSuggestionInput {
  maintenanceLease?: { id: string; token: string } | undefined;
  source: 'chat' | 'background';
  title: string;
  summary?: string | null;
  reason?: string | null;
  confidence?: 'low' | 'medium' | 'high';
  dedupeKey: string;
  visibility?: Visibility;
  visibilityOwnerUserId?: string | null;
  visibilityUserIds?: string[] | null;
  metadata?: Record<string, unknown>;
  evidence?: SuggestionEvidenceInput[];
  reconciliationTrigger?: 'raw_event' | 'manual_repair';
  items: SuggestionItemInput[];
}

export type SuggestionListStatus = 'pending' | 'resolved' | 'failed' | 'all';

export interface ApprovalItemCounts {
  pending: number;
  failed: number;
}

export interface SuggestionBundle {
  id: string;
  source: 'chat' | 'background';
  status: SuggestionStatus;
  title: string;
  summary: string | null;
  reason: string | null;
  confidence: string;
  visibility: Visibility;
  visibilityOwnerUserId: string | null;
  visibilityUserIds: string[] | null;
  metadata: Record<string, unknown>;
  createdAt: Date;
  updatedAt: Date;
  items: SuggestionItem[];
  evidence: SuggestionEvidence[];
}

export interface SuggestionItem {
  id: string;
  status: ItemStatus;
  operation: Operation;
  targetKind: TargetKind;
  targetId: string | null;
  resultId: string | null;
  title: string;
  description: string | null;
  proposedPayload: Record<string, unknown>;
  metadata: Record<string, unknown>;
  failureReason: string | null;
  supersededByItemId: string | null;
  supersededReason: string | null;
  calendarResolutionHint?: CalendarResolutionHint | null;
  createdAt: Date;
  evidence?: SuggestionEvidence[];
  evidenceStatus?: 'legacy' | 'current' | 'stale';
  evidenceChanges?: SuggestionEvidenceChange[];
}

export interface SuggestionEvidenceChange {
  rawEventId: string;
  source: string | null;
  agent: AgentIdentity | null;
  savedQuote: string | null;
  currentText: string | null;
  occurredAt: Date | null;
}

export type RevisedSuggestionItem = Pick<
  SuggestionItem,
  'id' | 'status' | 'title' | 'description' | 'proposedPayload'
>;

export interface CalendarResolutionEventSummary {
  id: string;
  title: string;
  description: string | null;
  startAt: Date;
  endAt: Date;
  timezone: string;
  allDay: boolean;
  location: string | null;
  showAs: string;
  visibility: Visibility;
  rrule: string | null;
}

export type CalendarResolutionHint =
  | { kind: 'new_event' }
  | { kind: 'exact_duplicate_reuse'; event: CalendarResolutionEventSummary }
  | { kind: 'semantic_update_candidate'; event: CalendarResolutionEventSummary }
  | { kind: 'ambiguous_match'; events: CalendarResolutionEventSummary[] }
  | { kind: 'target_event'; event: CalendarResolutionEventSummary }
  | { kind: 'missing_target' };

export interface SuggestionEvidence {
  id: string;
  rawEventId: string;
  quote: string | null;
  occurredAt: Date | null;
  source: string | null;
  senderName: string | null;
  senderHandle: string | null;
  senderTimelineName: string | null;
  conversationName: string | null;
  /** Set when an agent posted the evidence, naming it instead of the capture transport. */
  agent: AgentIdentity | null;
  metadata: Record<string, unknown>;
}

export interface DuplicatePendingApprovalPair {
  supersededItemId: string;
  supersededSuggestionId: string;
  survivorItemId: string;
  survivorSuggestionId: string;
  reason: string;
}

export interface DuplicatePendingApprovalReconcileResult {
  scanned: number;
  superseded: number;
  pairs: DuplicatePendingApprovalPair[];
}

export const groundedRelationshipSchema = z.object({
  rawEventIds: z.array(uuid).min(1),
  fromName: z.string().min(1),
  toName: z.string().min(1),
  payload: z.record(z.string(), z.unknown()),
});
