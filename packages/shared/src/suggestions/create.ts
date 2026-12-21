import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  documentChunks,
  documents,
  engineMaintenanceRuns,
  notifications,
  rawEvents,
  reconciliationOutputs,
  reconciliationProjectionOutbox,
  reconciliationRuns,
  teamMembers,
} from '@timeline/db';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { recordFromUnknown } from '#src/objects/row.js';
import { buildOutputDedupeKey, reconciliationDedupeKey } from '#src/reconciliation/core.js';
import { reconcileSuggestionArtifactsBestEffort } from '#src/suggestions/artifacts.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { suggestionDedupeKey } from '#src/suggestions/dedupe-key.js';
import { reconcileNewSuggestionItems } from '#src/suggestions/dedupe.js';
import {
  evidenceContentFingerprint,
  sourceRefValidationMetadata,
  suggestionEvidenceMetadata,
  validateEvidenceVisible,
} from '#src/suggestions/evidence.js';
import { missingRequiredTargetReason } from '#src/suggestions/kinds/index.js';
import {
  normalizeSuggestionItemForStorage,
  objectTypesForItems,
} from '#src/suggestions/payload-refs.js';
import {
  rawEventSupportsAudience,
  rawEventVisibilityPredicate,
} from '#src/suggestions/predicates.js';
import {
  buildApprovalProjectionContext,
  projectionOutboxActionForStatus,
  type ProjectionOutputRow,
  RECONCILIATION_APPROVAL_PLANNER_VERSION,
  RECONCILIATION_APPROVAL_POLICY_VERSION,
  RECONCILIATION_APPROVAL_PROJECTION_VERSION,
  reconciliationClusterIdsFromOutputRows,
  suggestionItemStatusForProjectedOutputStatus,
  suggestionStatusForSuppressedProjection,
  type SuppressedProjectionOutputRow,
  suppressedProjectionStatus,
  writeProjectedOutputStatusForItem,
} from '#src/suggestions/projection.js';
import { loadBundle } from '#src/suggestions/read.js';
import { refreshBundleStatus, supersedeObjectDependents } from '#src/suggestions/resolution.js';
import { ACTIONABLE_ITEM_STATUSES } from '#src/suggestions/status.js';
import type {
  CreateSuggestionInput,
  SuggestionBundle,
  SuggestionItemInput,
} from '#src/suggestions/types.js';
import { rawEventIsActive } from '#src/visibility.js';

async function notifySuggestion(
  ctx: SuggestionContext,
  row: typeof agentSuggestions.$inferSelect,
): Promise<void> {
  const recipients = new Set<string>();
  if (row.visibility === 'team') {
    const members = await ctx.db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(and(eq(teamMembers.teamId, ctx.teamId), isNull(teamMembers.removedAt)));
    for (const member of members) recipients.add(member.userId);
  } else {
    if (row.visibilityOwnerUserId) recipients.add(row.visibilityOwnerUserId);
    for (const uid of row.visibilityUserIds ?? []) recipients.add(uid);
  }
  if (recipients.size === 0) return;
  await ctx.db
    .insert(notifications)
    .values(
      Array.from(recipients).map((uid) => ({
        teamId: ctx.teamId,
        userId: uid,
        kind: 'agent_suggestion' as const,
        agentSuggestionId: row.id,
        summary: `Approval needed: ${row.title}`,
        payload: { suggestion_id: row.id },
      })),
    )
    .onConflictDoNothing();
}

export async function createOrMergeSuggestionBundle(
  ctx: SuggestionContext,
  input: CreateSuggestionInput,
): Promise<SuggestionBundle> {
  await ctx.ensureMember();
  if (input.items.length === 0) throw new Error('Suggestion requires at least one item');
  for (const item of input.items) {
    const missingTargetReason = missingRequiredTargetReason(item);
    if (missingTargetReason) throw new Error(missingTargetReason);
  }
  const visibility = input.visibility ?? 'team';
  const visibilityOwnerUserId =
    input.visibilityOwnerUserId === undefined
      ? visibility === 'team'
        ? null
        : ctx.userId
      : input.visibilityOwnerUserId;
  if (visibilityOwnerUserId) await ctx.requireTeamMember(visibilityOwnerUserId);
  for (const uid of input.visibilityUserIds ?? []) await ctx.requireTeamMember(uid);
  await validateEvidenceVisible(
    ctx,
    (input.evidence ?? []).map((ev) => ev.rawEventId),
  );
  const objectTypeByTargetId = await objectTypesForItems(ctx, input.items);
  const evidenceIds = Array.from(new Set((input.evidence ?? []).map((ev) => ev.rawEventId)));
  const evidenceIdSet = new Set(evidenceIds);
  for (const item of input.items) {
    if (item.evidenceRawEventIds?.some((rawEventId) => !evidenceIdSet.has(rawEventId))) {
      throw new Error('Suggestion item evidence must be included in bundle evidence');
    }
  }
  const normalizedItems = await Promise.all(
    input.items.map((item) => normalizeSuggestionItemForStorage(ctx, item, objectTypeByTargetId)),
  );
  const projectionContext = await buildApprovalProjectionContext(ctx, {
    source: input.source,
    dedupeKey: input.dedupeKey,
    visibility,
    visibilityOwnerUserId,
    visibilityUserIds: input.visibilityUserIds ?? null,
    evidenceIds,
  });
  const itemProjectionContexts = new Map(
    await Promise.all(
      normalizedItems.map(async (item) => {
        const itemEvidenceIds = Array.from(new Set(item.evidenceRawEventIds ?? []));
        return [
          item.dedupeKey,
          itemEvidenceIds.length > 0
            ? await buildApprovalProjectionContext(ctx, {
                source: input.source,
                dedupeKey: item.dedupeKey,
                visibility,
                visibilityOwnerUserId,
                visibilityUserIds: input.visibilityUserIds ?? null,
                evidenceIds: itemEvidenceIds,
              })
            : projectionContext,
        ] as const;
      }),
    ),
  );
  const sourceRefValidation = sourceRefValidationMetadata(projectionContext.sourceRefs);
  const incomingEvidencePackFingerprint =
    typeof input.metadata?.evidence_pack_fingerprint === 'string'
      ? input.metadata.evidence_pack_fingerprint
      : null;
  const metadata = {
    ...(input.metadata ?? {}),
    ...(input.maintenanceLease ? { maintenance_run_id: input.maintenanceLease.id } : {}),
    ...(incomingEvidencePackFingerprint ? { evidence_pack_base_dedupe_key: input.dedupeKey } : {}),
    reconciliation_projection_version: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
    reconciliation_source_ref_validation: sourceRefValidation,
  };
  const correctionDedupeKey = `${input.dedupeKey}:correction:${suggestionDedupeKey({
    title: input.title,
    summary: input.summary ?? null,
    items: normalizedItems,
    evidence: input.evidence?.map((ev) => ev.rawEventId) ?? [],
  })}`;
  const evidencePackMetrics = recordFromUnknown(input.metadata?.evidence_pack_metrics);
  const runMetrics = {
    item_count: normalizedItems.length,
    evidence_count: evidenceIds.length,
    ...(Object.keys(evidencePackMetrics).length > 0 ? { evidence_pack: evidencePackMetrics } : {}),
  };
  const result = await ctx.db.transaction(async (tx) => {
    if (input.maintenanceLease) {
      const [owned] = await tx
        .select({ id: engineMaintenanceRuns.id })
        .from(engineMaintenanceRuns)
        .where(
          and(
            eq(engineMaintenanceRuns.teamId, ctx.teamId),
            eq(engineMaintenanceRuns.id, input.maintenanceLease.id),
            eq(engineMaintenanceRuns.leaseOwner, input.maintenanceLease.token),
            sql`${engineMaintenanceRuns.leaseExpiresAt} > now()`,
          ),
        )
        .limit(1)
        .for('share');
      if (!owned) throw new Error('Maintenance lease lost before proposal persistence');
    }
    const documentMeta = recordFromUnknown(input.metadata);
    if (typeof documentMeta.document_version_id === 'string') {
      const [current] = await tx
        .select({ id: documents.id })
        .from(documents)
        .innerJoin(documentChunks, eq(documentChunks.documentId, documents.id))
        .where(
          and(
            eq(documents.teamId, ctx.teamId),
            eq(documents.id, String(documentMeta.document_id)),
            eq(documents.currentVersionId, documentMeta.document_version_id),
            eq(documentChunks.id, String(documentMeta.document_chunk_id)),
            eq(documentChunks.documentVersionId, documentMeta.document_version_id),
            eq(documents.visibility, 'team'),
            isNull(documents.deletedAt),
          ),
        )
        .limit(1)
        .for('share');
      if (!current) throw new Error('Document evidence changed before proposal persistence');
    }

    if (incomingEvidencePackFingerprint) {
      const revisionLockKey = `suggestion-pack-revision:${ctx.teamId}:${input.dedupeKey}`;
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${revisionLockKey}, 0))`);
    }
    const [existing] = await tx
      .select()
      .from(agentSuggestions)
      .where(
        and(
          eq(agentSuggestions.teamId, ctx.teamId),
          eq(agentSuggestions.dedupeKey, input.dedupeKey),
        ),
      )
      .limit(1);
    const packRevisionCandidates = incomingEvidencePackFingerprint
      ? await tx
          .select()
          .from(agentSuggestions)
          .where(
            and(
              eq(agentSuggestions.teamId, ctx.teamId),
              or(
                eq(agentSuggestions.dedupeKey, input.dedupeKey),
                sql`${agentSuggestions.metadata} ->> 'evidence_pack_base_dedupe_key' = ${input.dedupeKey}`,
              ),
            ),
          )
      : [];
    const matchingActivePackSuggestion = packRevisionCandidates.find((candidate) => {
      const fingerprint = recordFromUnknown(candidate.metadata).evidence_pack_fingerprint;
      return (
        fingerprint === incomingEvidencePackFingerprint &&
        (candidate.status === 'pending' || candidate.status === 'partially_resolved')
      );
    });
    if (matchingActivePackSuggestion) {
      return { row: matchingActivePackSuggestion, changed: false, supersededItems: [] };
    }
    const actionableChangedPackSuggestions = packRevisionCandidates.filter((candidate) => {
      const fingerprint = recordFromUnknown(candidate.metadata).evidence_pack_fingerprint;
      return (
        typeof fingerprint === 'string' &&
        fingerprint !== incomingEvidencePackFingerprint &&
        (candidate.status === 'pending' || candidate.status === 'partially_resolved')
      );
    });
    const actionableChangedPackSuggestionIds = actionableChangedPackSuggestions.map(
      (candidate) => candidate.id,
    );
    const actionableChangedPackItemIds =
      actionableChangedPackSuggestionIds.length > 0
        ? (
            await tx
              .select()
              .from(agentSuggestionItems)
              .where(
                and(
                  inArray(agentSuggestionItems.suggestionId, actionableChangedPackSuggestionIds),
                  inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
                ),
              )
          )
            .filter((item) => normalizedItems.some((next) => revisesItem(item, next)))
            .map((item) => item.id)
        : [];
    const evidencePackChanged = actionableChangedPackSuggestions.length > 0;
    if (existing?.status === 'superseded' && !evidencePackChanged) {
      const existingItems = await tx
        .select({ dedupeKey: agentSuggestionItems.dedupeKey })
        .from(agentSuggestionItems)
        .where(eq(agentSuggestionItems.suggestionId, existing.id));
      const existingItemDedupeKeys = new Set(existingItems.map((item) => item.dedupeKey));
      if (input.items.every((item) => existingItemDedupeKeys.has(item.dedupeKey))) {
        return { row: existing, changed: false, supersededItems: [] };
      }
    }
    const dedupeKey =
      evidencePackChanged && incomingEvidencePackFingerprint
        ? `${input.dedupeKey}:evidence:${incomingEvidencePackFingerprint}:${suggestionDedupeKey(
            actionableChangedPackSuggestions.map((candidate) => candidate.id).sort(),
          )}`
        : existing &&
            (existing.status === 'accepted' ||
              existing.status === 'rejected' ||
              existing.status === 'superseded')
          ? correctionDedupeKey
          : input.dedupeKey;
    const evidenceVersionRows =
      evidenceIds.length > 0
        ? await tx
            .select({
              id: rawEvents.id,
              contentText: rawEvents.contentText,
              occurredAt: rawEvents.occurredAt,
              authorUserId: rawEvents.authorUserId,
              visibility: rawEvents.visibility,
              visibilityOwnerUserId: rawEvents.visibilityOwnerUserId,
              visibilityUserIds: rawEvents.visibilityUserIds,
            })
            .from(rawEvents)
            .where(
              and(
                inArray(rawEvents.id, evidenceIds),
                rawEventVisibilityPredicate(ctx.teamId, ctx.userId),
                rawEventIsActive(),
              ),
            )
            .for('update')
        : [];
    if (evidenceVersionRows.length !== evidenceIds.length) {
      throw new Error('Suggestion evidence changed while the proposal was being generated');
    }
    if (
      incomingEvidencePackFingerprint &&
      evidenceVersionRows.some(
        (event) =>
          !rawEventSupportsAudience(event, {
            visibility,
            visibilityOwnerUserId,
            visibilityUserIds: input.visibilityUserIds ?? null,
          }),
      )
    ) {
      throw new Error('Suggestion evidence no longer supports the proposal audience');
    }
    const evidenceFingerprintsById = Object.fromEntries(
      evidenceVersionRows.map((event) => {
        const currentFingerprint = evidenceContentFingerprint(event);
        const suppliedEvidence = input.evidence?.find(
          (candidate) => candidate.rawEventId === event.id,
        );
        const snapshotFingerprint = recordFromUnknown(
          suppliedEvidence?.metadata,
        ).evidence_content_fingerprint;
        if (typeof snapshotFingerprint === 'string' && snapshotFingerprint !== currentFingerprint) {
          throw new Error('Suggestion evidence changed while the proposal was being generated');
        }
        return [
          event.id,
          typeof snapshotFingerprint === 'string' ? snapshotFingerprint : currentFingerprint,
        ];
      }),
    );
    const lockedPredecessorItems =
      actionableChangedPackItemIds.length > 0
        ? await tx
            .select({ id: agentSuggestionItems.id })
            .from(agentSuggestionItems)
            .where(
              and(
                inArray(agentSuggestionItems.id, actionableChangedPackItemIds),
                inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
              ),
            )
            .for('update')
        : [];
    if (lockedPredecessorItems.length !== actionableChangedPackItemIds.length) {
      throw new Error('Suggestion evidence revision changed concurrently; retry');
    }

    const [run] = await tx
      .insert(reconciliationRuns)
      .values({
        teamId: ctx.teamId,
        trigger:
          input.reconciliationTrigger ?? (evidenceIds.length > 0 ? 'raw_event' : 'manual_repair'),
        scope: 'approval_projection',
        status: 'completed',
        inputFingerprint: reconciliationDedupeKey('approval-projection-run', {
          teamId: ctx.teamId,
          dedupeKey,
          itemDedupeKeys: normalizedItems.map((item) => item.dedupeKey).sort(),
          sourceRefs: projectionContext.sourceRefs,
          evidencePackFingerprint: incomingEvidencePackFingerprint,
        }),
        engineVersion: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
        completedAt: new Date(),
        metrics: runMetrics,
      })
      .onConflictDoUpdate({
        target: [
          reconciliationRuns.teamId,
          reconciliationRuns.inputFingerprint,
          reconciliationRuns.engineVersion,
        ],
        set: {
          status: 'completed',
          completedAt: new Date(),
          metrics: runMetrics,
        },
      })
      .returning();
    if (!run) throw new Error('Failed to create reconciliation run');

    const outputRows: ProjectionOutputRow[] = [];
    const suppressedOutputRows: SuppressedProjectionOutputRow[] = [];
    for (const item of normalizedItems) {
      const itemProjectionContext = itemProjectionContexts.get(item.dedupeKey) ?? projectionContext;
      const itemProjectionOutputEnvelope = {
        sourceRefs: itemProjectionContext.sourceRefs,
        sourcePayloadRefs: itemProjectionContext.sourcePayloadRefs,
        visibility: itemProjectionContext.visibility.visibility,
        visibilityOwnerUserId: itemProjectionContext.visibility.visibilityOwnerUserId,
        visibilityUserIds: itemProjectionContext.visibility.visibilityUserIds,
        visibilityFloor: itemProjectionContext.visibility.visibility,
        visibilityFloorOwnerUserId: itemProjectionContext.visibility.visibilityOwnerUserId,
        visibilityFloorUserIds: itemProjectionContext.visibility.visibilityUserIds,
      };
      const outputPayload = {
        projection: 'agent_suggestions',
        suggestion_dedupe_key: dedupeKey,
        suggestion_source: input.source,
        suggestion_title: input.title,
        suggestion_summary: input.summary ?? null,
        suggestion_reason: input.reason ?? null,
        projection_metadata: metadata,
        item_dedupe_key: item.dedupeKey,
        title: item.title,
        description: item.description ?? null,
        proposed_payload: item.proposedPayload,
      };
      const outputDedupeKey = buildOutputDedupeKey({
        teamId: ctx.teamId,
        clusterId: null,
        targetKind: item.targetKind,
        operation: item.operation,
        targetId: item.targetId ?? null,
        // A correction rerun over an unchanged pack keeps the original identity, so a
        // rejected item stays rejected; only a pack revision re-offers it.
        targetIdentity: incomingEvidencePackFingerprint
          ? `${item.dedupeKey}:evidence:${incomingEvidencePackFingerprint}:revision:${evidencePackChanged ? dedupeKey : input.dedupeKey}`
          : item.dedupeKey,
        sourceRefs: itemProjectionContext.sourceRefs,
        authorityPolicyVersion: RECONCILIATION_APPROVAL_POLICY_VERSION,
        plannerVersion: RECONCILIATION_APPROVAL_PLANNER_VERSION,
      });
      const [output] = await tx
        .insert(reconciliationOutputs)
        .values({
          teamId: ctx.teamId,
          runId: run.id,
          outputKind: 'approval_bundle',
          targetKind: item.targetKind,
          operation: item.operation,
          targetId: item.targetId ?? null,
          payload: outputPayload,
          authorityDecision: {
            decision: 'requires_approval',
            reason: 'timeline_owned_projection',
            policy_version: RECONCILIATION_APPROVAL_POLICY_VERSION,
          },
          confidence: input.confidence ?? 'medium',
          requiresApproval: true,
          ...itemProjectionOutputEnvelope,
          dedupeKey: outputDedupeKey,
          status: 'approval_created',
        })
        .onConflictDoUpdate({
          target: [reconciliationOutputs.teamId, reconciliationOutputs.dedupeKey],
          set: {
            runId: run.id,
            payload: outputPayload,
            authorityDecision: {
              decision: 'requires_approval',
              reason: 'timeline_owned_projection',
              policy_version: RECONCILIATION_APPROVAL_POLICY_VERSION,
            },
            confidence: input.confidence ?? 'medium',
            ...itemProjectionOutputEnvelope,
            updatedAt: new Date(),
          },
          setWhere: sql`${reconciliationOutputs.status} NOT IN ('applied', 'rejected', 'superseded')`,
        })
        .returning({
          id: reconciliationOutputs.id,
          clusterId: reconciliationOutputs.clusterId,
        });
      if (output) {
        outputRows.push({
          id: output.id,
          itemDedupeKey: item.dedupeKey,
          clusterId: output.clusterId,
        });
        continue;
      }
      const [existingOutput] = await tx
        .select({
          id: reconciliationOutputs.id,
          status: reconciliationOutputs.status,
          clusterId: reconciliationOutputs.clusterId,
        })
        .from(reconciliationOutputs)
        .where(
          and(
            eq(reconciliationOutputs.teamId, ctx.teamId),
            eq(reconciliationOutputs.dedupeKey, outputDedupeKey),
          ),
        )
        .limit(1);
      if (!existingOutput) throw new Error('Failed to create reconciliation output');
      const suppressedStatus = suppressedProjectionStatus(existingOutput.status);
      if (suppressedStatus) {
        suppressedOutputRows.push({
          id: existingOutput.id,
          itemDedupeKey: item.dedupeKey,
          clusterId: existingOutput.clusterId,
          status: suppressedStatus,
        });
        continue;
      }
      outputRows.push({
        id: existingOutput.id,
        itemDedupeKey: item.dedupeKey,
        clusterId: existingOutput.clusterId,
      });
    }
    const outputIdByItemDedupeKey = new Map(
      outputRows.map((row) => [row.itemDedupeKey, row.id] as const),
    );
    const outputRowByItemDedupeKey = new Map(
      outputRows.map((row) => [row.itemDedupeKey, row] as const),
    );
    const activeItems = normalizedItems.filter((item) =>
      outputIdByItemDedupeKey.has(item.dedupeKey),
    );
    const clusterIds = reconciliationClusterIdsFromOutputRows(outputRows);
    const projectionMetadata = {
      ...metadata,
      reconciliation_run_id: run.id,
      reconciliation_output_ids: outputRows.map((row) => row.id),
      ...(clusterIds.length > 0 ? { reconciliation_cluster_ids: clusterIds } : {}),
    };
    const suggestionValues = {
      teamId: ctx.teamId,
      source: input.source,
      title: input.title,
      summary: input.summary ?? null,
      reason: input.reason ?? null,
      confidence: input.confidence ?? 'medium',
      dedupeKey,
      visibility: projectionContext.visibility.visibility,
      visibilityOwnerUserId: projectionContext.visibility.visibilityOwnerUserId,
      visibilityUserIds: projectionContext.visibility.visibilityUserIds,
      metadata: projectionMetadata,
    };
    if (activeItems.length === 0 && suppressedOutputRows.length > 0) {
      // Suppression replays an existing review outcome; it is not a new user decision.
      const now = new Date();
      const suppressedStatus = suggestionStatusForSuppressedProjection(suppressedOutputRows);
      const suppressedMetadata = {
        ...projectionMetadata,
        reconciliation_output_ids: suppressedOutputRows.map((row) => row.id),
        ...(reconciliationClusterIdsFromOutputRows(suppressedOutputRows).length > 0
          ? {
              reconciliation_cluster_ids:
                reconciliationClusterIdsFromOutputRows(suppressedOutputRows),
            }
          : {}),
        reconciliation_projection_suppressed: true,
      };
      const [existingSuppressedSuggestion] = await tx
        .select()
        .from(agentSuggestions)
        .where(
          and(eq(agentSuggestions.teamId, ctx.teamId), eq(agentSuggestions.dedupeKey, dedupeKey)),
        )
        .limit(1);
      const [suppressedSuggestion] = existingSuppressedSuggestion
        ? await tx
            .update(agentSuggestions)
            .set({
              status: suppressedStatus,
              visibility: suggestionValues.visibility,
              visibilityOwnerUserId: suggestionValues.visibilityOwnerUserId,
              visibilityUserIds: suggestionValues.visibilityUserIds,
              resolvedAt: existingSuppressedSuggestion.resolvedAt ?? now,
              resolvedByUserId: existingSuppressedSuggestion.resolvedByUserId,
              metadata: sql`${agentSuggestions.metadata} || ${JSON.stringify(suppressedMetadata)}::jsonb`,
              updatedAt: now,
            })
            .where(eq(agentSuggestions.id, existingSuppressedSuggestion.id))
            .returning()
        : await tx
            .insert(agentSuggestions)
            .values({
              ...suggestionValues,
              status: suppressedStatus,
              resolvedAt: now,
              resolvedByUserId: null,
              metadata: suppressedMetadata,
            })
            .onConflictDoNothing()
            .returning();
      const resolvedSuggestion = suppressedSuggestion;
      if (!resolvedSuggestion) throw new Error('Failed to suppress terminal approval output');

      if (input.evidence?.length) {
        await tx
          .insert(agentSuggestionEvidence)
          .values(
            input.evidence.map((ev) => ({
              suggestionId: resolvedSuggestion.id,
              teamId: ctx.teamId,
              rawEventId: ev.rawEventId,
              quote: ev.quote ?? null,
              metadata: suggestionEvidenceMetadata(
                {
                  ...(ev.metadata ?? {}),
                  ...(incomingEvidencePackFingerprint && evidenceFingerprintsById[ev.rawEventId]
                    ? {
                        evidence_content_fingerprint: evidenceFingerprintsById[ev.rawEventId],
                      }
                    : {}),
                },
                projectionContext.sourceRefs,
                ev.rawEventId,
              ),
            })),
          )
          .onConflictDoNothing();
      }

      await tx
        .insert(agentSuggestionItems)
        .values(
          normalizedItems.map((item) => {
            const suppressedOutput = suppressedOutputRows.find(
              (output) => output.itemDedupeKey === item.dedupeKey,
            );
            const itemStatus = suppressedOutput
              ? suggestionItemStatusForProjectedOutputStatus(suppressedOutput.status)
              : 'superseded';
            return {
              suggestionId: resolvedSuggestion.id,
              teamId: ctx.teamId,
              status: itemStatus,
              operation: item.operation,
              targetKind: item.targetKind,
              targetId: item.targetId ?? null,
              title: item.title,
              description: item.description ?? null,
              dedupeKey: item.dedupeKey,
              proposedPayload: item.proposedPayload,
              resolvedAt: now,
              resolvedByUserId: null,
              metadata: {
                ...(item.evidenceRawEventIds
                  ? {
                      evidence_raw_event_ids: item.evidenceRawEventIds,
                      evidence_content_fingerprints: Object.fromEntries(
                        item.evidenceRawEventIds.flatMap((id) =>
                          evidenceFingerprintsById[id] ? [[id, evidenceFingerprintsById[id]]] : [],
                        ),
                      ),
                    }
                  : {}),
                reconciliation_run_id: run.id,
                reconciliation_output_id: suppressedOutput?.id ?? null,
                ...(suppressedOutput?.clusterId
                  ? { reconciliation_cluster_id: suppressedOutput.clusterId }
                  : {}),
                reconciliation_projection_version: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
                reconciliation_projection_suppressed: true,
              },
            };
          }),
        )
        .onConflictDoUpdate({
          target: [agentSuggestionItems.suggestionId, agentSuggestionItems.dedupeKey],
          set: {
            status: sql`excluded.status`,
            resolvedAt: sql`COALESCE(${agentSuggestionItems.resolvedAt}, excluded.resolved_at)`,
            resolvedByUserId: sql`COALESCE(${agentSuggestionItems.resolvedByUserId}, excluded.resolved_by_user_id)`,
            metadata: sql`${agentSuggestionItems.metadata} || excluded.metadata`,
            updatedAt: now,
          },
        });

      const projectedItems = await tx
        .select({ id: agentSuggestionItems.id, dedupeKey: agentSuggestionItems.dedupeKey })
        .from(agentSuggestionItems)
        .where(eq(agentSuggestionItems.suggestionId, resolvedSuggestion.id));
      const itemIdByDedupeKey = new Map(
        projectedItems.map((item) => [item.dedupeKey, item.id] as const),
      );
      await tx
        .insert(reconciliationProjectionOutbox)
        .values(
          suppressedOutputRows.map((output) => ({
            teamId: ctx.teamId,
            outputId: output.id,
            suggestionId: resolvedSuggestion.id,
            suggestionItemId: itemIdByDedupeKey.get(output.itemDedupeKey) ?? null,
            action: projectionOutboxActionForStatus(output.status),
            status: 'processed' as const,
            payload: {
              projection: 'agent_suggestions',
              projection_status: output.status,
              suggestion_item_status: suggestionItemStatusForProjectedOutputStatus(output.status),
              replay_suppressed: true,
            },
            dedupeKey: reconciliationDedupeKey('approval-projection-outbox', {
              teamId: ctx.teamId,
              outputId: output.id,
              suggestionId: resolvedSuggestion.id,
              suggestionItemId: itemIdByDedupeKey.get(output.itemDedupeKey) ?? null,
              action: projectionOutboxActionForStatus(output.status),
              status: output.status,
              replaySuppressed: true,
            }),
            processedAt: now,
            updatedAt: now,
          })),
        )
        .onConflictDoNothing();

      return { row: resolvedSuggestion, changed: false, supersededItems: [] };
    }
    // A bundle held for unverified grounding is released only by a revision
    // that carries a clean verdict and re-checked every pending item.
    const groundingHoldLifted =
      recordFromUnknown(suggestionValues.metadata).grounding_verified === true
        ? sql`NOT EXISTS (
                SELECT 1 FROM ${agentSuggestionItems}
                WHERE ${agentSuggestionItems.suggestionId} = ${agentSuggestions.id}
                  AND ${agentSuggestionItems.status} = 'pending'
                  AND ${
                    activeItems.length
                      ? sql`${agentSuggestionItems.dedupeKey} NOT IN (${sql.join(
                          activeItems.map((item) => sql`${item.dedupeKey}`),
                          sql`, `,
                        )})`
                      : sql`TRUE`
                  }
              )`
        : sql`FALSE`;
    const insertSuggestion = async (candidateDedupeKey: string) => {
      const [row] = await tx
        .insert(agentSuggestions)
        .values({
          ...suggestionValues,
          dedupeKey: candidateDedupeKey,
        })
        .onConflictDoUpdate({
          target: [agentSuggestions.teamId, agentSuggestions.dedupeKey],
          set: {
            title: input.title,
            summary: input.summary ?? null,
            // While a hold remains, a revision without its own grounding
            // note keeps the note that tells the reviewer what was left out.
            reason: Object.hasOwn(
              recordFromUnknown(suggestionValues.metadata),
              'unverified_grounding',
            )
              ? (input.reason ?? null)
              : sql`CASE WHEN ${agentSuggestions.metadata} ? 'unverified_grounding' AND NOT ${groundingHoldLifted} THEN ${agentSuggestions.reason} ELSE ${input.reason ?? null}::text END`,
            // A retained hold also keeps confidence low, so consumers that
            // predate the marker cannot auto-apply the bundle either.
            confidence: sql`CASE WHEN ${agentSuggestions.metadata} ? 'unverified_grounding' AND NOT ${groundingHoldLifted} THEN 'low' ELSE ${input.confidence ?? 'medium'} END`,
            visibility: suggestionValues.visibility,
            visibilityOwnerUserId: suggestionValues.visibilityOwnerUserId,
            visibilityUserIds: suggestionValues.visibilityUserIds,
            // Only an explicit clean grounding verdict that re-checked every
            // pending item lifts an earlier hold; see groundingHoldLifted.
            metadata: sql`(CASE WHEN ${groundingHoldLifted} THEN ${agentSuggestions.metadata} - 'unverified_grounding' ELSE ${agentSuggestions.metadata} END - 'grounding_verified') || ${JSON.stringify(suggestionValues.metadata)}::jsonb`,
            updatedAt: new Date(),
          },
          setWhere: sql`${agentSuggestions.status} NOT IN ('accepted', 'rejected', 'superseded')`,
        })
        .returning();
      return row;
    };

    let inserted = await insertSuggestion(dedupeKey);
    if (!inserted && dedupeKey === input.dedupeKey) {
      inserted = await insertSuggestion(correctionDedupeKey);
    }
    if (!inserted) {
      const [resolvedDuplicate] = await tx
        .select()
        .from(agentSuggestions)
        .where(
          and(eq(agentSuggestions.teamId, ctx.teamId), eq(agentSuggestions.dedupeKey, dedupeKey)),
        )
        .limit(1);
      if (resolvedDuplicate?.status === 'accepted') {
        return { row: resolvedDuplicate, changed: false, supersededItems: [] };
      }
      if (resolvedDuplicate?.status === 'superseded') {
        return { row: resolvedDuplicate, changed: false, supersededItems: [] };
      }
      if (resolvedDuplicate?.status === 'rejected') {
        for (let attempt = 1; attempt <= 10; attempt += 1) {
          const reofferDedupeKey = `${dedupeKey}:reoffer:${attempt}`;
          inserted = await insertSuggestion(reofferDedupeKey);
          if (inserted) break;

          const [reofferDuplicate] = await tx
            .select()
            .from(agentSuggestions)
            .where(
              and(
                eq(agentSuggestions.teamId, ctx.teamId),
                eq(agentSuggestions.dedupeKey, reofferDedupeKey),
              ),
            )
            .limit(1);
          if (reofferDuplicate?.status === 'accepted') {
            return { row: reofferDuplicate, changed: false, supersededItems: [] };
          }
          if (reofferDuplicate?.status !== 'rejected') break;
        }
      }
    }
    if (!inserted) {
      throw new Error('Failed to create suggestion');
    }

    if (input.evidence?.length) {
      await tx
        .insert(agentSuggestionEvidence)
        .values(
          input.evidence.map((ev) => ({
            suggestionId: inserted.id,
            teamId: ctx.teamId,
            rawEventId: ev.rawEventId,
            quote: ev.quote ?? null,
            metadata: suggestionEvidenceMetadata(
              {
                ...(ev.metadata ?? {}),
                ...(incomingEvidencePackFingerprint && evidenceFingerprintsById[ev.rawEventId]
                  ? {
                      evidence_content_fingerprint: evidenceFingerprintsById[ev.rawEventId],
                    }
                  : {}),
              },
              projectionContext.sourceRefs,
              ev.rawEventId,
            ),
          })),
        )
        .onConflictDoNothing();
    }

    await tx
      .insert(agentSuggestionItems)
      .values(
        activeItems.map((item) => {
          return {
            suggestionId: inserted.id,
            teamId: ctx.teamId,
            status: 'pending' as const,
            operation: item.operation,
            targetKind: item.targetKind,
            targetId: item.targetId ?? null,
            title: item.title,
            description: item.description ?? null,
            dedupeKey: item.dedupeKey,
            proposedPayload: item.proposedPayload,
            metadata: {
              ...(item.evidenceRawEventIds
                ? {
                    evidence_raw_event_ids: item.evidenceRawEventIds,
                    evidence_content_fingerprints: Object.fromEntries(
                      item.evidenceRawEventIds.flatMap((id) =>
                        evidenceFingerprintsById[id] ? [[id, evidenceFingerprintsById[id]]] : [],
                      ),
                    ),
                  }
                : {}),
              ...(item.relationshipEvidence
                ? { relationship_evidence: item.relationshipEvidence }
                : {}),
              ...(item.taskFieldEvidence ? { task_field_evidence: item.taskFieldEvidence } : {}),
              ...(item.plannedDateEvidence
                ? { planned_date_evidence: item.plannedDateEvidence }
                : {}),
              reconciliation_run_id: run.id,
              reconciliation_output_id: outputIdByItemDedupeKey.get(item.dedupeKey) ?? null,
              ...(outputRowByItemDedupeKey.get(item.dedupeKey)?.clusterId
                ? {
                    reconciliation_cluster_id: outputRowByItemDedupeKey.get(item.dedupeKey)
                      ?.clusterId,
                  }
                : {}),
              reconciliation_projection_version: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
            },
          };
        }),
      )
      .onConflictDoUpdate({
        target: [agentSuggestionItems.suggestionId, agentSuggestionItems.dedupeKey],
        set: {
          title: sql`CASE WHEN ${agentSuggestionItems.status} = 'pending' AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.title ELSE ${agentSuggestionItems.title} END`,
          description: sql`CASE WHEN ${agentSuggestionItems.status} = 'pending' AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.description ELSE ${agentSuggestionItems.description} END`,
          targetId: sql`CASE WHEN ${agentSuggestionItems.status} = 'pending' AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.target_id ELSE ${agentSuggestionItems.targetId} END`,
          proposedPayload: sql`CASE WHEN ${agentSuggestionItems.status} = 'pending' AND NOT (${agentSuggestionItems.metadata} ? 'proposal_edited_by_user_id') THEN excluded.proposed_payload ELSE ${agentSuggestionItems.proposedPayload} END`,
          metadata: sql`CASE WHEN ${agentSuggestionItems.status} = 'pending' THEN ${agentSuggestionItems.metadata} || excluded.metadata ELSE ${agentSuggestionItems.metadata} END`,
          updatedAt: new Date(),
        },
      });

    const projectedItems = await tx
      .select({ id: agentSuggestionItems.id, dedupeKey: agentSuggestionItems.dedupeKey })
      .from(agentSuggestionItems)
      .where(
        and(
          eq(agentSuggestionItems.suggestionId, inserted.id),
          inArray(
            agentSuggestionItems.dedupeKey,
            activeItems.map((item) => item.dedupeKey),
          ),
        ),
      );
    const itemIdByDedupeKey = new Map(
      projectedItems.map((item) => [item.dedupeKey, item.id] as const),
    );
    const now = new Date();
    await tx
      .insert(reconciliationProjectionOutbox)
      .values(
        outputRows.map((output) => ({
          teamId: ctx.teamId,
          outputId: output.id,
          suggestionId: inserted.id,
          suggestionItemId: itemIdByDedupeKey.get(output.itemDedupeKey) ?? null,
          action: 'create_projection' as const,
          status: 'processed' as const,
          payload: {
            projection: 'agent_suggestions',
            projection_version: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
            suggestion_dedupe_key: dedupeKey,
            item_dedupe_key: output.itemDedupeKey,
          },
          dedupeKey: reconciliationDedupeKey('approval-projection-outbox', {
            teamId: ctx.teamId,
            outputId: output.id,
            suggestionId: inserted.id,
            suggestionItemId: itemIdByDedupeKey.get(output.itemDedupeKey) ?? null,
            action: 'create_projection',
            projectionVersion: RECONCILIATION_APPROVAL_PROJECTION_VERSION,
          }),
          processedAt: now,
          updatedAt: now,
        })),
      )
      .onConflictDoNothing();

    const supersededItems =
      actionableChangedPackItemIds.length > 0
        ? await tx
            .update(agentSuggestionItems)
            .set({
              status: 'superseded',
              supersededByItemId: null,
              supersededReason: 'The selected source evidence changed.',
              resolvedAt: now,
              resolvedByUserId: null,
              updatedAt: now,
              failureReason: null,
            })
            .where(
              and(
                inArray(agentSuggestionItems.id, actionableChangedPackItemIds),
                inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
              ),
            )
            .returning()
        : [];
    if (supersededItems.length !== actionableChangedPackItemIds.length) {
      throw new Error('Suggestion evidence revision changed concurrently; retry');
    }
    for (const supersededItem of supersededItems) {
      await writeProjectedOutputStatusForItem(
        ctx,
        tx,
        supersededItem,
        'superseded',
        {
          projection_superseded_reason: 'The selected source evidence changed.',
          superseded_by_item_id: null,
        },
        'superseded',
      );
    }
    for (const suggestionId of new Set(supersededItems.map((item) => item.suggestionId))) {
      await refreshBundleStatus(ctx, suggestionId, undefined, tx);
    }

    return { row: inserted, changed: true, supersededItems };
  });
  for (const supersededItem of result.supersededItems) {
    await supersedeObjectDependents(ctx, supersededItem);
  }
  if (result.changed) {
    await reconcileNewSuggestionItems(ctx, result.row.id);
    await notifySuggestion(ctx, result.row);
  }
  const loaded = await loadBundle(ctx, result.row.id);
  if (!loaded) throw new Error('Suggestion was not visible after creation');
  if (result.changed) await reconcileSuggestionArtifactsBestEffort(ctx, loaded);
  return loaded;
}

/**
 * Whether a revision restates an earlier pending item. A conversation bundle is keyed by
 * its title, and a later review does not repeat pending work, so an item the revision
 * does not mention stays pending instead of being withdrawn.
 */
function revisesItem(
  earlier: Pick<
    typeof agentSuggestionItems.$inferSelect,
    'dedupeKey' | 'targetKind' | 'targetId' | 'title' | 'proposedPayload'
  >,
  next: SuggestionItemInput,
): boolean {
  if (earlier.dedupeKey === next.dedupeKey) return true;
  if (earlier.targetKind !== next.targetKind) return false;
  if (earlier.targetId || next.targetId) return earlier.targetId === next.targetId;
  return itemName(earlier) === itemName(next);
}

function itemName(item: { title: string; proposedPayload?: unknown }): string {
  const { canonicalName } = recordFromUnknown(item.proposedPayload);
  return (typeof canonicalName === 'string' ? canonicalName : item.title).trim().toLowerCase();
}
