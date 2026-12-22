import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  reconciliationOutputs,
  reconciliationProjectionOutbox,
} from '@timeline/db';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import { recordFromUnknown } from '#src/objects/row.js';
import { reconciliationDedupeKey } from '#src/reconciliation/core.js';
import type { DbOrTx, SuggestionContext } from '#src/suggestions/context.js';
import {
  normalizedStringSet,
  sourceRefMetadataForRawEvent,
  sourceRefsFromUnknown,
  type SourceRefValidationMetadata,
  sourceRefValidationMetadata,
} from '#src/suggestions/evidence.js';
import { isProposalTargetKind } from '#src/suggestions/kinds/index.js';
import { stringPayloadValue } from '#src/suggestions/pending-identity.js';
import {
  reconciliationOutputVisibilityPredicate,
  suggestionVisibilityPredicate,
} from '#src/suggestions/predicates.js';
import {
  mostRestrictiveProjectionVisibility,
  RECONCILIATION_APPROVAL_PROJECTION_VERSION,
  reconciliationClusterIdsFromOutputRows,
  type VisibilityEnvelope,
} from '#src/suggestions/projection.js';
import { loadBundle } from '#src/suggestions/read.js';
import type {
  ItemStatus,
  Operation,
  SuggestionBundle,
  TargetKind,
} from '#src/suggestions/types.js';

const REPAIRABLE_PROJECTION_OUTPUT_STATUSES = ['pending', 'approval_created', 'failed'] as const;
const PROJECTABLE_OUTPUT_OPERATIONS: readonly Operation[] = [
  'create',
  'update',
  'archive_or_cancel',
  'merge',
];

function projectableOperation(value: string): Operation | null {
  return PROJECTABLE_OUTPUT_OPERATIONS.includes(value as Operation) ? (value as Operation) : null;
}

function itemStatusForRepairedOutput(
  status: typeof reconciliationOutputs.$inferSelect.status,
): ItemStatus {
  return status === 'failed' ? 'failed' : 'pending';
}

function projectionVisibilityForOutputs(
  outputs: (typeof reconciliationOutputs.$inferSelect)[],
): VisibilityEnvelope {
  return mostRestrictiveProjectionVisibility(
    outputs.flatMap((output) => [
      {
        visibility: output.visibility,
        visibilityOwnerUserId: output.visibilityOwnerUserId,
        visibilityUserIds: output.visibilityUserIds,
      },
      {
        visibility: output.visibilityFloor,
        visibilityOwnerUserId: output.visibilityFloorOwnerUserId,
        visibilityUserIds: output.visibilityFloorUserIds,
      },
    ]),
  );
}

async function writeRepairProjectionOutboxRows(
  ctx: SuggestionContext,
  tx: DbOrTx,
  input: {
    itemValues: { output: typeof reconciliationOutputs.$inferSelect; itemDedupeKey: string }[];
    suggestionId: string;
    suggestionDedupeKey: string;
    repairedFromOutputId: string;
    now: Date;
  },
): Promise<void> {
  const projectedItems = await tx
    .select({ id: agentSuggestionItems.id, dedupeKey: agentSuggestionItems.dedupeKey })
    .from(agentSuggestionItems)
    .where(eq(agentSuggestionItems.suggestionId, input.suggestionId));
  const itemIdByDedupeKey = new Map(
    projectedItems.map((item) => [item.dedupeKey, item.id] as const),
  );
  await tx
    .insert(reconciliationProjectionOutbox)
    .values(
      input.itemValues.map(({ output, itemDedupeKey }) => ({
        teamId: ctx.teamId,
        outputId: output.id,
        suggestionId: input.suggestionId,
        suggestionItemId: itemIdByDedupeKey.get(itemDedupeKey) ?? null,
        action: 'repair_projection' as const,
        status: 'processed' as const,
        payload: {
          projection: 'agent_suggestions',
          projection_version: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
          suggestion_dedupe_key: input.suggestionDedupeKey,
          item_dedupe_key: itemDedupeKey,
          repaired_from_output_id: input.repairedFromOutputId,
        },
        dedupeKey: reconciliationDedupeKey('approval-projection-outbox', {
          teamId: ctx.teamId,
          outputId: output.id,
          suggestionId: input.suggestionId,
          suggestionItemId: itemIdByDedupeKey.get(itemDedupeKey) ?? null,
          action: 'repair_projection',
          projectionVersion: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
        }),
        processedAt: input.now,
        updatedAt: input.now,
      })),
    )
    .onConflictDoNothing();
}

async function upsertRepairProjectionItems(
  ctx: SuggestionContext,
  tx: DbOrTx,
  input: {
    itemValues: {
      output: typeof reconciliationOutputs.$inferSelect;
      targetKind: TargetKind;
      operation: Operation;
      itemDedupeKey: string;
      title: string;
      description: string | null;
      proposedPayload: Record<string, unknown>;
      payload: Record<string, unknown>;
    }[];
    suggestionId: string;
    now: Date;
  },
): Promise<void> {
  await tx
    .insert(agentSuggestionItems)
    .values(
      input.itemValues.map(
        ({
          output,
          payload,
          targetKind,
          operation,
          itemDedupeKey,
          title,
          description,
          proposedPayload,
        }) => ({
          suggestionId: input.suggestionId,
          teamId: ctx.teamId,
          status: itemStatusForRepairedOutput(output.status),
          operation,
          targetKind,
          targetId: output.targetId,
          title,
          description,
          dedupeKey: itemDedupeKey,
          proposedPayload,
          failureReason: stringPayloadValue(payload, 'projection_failure_reason'),
          metadata: {
            reconciliation_run_id: output.runId,
            reconciliation_output_id: output.id,
            ...(output.clusterId ? { reconciliation_cluster_id: output.clusterId } : {}),
            reconciliation_projection_version: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
            reconciliation_projection_repaired_at: input.now.toISOString(),
          },
          updatedAt: input.now,
        }),
      ),
    )
    .onConflictDoUpdate({
      target: [agentSuggestionItems.suggestionId, agentSuggestionItems.dedupeKey],
      set: {
        title: sql`CASE WHEN ${agentSuggestionItems.status} IN ('pending', 'failed') AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.title ELSE ${agentSuggestionItems.title} END`,
        description: sql`CASE WHEN ${agentSuggestionItems.status} IN ('pending', 'failed') AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.description ELSE ${agentSuggestionItems.description} END`,
        targetId: sql`CASE WHEN ${agentSuggestionItems.status} IN ('pending', 'failed') AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.target_id ELSE ${agentSuggestionItems.targetId} END`,
        proposedPayload: sql`CASE WHEN ${agentSuggestionItems.status} IN ('pending', 'failed') AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.proposed_payload ELSE ${agentSuggestionItems.proposedPayload} END`,
        failureReason: sql`CASE WHEN ${agentSuggestionItems.status} = 'failed' AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.failure_reason ELSE ${agentSuggestionItems.failureReason} END`,
        metadata: sql`${agentSuggestionItems.metadata} || excluded.metadata`,
        updatedAt: input.now,
      },
    });
}

export async function repairApprovalProjectionForOutput(
  ctx: SuggestionContext,
  outputId: string,
): Promise<SuggestionBundle | null> {
  await ctx.ensureMember();
  const [seedOutput] = await ctx.db
    .select()
    .from(reconciliationOutputs)
    .where(
      and(
        eq(reconciliationOutputs.id, outputId),
        reconciliationOutputVisibilityPredicate(ctx.teamId, ctx.userId),
        eq(reconciliationOutputs.outputKind, 'approval_bundle'),
        eq(reconciliationOutputs.requiresApproval, true),
        inArray(reconciliationOutputs.status, REPAIRABLE_PROJECTION_OUTPUT_STATUSES),
      ),
    )
    .limit(1);
  if (!seedOutput) return null;
  let seedSourceRefValidation: SourceRefValidationMetadata;
  try {
    seedSourceRefValidation = sourceRefValidationMetadata(
      sourceRefsFromUnknown(seedOutput.sourceRefs),
    );
  } catch {
    return null;
  }

  const seedPayload = recordFromUnknown(seedOutput.payload);
  const suggestionDedupeKey = stringPayloadValue(seedPayload, 'suggestion_dedupe_key');
  if (!suggestionDedupeKey) return null;

  const existing = await ctx.db
    .select({ id: agentSuggestions.id })
    .from(agentSuggestions)
    .where(
      and(
        eq(agentSuggestions.teamId, ctx.teamId),
        eq(agentSuggestions.dedupeKey, suggestionDedupeKey),
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
      ),
    )
    .limit(1);

  const siblingOutputs = await ctx.db
    .select()
    .from(reconciliationOutputs)
    .where(
      and(
        reconciliationOutputVisibilityPredicate(ctx.teamId, ctx.userId),
        eq(reconciliationOutputs.runId, seedOutput.runId),
        eq(reconciliationOutputs.outputKind, 'approval_bundle'),
        eq(reconciliationOutputs.requiresApproval, true),
        inArray(reconciliationOutputs.status, REPAIRABLE_PROJECTION_OUTPUT_STATUSES),
        sql`${reconciliationOutputs.payload} ->> 'suggestion_dedupe_key' = ${suggestionDedupeKey}`,
      ),
    )
    .orderBy(asc(reconciliationOutputs.createdAt), asc(reconciliationOutputs.id));

  const itemValues = siblingOutputs.flatMap((output) => {
    const payload = recordFromUnknown(output.payload);
    const targetKind = isProposalTargetKind(output.targetKind) ? output.targetKind : null;
    const operation = projectableOperation(output.operation);
    const itemDedupeKey = stringPayloadValue(payload, 'item_dedupe_key');
    const title = stringPayloadValue(payload, 'title');
    if (!targetKind || !operation || !itemDedupeKey || !title) return [];
    try {
      sourceRefValidationMetadata(sourceRefsFromUnknown(output.sourceRefs));
    } catch {
      return [];
    }
    return [
      {
        output,
        payload,
        targetKind,
        operation,
        itemDedupeKey,
        title,
        description: stringPayloadValue(payload, 'description'),
        proposedPayload: recordFromUnknown(payload.proposed_payload),
      },
    ];
  });
  if (itemValues.length === 0) return null;

  const firstItem = itemValues[0];
  if (!firstItem) return null;
  const repairedVisibility = projectionVisibilityForOutputs(itemValues.map(({ output }) => output));

  const existingSuggestion = existing[0];
  if (existingSuggestion) {
    await ctx.db.transaction(async (tx) => {
      const now = new Date();
      await tx
        .update(agentSuggestions)
        .set({
          visibility: repairedVisibility.visibility,
          visibilityOwnerUserId: repairedVisibility.visibilityOwnerUserId,
          visibilityUserIds: repairedVisibility.visibilityUserIds,
          updatedAt: now,
        })
        .where(
          and(
            eq(agentSuggestions.teamId, ctx.teamId),
            eq(agentSuggestions.id, existingSuggestion.id),
          ),
        );
      await upsertRepairProjectionItems(ctx, tx, {
        itemValues,
        suggestionId: existingSuggestion.id,
        now,
      });
      await writeRepairProjectionOutboxRows(ctx, tx, {
        itemValues,
        suggestionId: existingSuggestion.id,
        suggestionDedupeKey,
        repairedFromOutputId: seedOutput.id,
        now,
      });
    });
    return loadBundle(ctx, existingSuggestion.id);
  }

  const repairedBundle = await ctx.db.transaction(async (tx) => {
    const now = new Date();
    const outputIds = itemValues.map(({ output }) => output.id);
    const clusterIds = reconciliationClusterIdsFromOutputRows(
      itemValues.map(({ output }) => output),
    );
    const projectionMetadata = {
      ...recordFromUnknown(seedPayload.projection_metadata),
      reconciliation_run_id: seedOutput.runId,
      reconciliation_output_ids: outputIds,
      ...(clusterIds.length > 0 ? { reconciliation_cluster_ids: clusterIds } : {}),
      reconciliation_projection_version: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
      reconciliation_projection_repaired_at: now.toISOString(),
      reconciliation_repaired_from_output_id: seedOutput.id,
      reconciliation_source_ref_validation: seedSourceRefValidation,
    };
    const [suggestion] = await tx
      .insert(agentSuggestions)
      .values({
        teamId: ctx.teamId,
        source:
          stringPayloadValue(seedPayload, 'suggestion_source') === 'chat' ? 'chat' : 'background',
        status: 'pending',
        title:
          stringPayloadValue(seedPayload, 'suggestion_title') ??
          stringPayloadValue(seedPayload, 'title') ??
          firstItem.title,
        summary: stringPayloadValue(seedPayload, 'suggestion_summary'),
        reason: stringPayloadValue(seedPayload, 'suggestion_reason'),
        confidence:
          seedOutput.confidence === 'low' || seedOutput.confidence === 'high'
            ? seedOutput.confidence
            : 'medium',
        dedupeKey: suggestionDedupeKey,
        visibility: repairedVisibility.visibility,
        visibilityOwnerUserId: repairedVisibility.visibilityOwnerUserId,
        visibilityUserIds: repairedVisibility.visibilityUserIds,
        metadata: projectionMetadata,
        updatedAt: now,
      })
      .onConflictDoNothing()
      .returning();

    const projectedSuggestion =
      suggestion ??
      (
        await tx
          .select()
          .from(agentSuggestions)
          .where(
            and(
              eq(agentSuggestions.teamId, ctx.teamId),
              eq(agentSuggestions.dedupeKey, suggestionDedupeKey),
            ),
          )
          .limit(1)
      )[0];
    if (!projectedSuggestion) return null;

    const sourceRefs = itemValues.flatMap(({ output }) => sourceRefsFromUnknown(output.sourceRefs));
    const rawEventIds = normalizedStringSet(
      sourceRefs
        .map((ref) => ref.rawEventId)
        .filter((value): value is string => typeof value === 'string' && value.length > 0),
    );
    if (rawEventIds.length > 0) {
      await tx
        .insert(agentSuggestionEvidence)
        .values(
          rawEventIds.map((rawEventId) => ({
            suggestionId: projectedSuggestion.id,
            teamId: ctx.teamId,
            rawEventId,
            metadata: {
              projection: 'agent_suggestions',
              repaired_from_outputs: outputIds,
              ...sourceRefMetadataForRawEvent(sourceRefs, rawEventId),
            },
          })),
        )
        .onConflictDoNothing();
    }

    await upsertRepairProjectionItems(ctx, tx, {
      itemValues,
      suggestionId: projectedSuggestion.id,
      now,
    });

    await writeRepairProjectionOutboxRows(ctx, tx, {
      itemValues,
      suggestionId: projectedSuggestion.id,
      suggestionDedupeKey,
      repairedFromOutputId: seedOutput.id,
      now,
    });

    return projectedSuggestion;
  });
  if (!repairedBundle) return null;
  return loadBundle(ctx, repairedBundle.id);
}
