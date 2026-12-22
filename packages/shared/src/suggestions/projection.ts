import {
  type agentSuggestionItems,
  rawEvents,
  reconciliationEvidence,
  reconciliationOutputs,
  reconciliationProjectionOutbox,
} from '@timeline/db';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { recordFromUnknown } from '#src/objects/row.js';
import { reconciliationDedupeKey, type SourceRef } from '#src/reconciliation/core.js';
import { sourcePayloadRefFromMetadata } from '#src/reconciliation/source-snapshot.js';
import type { DbOrTx, SuggestionContext } from '#src/suggestions/context.js';
import { normalizedStringSet, sourceRefValidationMetadata } from '#src/suggestions/evidence.js';
import type {
  CreateSuggestionInput,
  ItemStatus,
  ProjectionOutputTerminalStatus,
  SuggestionStatus,
  Visibility,
} from '#src/suggestions/types.js';
import { intersectVisibilityEnvelopes } from '#src/visibility.js';

export const RECONCILIATION_APPROVAL_PROJECTION_VERSION = 'approval-projection-2026-06';
export const RECONCILIATION_APPROVAL_POLICY_VERSION = 'timeline-owned-approval-2026-06';
export const RECONCILIATION_APPROVAL_PLANNER_VERSION = 'legacy-suggestion-projection-2026-06';

export interface VisibilityEnvelope {
  visibility: Visibility;
  visibilityOwnerUserId: string | null;
  visibilityUserIds: string[] | null;
}

interface ApprovalProjectionContext {
  sourceRefs: SourceRef[];
  sourcePayloadRefs: string[];
  visibility: VisibilityEnvelope;
}

export interface ProjectionOutputRow {
  id: string;
  itemDedupeKey: string;
  clusterId: string | null;
}

export interface SuppressedProjectionOutputRow extends ProjectionOutputRow {
  status: 'applied' | 'rejected' | 'superseded';
}

export function reconciliationClusterIdsFromOutputRows(
  rows: { clusterId: string | null }[],
): string[] {
  return normalizedStringSet(
    rows
      .map((row) => row.clusterId)
      .filter((value): value is string => typeof value === 'string' && value.length > 0),
  );
}

type ProjectionOutboxAction =
  'create_projection' | 'mark_applied' | 'mark_rejected' | 'mark_failed' | 'mark_superseded';

export function mostRestrictiveProjectionVisibility(
  envelopes: VisibilityEnvelope[],
): VisibilityEnvelope {
  return intersectVisibilityEnvelopes(envelopes, {
    missingPrivateOwner: 'Approval projection has private evidence without a visible owner',
    emptyAudience: 'Approval projection evidence has no common visible audience',
  });
}

function reconciliationOutputIdsFromItem(item: typeof agentSuggestionItems.$inferSelect): string[] {
  const metadata = recordFromUnknown(item.metadata);
  const outputIds = Array.isArray(metadata.reconciliation_output_ids)
    ? metadata.reconciliation_output_ids.filter(
        (value): value is string => typeof value === 'string',
      )
    : [];
  const ids = [metadata.reconciliation_output_id, ...outputIds];
  return normalizedStringSet(ids.filter((value): value is string => typeof value === 'string'));
}

export function recordApprovalProof(item: typeof agentSuggestionItems.$inferSelect) {
  return { itemId: item.id, outputIds: reconciliationOutputIdsFromItem(item) };
}

function canonicalProjectionEvidenceRefs<
  T extends {
    rawEventId: string;
    sourcePayloadRef: string | null;
    evidenceId: string | null;
  },
>(rows: T[]): T[] {
  const bestByRawEventId = new Map<string, T>();
  for (const row of rows) {
    const existing = bestByRawEventId.get(row.rawEventId);
    if (!existing || compareProjectionEvidenceRef(row, existing) < 0) {
      bestByRawEventId.set(row.rawEventId, row);
    }
  }
  return [...bestByRawEventId.values()].sort((a, b) => a.rawEventId.localeCompare(b.rawEventId));
}

function compareProjectionEvidenceRef(
  left: { sourcePayloadRef: string | null; evidenceId: string | null },
  right: { sourcePayloadRef: string | null; evidenceId: string | null },
): number {
  const leftHasPayload = left.sourcePayloadRef ? 0 : 1;
  const rightHasPayload = right.sourcePayloadRef ? 0 : 1;
  if (leftHasPayload !== rightHasPayload) return leftHasPayload - rightHasPayload;
  const payloadCompare = (left.sourcePayloadRef ?? '').localeCompare(right.sourcePayloadRef ?? '');
  if (payloadCompare !== 0) return payloadCompare;
  return (left.evidenceId ?? '').localeCompare(right.evidenceId ?? '');
}

export async function buildApprovalProjectionContext(
  ctx: SuggestionContext,
  input: {
    source: CreateSuggestionInput['source'];
    dedupeKey: string;
    visibility: Visibility;
    visibilityOwnerUserId: string | null;
    visibilityUserIds?: string[] | null;
    evidenceIds: string[];
  },
): Promise<ApprovalProjectionContext> {
  const evidenceRows =
    input.evidenceIds.length === 0
      ? []
      : await ctx.db
          .select({
            rawEventId: rawEvents.id,
            source: rawEvents.source,
            authorUserId: rawEvents.authorUserId,
            visibility: rawEvents.visibility,
            visibilityOwnerUserId: rawEvents.visibilityOwnerUserId,
            visibilityUserIds: rawEvents.visibilityUserIds,
            sourceMetadata: rawEvents.sourceMetadata,
            evidenceId: reconciliationEvidence.id,
            sourcePayloadRef: reconciliationEvidence.sourcePayloadRef,
          })
          .from(rawEvents)
          .leftJoin(
            reconciliationEvidence,
            and(
              eq(reconciliationEvidence.teamId, ctx.teamId),
              eq(reconciliationEvidence.rawEventId, rawEvents.id),
            ),
          )
          .where(and(eq(rawEvents.teamId, ctx.teamId), inArray(rawEvents.id, input.evidenceIds)));
  const evidenceRefs = canonicalProjectionEvidenceRefs(evidenceRows);

  const projectionVisibility = mostRestrictiveProjectionVisibility([
    {
      visibility: input.visibility,
      visibilityOwnerUserId: input.visibilityOwnerUserId,
      visibilityUserIds: input.visibilityUserIds ?? null,
    },
    ...evidenceRefs.map((row) => ({
      visibility: row.visibility,
      visibilityOwnerUserId:
        row.visibilityOwnerUserId ?? (row.visibility === 'private' ? row.authorUserId : null),
      visibilityUserIds: row.visibilityUserIds,
    })),
  ]);
  const sourceRefs: SourceRef[] =
    evidenceRefs.length > 0
      ? evidenceRefs.map((row) => ({
          source: row.source,
          rawEventId: row.rawEventId,
          sourcePayloadRef: sourcePayloadRefFromMetadata(row.sourceMetadata),
        }))
      : [
          {
            source: input.source,
            sourcePayloadRef: `projection-request:${ctx.teamId}:${input.dedupeKey}`,
          },
        ];
  sourceRefValidationMetadata(sourceRefs);

  return {
    sourceRefs,
    sourcePayloadRefs: [
      ...new Set(
        evidenceRefs
          .map((row) => row.sourcePayloadRef ?? sourcePayloadRefFromMetadata(row.sourceMetadata))
          .filter((value): value is string => Boolean(value)),
      ),
    ],
    visibility: projectionVisibility,
  };
}

export async function writeProjectedOutputStatusForItem(
  ctx: SuggestionContext,
  tx: DbOrTx,
  item: typeof agentSuggestionItems.$inferSelect,
  status: ProjectionOutputTerminalStatus,
  extraPayload: Record<string, unknown> = {},
  suggestionItemStatus = suggestionItemStatusForProjectedOutputStatus(status),
): Promise<void> {
  const outputIds = reconciliationOutputIdsFromItem(item);
  if (outputIds.length === 0) return;
  const action = projectionOutboxActionForStatus(status);
  const patch =
    Object.keys(extraPayload).length > 0
      ? {
          status,
          payload: sql`${reconciliationOutputs.payload} || ${JSON.stringify(extraPayload)}::jsonb`,
          updatedAt: new Date(),
        }
      : { status, updatedAt: new Date() };
  const updatedOutputs = await tx
    .update(reconciliationOutputs)
    .set(patch)
    .where(
      and(
        eq(reconciliationOutputs.teamId, ctx.teamId),
        inArray(reconciliationOutputs.id, outputIds),
      ),
    )
    .returning({ id: reconciliationOutputs.id });
  if (updatedOutputs.length === 0) return;

  const now = new Date();
  await tx
    .insert(reconciliationProjectionOutbox)
    .values(
      updatedOutputs.map((output) => ({
        teamId: ctx.teamId,
        outputId: output.id,
        suggestionId: item.suggestionId,
        suggestionItemId: item.id,
        action,
        status: 'processed' as const,
        payload: {
          projection: 'agent_suggestions',
          projection_status: status,
          suggestion_item_status: suggestionItemStatus,
          ...extraPayload,
        },
        dedupeKey: reconciliationDedupeKey('approval-projection-outbox', {
          teamId: ctx.teamId,
          outputId: output.id,
          suggestionId: item.suggestionId,
          suggestionItemId: item.id,
          action,
          status,
          payload: extraPayload,
        }),
        processedAt: now,
        updatedAt: now,
      })),
    )
    .onConflictDoNothing();
}

export function projectionOutboxActionForStatus(
  status: ProjectionOutputTerminalStatus,
): ProjectionOutboxAction {
  if (status === 'applied') return 'mark_applied';
  if (status === 'rejected') return 'mark_rejected';
  if (status === 'failed') return 'mark_failed';
  return 'mark_superseded';
}

export function suggestionItemStatusForProjectedOutputStatus(
  status: ProjectionOutputTerminalStatus,
): ItemStatus {
  return status === 'applied' ? 'accepted' : status;
}

export function suppressedProjectionStatus(
  status: typeof reconciliationOutputs.$inferSelect.status,
): SuppressedProjectionOutputRow['status'] | null {
  if (status === 'applied' || status === 'rejected' || status === 'superseded') return status;
  return null;
}

export function suggestionStatusForSuppressedProjection(
  outputs: SuppressedProjectionOutputRow[],
): SuggestionStatus {
  const itemStatuses = outputs.map((output) =>
    suggestionItemStatusForProjectedOutputStatus(output.status),
  );
  const accepted = itemStatuses.filter((status) => status === 'accepted').length;
  const rejected = itemStatuses.filter((status) => status === 'rejected').length;
  const superseded = itemStatuses.filter((status) => status === 'superseded').length;
  if (accepted > 0 && rejected === 0 && superseded === 0) return 'accepted';
  if (rejected > 0 && accepted === 0 && superseded === 0) return 'rejected';
  if (superseded > 0 && accepted === 0 && rejected === 0) return 'superseded';
  return 'partially_resolved';
}
