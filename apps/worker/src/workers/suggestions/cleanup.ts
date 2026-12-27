import {
  agentSuggestionItems,
  agentSuggestions,
  type Db,
  entities,
  entityRelationships,
  objectNotes,
  rawEvents,
  reconciliationOutputs,
} from '@timeline/db';
import { extract, getEnv, integrations, queue, suggestions, withTeam } from '@timeline/shared';
import { isBillingAdmissionError, setModelCallEventSource } from '@timeline/shared/billing';
import {
  activeWorkspaceCondition,
  isInactiveWorkspaceError,
  principalIsActive,
} from '@timeline/shared/platform-admin/runtime';
import { UnrecoverableError } from 'bullmq';
import { and, count, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import {
  type CleanupObjectRow,
  type EntityType,
  log,
  makeModelVersion,
  PSEUDO_USER,
  recordFromUnknown,
  suggestionModelId,
  usableRawEventIds,
} from '#src/workers/suggestions/common.js';
import type { SuggestionDeps, SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { runSuggestionExtraction } from '#src/workers/suggestions/extraction.js';
import {
  CLEANUP_MERGE_TYPES,
  cleanupCompatible,
  hardIdentityMatch,
  isProviderManagedObject,
  normalizeCleanupName,
  objectPairKey,
  objectScopedMergeCandidates,
  providerRelatedMatch,
} from '#src/workers/suggestions/object-identity.js';
import {
  createdPersonRelationshipKey,
  relatedRelationshipKey,
  relationshipDedupeContextForTeam,
  relationshipPayload,
} from '#src/workers/suggestions/relationships.js';
import {
  repairConnectedWorkRelationshipCandidates,
  repairPersonCandidates,
  repairRelationshipCandidates,
  supportedRepairRelationships,
} from '#src/workers/suggestions/repair-evidence.js';
import { objectRepairSource } from '#src/workers/suggestions/sources/repair.js';

function pickCleanupSurvivor(rows: CleanupObjectRow[]): CleanupObjectRow {
  const [survivor] = rows
    .slice()
    .sort(
      (a, b) =>
        (Array.isArray(b.aliases) ? b.aliases.length : 0) -
          (Array.isArray(a.aliases) ? a.aliases.length : 0) ||
        b.canonicalName.length - a.canonicalName.length ||
        b.updatedAt.getTime() - a.updatedAt.getTime() ||
        a.id.localeCompare(b.id),
    );
  if (!survivor) throw new Error('cleanup survivor requires at least one object');
  return survivor;
}

async function rejectedApprovalOutputExists(
  db: Db,
  teamId: string,
  dedupeKey: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: reconciliationOutputs.id })
    .from(reconciliationOutputs)
    .where(
      and(
        eq(reconciliationOutputs.teamId, teamId),
        eq(reconciliationOutputs.outputKind, 'approval_bundle'),
        eq(reconciliationOutputs.status, 'rejected'),
        or(
          sql`${reconciliationOutputs.payload} ->> 'suggestion_dedupe_key' = ${dedupeKey}`,
          sql`${reconciliationOutputs.payload} ->> 'item_dedupe_key' = ${dedupeKey}`,
        ),
      ),
    )
    .limit(1);
  if (rows.length > 0) return true;

  const legacyRows = await db
    .select({ id: agentSuggestions.id })
    .from(agentSuggestions)
    .where(
      and(
        eq(agentSuggestions.teamId, teamId),
        eq(agentSuggestions.dedupeKey, dedupeKey),
        eq(agentSuggestions.status, 'rejected'),
      ),
    )
    .limit(1);
  return legacyRows.length > 0;
}

/**
 * Decides which records this batch may skip model review for: those unchanged since
 * the returned time, or none when it is null. The run keeps the answer for its later
 * batches, and a completed run whose review version held throughout becomes the next
 * run's starting point.
 */
async function reviewBaseline(
  deps: SuggestionDeps,
  maintenance: ReturnType<typeof withTeam>['engineMaintenance'],
  run: { cursor: string | null; metadata: unknown },
  manual: boolean,
): Promise<{ since: Date | null; metadata: Record<string, unknown> }> {
  const version = deps.models.available()
    ? `${makeModelVersion(suggestionModelId(deps.models, 'cleanup'))}|${suggestions.IDENTITY_POLICY_VERSION}`
    : null;
  const stored = recordFromUnknown(run.metadata);
  let since: Date | null = null;
  let reviewVersion = version;
  if (run.cursor === null) {
    since = version && !manual ? await maintenance.reviewedSince(version) : null;
  } else if (!version || stored.reviewVersion !== version) {
    // Earlier batches were reviewed differently, so the next run must review everything.
    reviewVersion = null;
  } else if (!manual && typeof stored.reviewedSince === 'string') {
    since = new Date(stored.reviewedSince);
  }
  return { since, metadata: { reviewVersion, reviewedSince: since?.toISOString() ?? null } };
}

export async function processObjectCleanupJob(
  deps: SuggestionDeps,
  data: queue.SuggestionObjectCleanupJobData,
  state: SuggestionJobState,
): Promise<void> {
  // No event causes these calls; the label keeps them apart from per-event work.
  setModelCallEventSource({ source: 'object_cleanup' });
  const teamIds = queue.isGlobalTickId(data.teamId)
    ? (
        await deps.db
          .selectDistinct({ teamId: entities.teamId })
          .from(entities)
          .where(
            and(
              activeWorkspaceCondition(entities.teamId),
              isNull(entities.archivedAt),
              isNull(entities.mergedIntoId),
            ),
          )
      ).map((row) => row.teamId)
    : [data.teamId];
  if (queue.isGlobalTickId(data.teamId) && state.dispatchGlobalCleanup) {
    const { enqueue } = deps.queue;
    const jobIdSuffix = new Date().toISOString().slice(0, 10);
    const pendingWorkspaces = await deps.db
      .selectDistinct({ teamId: agentSuggestionItems.teamId })
      .from(agentSuggestionItems)
      .innerJoin(
        agentSuggestions,
        and(
          eq(agentSuggestions.id, agentSuggestionItems.suggestionId),
          eq(agentSuggestions.teamId, agentSuggestionItems.teamId),
        ),
      )
      .where(
        and(
          activeWorkspaceCondition(agentSuggestionItems.teamId),
          eq(agentSuggestions.visibility, 'team'),
          eq(agentSuggestions.source, 'background'),
          eq(agentSuggestionItems.status, 'pending'),
          isNull(agentSuggestionItems.resolvedAt),
        ),
      );

    // Recover missed policy-change jobs even when there is no record to clean up
    // or the workspace has paused billable processing.
    for (const { teamId } of pendingWorkspaces)
      await enqueue({ scope: 'record_maintenance', teamId }, { jobIdSuffix });
    for (const teamId of teamIds)
      await enqueue({ scope: 'object_cleanup', teamId, triggeredBy: 'daily' }, { jobIdSuffix });
    return;
  }
  for (const teamId of teamIds) {
    if (!(await principalIsActive(deps.db, teamId))) continue;
    try {
      const scope = withTeam(deps.db, teamId, PSEUDO_USER, { skipMembershipCheck: true });
      if (data.objectId) {
        await createObjectCleanupSuggestionsForTeam(
          deps,
          teamId,
          {
            triggeredBy: data.triggeredBy ?? 'manual',
            objectId: data.objectId,
            preferRepairSubject: ['manual', 'memory_repair'].includes(data.triggeredBy ?? 'manual'),
          },
          state,
        );
        continue;
      }
      const run = await scope.engineMaintenance.beginCleanup();
      const lease = await scope.engineMaintenance.claimRun(run.id);
      if (!lease) continue;
      const checkpoint = (input: Parameters<typeof scope.engineMaintenance.checkpoint>[1]) =>
        scope.engineMaintenance.checkpoint(run.id, input, lease);
      const leaseHeartbeat = setInterval(() => {
        void scope.engineMaintenance.renewRun(run.id, lease).catch(() => {
          log.warn({ runId: run.id }, 'maintenance lease renewal failed');
        });
      }, 60_000);
      let cursor = run.cursor;
      let examined = run.examined;
      let hasMore = false;
      try {
        // Internal bounded work per invocation. The durable cursor resumes on the next tick.
        const baseline = await reviewBaseline(
          deps,
          scope.engineMaintenance,
          run,
          data.triggeredBy === 'manual',
        );
        await checkpoint({ status: 'running', metadata: baseline.metadata });
        const page = await scope.engineMaintenance.cleanupPage(cursor, run.startedAt, 25);
        hasMore = page.length === 25;
        const changed = baseline.since
          ? await scope.engineMaintenance.changedObjectIds(
              page.map((object) => object.id),
              baseline.since,
            )
          : null;
        if (changed)
          log.info(
            { teamId, runId: run.id, records: page.length, changed: changed.size },
            'cleanup skips model review of unchanged records',
          );
        for (const object of page) {
          if (!object.archivedAt) {
            await createObjectCleanupSuggestionsForTeam(
              deps,
              teamId,
              {
                triggeredBy: data.triggeredBy ?? 'daily',
                objectId: object.id,
                ...(baseline.since && !changed?.has(object.id)
                  ? { unchangedSince: baseline.since }
                  : {}),
              },
              { ...state, maintenanceLease: { id: run.id, token: lease } },
            );
            void scope.objects.enqueueObjectSummaryRefresh(object.id).catch(() => {
              log.warn({ teamId, objectId: object.id }, 'cleanup summary enqueue failed');
            });
          }
          cursor = object.id;
          examined++;
          await checkpoint({ cursor, examined, status: 'running' });
        }
        await checkpoint({
          ...(cursor ? { cursor } : {}),
          examined,
          status: page.length < 25 ? 'completed' : 'paused',
          metadata: { batchSize: 25, model: suggestionModelId(deps.models, 'cleanup') },
        });
      } catch (error) {
        await checkpoint({
          status: isBillingAdmissionError(error) ? 'paused' : 'failed',
          metadata: {
            reason: isBillingAdmissionError(error) ? 'billing_admission' : 'processing_failed',
          },
        });
        throw error;
      } finally {
        clearInterval(leaseHeartbeat);
        await scope.engineMaintenance.releaseRun(run.id, lease);
      }
      if (hasMore && getEnv().REDIS_URL)
        await deps.queue.enqueue(
          { scope: 'object_cleanup', teamId, triggeredBy: 'continuation' },
          { jobIdSuffix: `${run.id}-${cursor}` },
        );
    } catch (error) {
      if (!isInactiveWorkspaceError(error)) throw error;
    }
  }
}

async function createObjectCleanupSuggestionsForTeam(
  deps: SuggestionDeps,
  teamId: string,
  opts: {
    triggeredBy: string;
    objectId?: string;
    preferRepairSubject?: boolean;
    /** The record has nothing new since then, so a model would only repeat its last review. */
    unchangedSince?: Date;
  },
  state: SuggestionJobState,
): Promise<void> {
  const { db } = deps;
  const { unchangedSince } = opts;
  const modelId = suggestionModelId(deps.models, 'cleanup');
  if (opts.objectId) {
    const [repairTarget] = await db
      .select({
        id: entities.id,
        archivedAt: entities.archivedAt,
        mergedIntoId: entities.mergedIntoId,
      })
      .from(entities)
      .where(and(eq(entities.teamId, teamId), eq(entities.id, opts.objectId)))
      .limit(1);
    if (!repairTarget) return;
    if (repairTarget.archivedAt) {
      throw new UnrecoverableError('Object memory repair requires an active object');
    }
    if (repairTarget.mergedIntoId) {
      throw new UnrecoverableError('Object memory repair requires an unmerged object');
    }
  }
  const cleanupTypes: EntityType[] = Array.from(CLEANUP_MERGE_TYPES);
  const activeObjectFilter = and(
    eq(entities.teamId, teamId),
    isNull(entities.archivedAt),
    isNull(entities.mergedIntoId),
  );
  const scopedObjectFilter = opts.objectId
    ? and(
        activeObjectFilter,
        or(eq(entities.id, opts.objectId), inArray(entities.type, cleanupTypes)),
      )
    : activeObjectFilter;
  const rows = await db
    .select({
      id: entities.id,
      teamId: entities.teamId,
      type: entities.type,
      canonicalName: entities.canonicalName,
      aliases: entities.aliases,
      metadata: entities.metadata,
      status: entities.status,
      updatedAt: entities.updatedAt,
    })
    .from(entities)
    .where(scopedObjectFilter)
    .orderBy(
      ...(opts.objectId
        ? [sql`case when ${entities.id} = ${opts.objectId} then 0 else 1 end`]
        : []),
      desc(entities.updatedAt),
    )
    .limit(500);
  const repairObjectId =
    opts.objectId && rows.some((row) => row.id === opts.objectId) ? opts.objectId : null;
  if (opts.objectId && !repairObjectId) {
    throw new UnrecoverableError('Object memory repair target was not available for cleanup');
  }
  const scope = withTeam(db, teamId, PSEUDO_USER, { skipMembershipCheck: true });
  const mergeCandidates = await objectScopedMergeCandidates(db, teamId, rows, repairObjectId);
  const repairSubject = rows.find((row) => row.id === repairObjectId);
  let semanticMatch: {
    objectId: string;
    reason: string;
    citations?: { rawEventId: string; quote: string }[];
  } | null = null;
  if (repairSubject && ['project', 'company'].includes(repairSubject.type)) {
    const candidates = await scope.engineMaintenance.identityCandidates(repairSubject);
    // A changed record is compared with this one during its own review.
    if (!unchangedSince && getEnv().QDRANT_URL && getEnv().OPENROUTER_API_KEY) {
      const semantic = await scope.engineMaintenance.semanticCandidates(
        repairSubject.canonicalName,
      );
      for (const candidate of semantic)
        if (!candidates.some((row) => row.id === candidate.id)) candidates.push(candidate);
    }
    for (const candidate of candidates)
      if (!mergeCandidates.some((row) => row.id === candidate.id)) mergeCandidates.push(candidate);
    if (!unchangedSince && candidates.length && deps.models.available()) {
      const evidence = await scope.engineMaintenance.identityEvidence([
        repairSubject.id,
        ...candidates.map((row) => row.id),
      ]);
      const result = await suggestions.resolveSemanticIdentity(
        { subject: repairSubject, candidates, evidence },
        { chatStructured: deps.models.chat },
      );
      if (result.kind === 'existing') semanticMatch = result;
    }
  }
  if (repairSubject?.type === 'person') {
    const affiliation = await scope.engineMaintenance.affiliationCandidates(repairSubject.id);
    const result = suggestions.resolveCompanyAffiliation(affiliation.emails, affiliation.companies);
    if (result.kind === 'existing') {
      const key = suggestions.suggestionDedupeKey({
        kind: 'company_affiliation',
        teamId,
        personId: repairSubject.id,
        companyId: result.objectId,
      });
      if (!(await rejectedApprovalOutputExists(db, teamId, key)))
        await scope.suggestions.createOrMergeSuggestionBundle({
          maintenanceLease: state.maintenanceLease,
          source: 'background',
          title: `Link ${repairSubject.canonicalName} to company`,
          reason: 'An approved business email identity matches the company domain.',
          confidence: 'high',
          dedupeKey: key,
          metadata: {
            kind: 'object_cleanup',
            cleanup_kind: 'affiliation',
            repair_object_id: repairSubject.id,
          },
          items: [
            {
              operation: 'create',
              targetKind: 'object_relationship',
              title: 'Link company affiliation',
              dedupeKey: key,
              proposedPayload: {
                fromEntityId: repairSubject.id,
                toEntityId: result.objectId,
                kind: 'related',
              },
            },
          ],
        });
    }
  }
  const relationshipDedupe = await relationshipDedupeContextForTeam(db, teamId);
  const proposedMergeKeys = new Set<string>();
  const proposedRelationshipKeys = new Set<string>();
  for (const [i, left] of mergeCandidates.entries()) {
    for (const right of mergeCandidates.slice(i + 1)) {
      // Archived matches remain identity context, but approval cannot modify archived objects.
      if (left.archivedAt || right.archivedAt) continue;
      if (repairObjectId && left.id !== repairObjectId && right.id !== repairObjectId) continue;
      const semanticPair =
        semanticMatch &&
        repairObjectId &&
        [left.id, right.id].includes(repairObjectId) &&
        [left.id, right.id].includes(semanticMatch.objectId);
      // Identical project names can describe different deliverables. A merge needs scope evidence.
      if (
        (left.type === 'project' || right.type === 'project') &&
        !semanticPair &&
        !hardIdentityMatch(left, right)
      )
        continue;
      const exactMatch =
        cleanupCompatible(left, right) &&
        (isProviderManagedObject(left) || isProviderManagedObject(right)
          ? hardIdentityMatch(left, right)
          : suggestions.identityMatchReason(left, right));
      const groupKey = objectPairKey(left.id, right.id);
      const providerRelation =
        exactMatch || semanticPair ? null : providerRelatedMatch(left, right);
      if (!exactMatch && !semanticPair && !providerRelation) continue;
      if (providerRelation) {
        const relationshipKey = relatedRelationshipKey(left.id, right.id);
        if (
          relationshipDedupe.keys.has(relationshipKey) ||
          proposedRelationshipKeys.has(relationshipKey)
        ) {
          continue;
        }
        const objectIds = [left.id, right.id].sort();
        const dedupeKey = suggestions.suggestionDedupeKey({
          kind: 'object_cleanup_related',
          teamId,
          objectIds,
          signal: providerRelation.signal,
        });
        proposedRelationshipKeys.add(relationshipKey);
        relationshipDedupe.keys.add(relationshipKey);
        await scope.suggestions.createOrMergeSuggestionBundle({
          maintenanceLease: state.maintenanceLease,
          source: 'background',
          title: `Link related records: ${left.canonicalName} / ${right.canonicalName}`,
          summary: 'Two provider records look connected but should remain separate records.',
          reason: providerRelation.reason,
          confidence: providerRelation.confidence,
          dedupeKey,
          metadata: {
            kind: 'object_cleanup',
            cleanup_kind: 'related',
            triggered_by: opts.triggeredBy,
            object_ids: objectIds,
            relationship_signal: providerRelation.signal,
            ...(repairObjectId ? { repair_object_id: repairObjectId } : {}),
          },
          items: [
            {
              operation: 'create',
              targetKind: 'object_relationship',
              targetId: null,
              title: `Relate ${left.canonicalName} and ${right.canonicalName}`,
              description: providerRelation.reason,
              dedupeKey: `${dedupeKey}:relationship`,
              proposedPayload: relationshipPayload(left.id, right.id),
            },
          ],
        });
        continue;
      }
      const objectIds = [left.id, right.id].sort();
      if (proposedMergeKeys.has(groupKey)) continue;
      proposedMergeKeys.add(groupKey);
      const survivor =
        opts.preferRepairSubject && repairSubject
          ? repairSubject
          : pickCleanupSurvivor([left, right]);
      const reason = semanticPair
        ? (semanticMatch?.reason ?? 'Source evidence supports shared scope')
        : 'The records share a provider identity, normalized name or approved alias.';
      const dedupeKey = suggestions.suggestionDedupeKey({
        kind: 'object_cleanup_merge',
        teamId,
        objectIds,
      });
      if (await rejectedApprovalOutputExists(db, teamId, dedupeKey)) continue;
      const mergeEvidence = semanticPair
        ? (semanticMatch?.citations ?? []).filter(
            (cite) => usableRawEventIds([cite.rawEventId]).length > 0,
          )
        : [];
      const proposal = await scope.suggestions.createOrMergeSuggestionBundle({
        maintenanceLease: state.maintenanceLease,
        source: 'background',
        title: `Merge duplicate objects: ${left.canonicalName} / ${right.canonicalName}`,
        ...(mergeEvidence.length > 0 ? { evidence: mergeEvidence } : {}),
        summary: 'Two objects look like they may represent the same thing.',
        reason,
        confidence: exactMatch ? 'high' : 'medium',
        dedupeKey,
        metadata: {
          kind: 'object_cleanup',
          cleanup_kind: 'merge',
          triggered_by: opts.triggeredBy,
          object_ids: objectIds,
          ...(repairObjectId ? { repair_object_id: repairObjectId } : {}),
        },
        reconciliationTrigger: 'manual_repair',
        items: [
          {
            operation: 'merge',
            targetKind: 'object_merge',
            targetId: survivor.id,
            title: `Review merge for ${survivor.canonicalName}`,
            description: reason,
            dedupeKey,
            proposedPayload: {
              objectIds,
              survivorId: survivor.id,
              reason,
            },
          },
        ],
      });
      for (const item of proposal.items) {
        if (item.status === 'pending') state.recordMaintenanceCandidates?.add(item.id);
      }
    }
  }

  const protectedIds = new Set<string>();
  const ids = rows.map((row) => row.id);
  if (ids.length > 0) {
    const [noteRows, relationshipRows] = await Promise.all([
      db
        .select({ entityId: objectNotes.entityId, total: count() })
        .from(objectNotes)
        .where(
          and(
            eq(objectNotes.teamId, teamId),
            inArray(objectNotes.entityId, ids),
            isNull(objectNotes.deletedAt),
          ),
        )
        .groupBy(objectNotes.entityId),
      db
        .select({ id: entities.id, total: count() })
        .from(entities)
        .innerJoin(
          entityRelationships,
          or(
            eq(entityRelationships.fromEntityId, entities.id),
            eq(entityRelationships.toEntityId, entities.id),
          ),
        )
        .where(and(eq(entities.teamId, teamId), inArray(entities.id, ids)))
        .groupBy(entities.id),
    ]);
    for (const row of noteRows) {
      if (row.total > 0) protectedIds.add(row.entityId);
    }
    for (const row of relationshipRows) {
      if (row.total > 0) protectedIds.add(row.id);
    }
  }

  for (const row of rows) {
    if (repairObjectId && row.id !== repairObjectId) continue;
    if (isProviderManagedObject(row)) continue;
    const normalized = normalizeCleanupName(row.canonicalName);
    if (!extract.isLowSignalObjectName({ name: row.canonicalName, type: row.type })) continue;
    if (row.type === 'task' || row.type === 'follow_up') continue;
    if (protectedIds.has(row.id)) continue;
    const dedupeKey = suggestions.suggestionDedupeKey({
      kind: 'object_cleanup_archive',
      teamId,
      objectId: row.id,
      evidenceHash: normalized,
    });
    if (await rejectedApprovalOutputExists(db, teamId, dedupeKey)) continue;
    await scope.suggestions.createOrMergeSuggestionBundle({
      maintenanceLease: state.maintenanceLease,
      source: 'background',
      title: `Archive low-signal object: ${row.canonicalName}`,
      summary:
        'This object looks like a generic tool, app name, or low-signal topic with no attached notes or relationships.',
      reason: 'Cleanup archive candidates are limited to weak-evidence generic objects.',
      confidence: 'medium',
      dedupeKey,
      metadata: {
        kind: 'object_cleanup',
        cleanup_kind: 'archive',
        triggered_by: opts.triggeredBy,
        object_id: row.id,
        ...(repairObjectId ? { repair_object_id: repairObjectId } : {}),
      },
      reconciliationTrigger: 'manual_repair',
      items: [
        {
          operation: 'archive_or_cancel',
          targetKind: 'object',
          targetId: row.id,
          title: `Archive ${row.canonicalName}`,
          description: 'Archive this low-signal object.',
          dedupeKey,
          proposedPayload: {},
        },
      ],
    });
  }

  const semanticReview = deps.models.available();
  const repairEvidence =
    repairSubject && semanticReview && !unchangedSince
      ? await deps.evidence.identityEvidence(scope, [repairSubject.id])
      : [];

  if (repairObjectId) {
    const repairObject = rows.find((row) => row.id === repairObjectId);
    if (repairObject) {
      const relationshipDedupe = await relationshipDedupeContextForTeam(db, teamId, true);
      const candidates = semanticReview
        ? [
            ...(await repairRelationshipCandidates(db, teamId, repairObjectId)),
            ...(await repairConnectedWorkRelationshipCandidates(db, teamId, repairObject)),
          ].filter(
            (candidate) =>
              candidate.rawEventId &&
              // New work can name an unchanged record, and only this side looks for it.
              (!unchangedSince || candidate.updatedAt >= unchangedSince) &&
              !relationshipDedupe.keys.has(relatedRelationshipKey(repairObjectId, candidate.id)),
          )
        : [];
      for (const candidate of await supportedRepairRelationships(
        candidates,
        repairObject,
        deps.models.reviewEvidence,
        modelId,
      )) {
        const relationshipKey = relatedRelationshipKey(repairObjectId, candidate.id);
        if (relationshipDedupe.keys.has(relationshipKey)) continue;
        const objectIds = [repairObjectId, candidate.id].sort();
        const dedupeKey = suggestions.suggestionDedupeKey({
          kind: 'object_memory_repair_relationship',
          teamId,
          objectIds,
        });
        const reason = 'The source connects these two records.';
        const proposedPayload = relationshipPayload(repairObjectId, candidate.id);
        await scope.suggestions.createOrMergeSuggestionBundle({
          maintenanceLease: state.maintenanceLease,
          source: 'background',
          title: `Relate ${repairObject.canonicalName} and ${candidate.canonicalName}`,
          summary: 'These objects appear connected in source-backed evidence.',
          reason,
          confidence: 'medium',
          dedupeKey,
          evidence: [
            {
              rawEventId: candidate.rawEventId,
              quote: candidate.statement,
              metadata: {
                kind:
                  candidate.source === 'connected_work'
                    ? 'memory_repair_connected_work_relationship'
                    : 'memory_repair_relationship',
              },
            },
          ],
          metadata: {
            kind: 'object_memory_repair',
            repair_kind:
              candidate.source === 'connected_work'
                ? 'connected_work_relationship'
                : 'relationship',
            triggered_by: opts.triggeredBy,
            repair_object_id: repairObjectId,
            object_ids: objectIds,
            fact_count: candidate.factCount,
            source: candidate.source,
          },
          reconciliationTrigger: 'manual_repair',
          items: [
            {
              operation: 'create',
              targetKind: 'object_relationship',
              targetId: null,
              title: `Relate ${repairObject.canonicalName} and ${candidate.canonicalName}`,
              description: reason,
              dedupeKey: `${dedupeKey}:relationship`,
              proposedPayload,
            },
          ],
        });
        relationshipDedupe.keys.add(relationshipKey);
      }
      for (const candidate of await repairPersonCandidates(
        db,
        teamId,
        repairObject,
        rows,
        repairEvidence,
        deps.models.chat,
        modelId,
      )) {
        const relationshipKey = createdPersonRelationshipKey(
          candidate.canonicalName,
          repairObjectId,
        );
        if (!relationshipKey || relationshipDedupe.keys.has(relationshipKey)) continue;
        const dedupeKey = suggestions.suggestionDedupeKey({
          kind: 'object_memory_repair_person_relationship',
          teamId,
          objectIds: [repairObjectId],
          names: [candidate.canonicalName],
        });
        const reason = 'The source identifies this person and connects them to the object.';
        await scope.suggestions.createOrMergeSuggestionBundle({
          maintenanceLease: state.maintenanceLease,
          source: 'background',
          title: `Remember ${candidate.canonicalName} and ${repairObject.canonicalName}`,
          summary: 'This person appears connected to the object in source-backed evidence.',
          reason,
          confidence: 'medium',
          dedupeKey,
          evidence: [
            {
              rawEventId: candidate.rawEventId,
              quote: candidate.quote,
              metadata: { kind: 'memory_repair_person_relationship' },
            },
          ],
          metadata: {
            kind: 'object_memory_repair',
            repair_kind: 'person_relationship',
            triggered_by: opts.triggeredBy,
            repair_object_id: repairObjectId,
            person_name: candidate.canonicalName,
          },
          reconciliationTrigger: 'manual_repair',
          items: [
            {
              operation: 'create',
              targetKind: 'object',
              targetId: null,
              title: candidate.canonicalName,
              description: reason,
              dedupeKey: `${dedupeKey}:person`,
              proposedPayload: {
                type: 'person',
                canonicalName: candidate.canonicalName,
                localRef: candidate.localRef,
              },
            },
            {
              operation: 'create',
              targetKind: 'object_relationship',
              targetId: null,
              title: `Relate ${candidate.canonicalName} and ${repairObject.canonicalName}`,
              description: reason,
              dedupeKey: `${dedupeKey}:relationship`,
              proposedPayload: {
                fromRef: candidate.localRef,
                toEntityId: repairObjectId,
                kind: 'related',
              },
            },
          ],
        });
        relationshipDedupe.keys.add(relationshipKey);
      }
    }
  }

  if (repairSubject && repairEvidence.length) {
    // Drop missing/undefined raw_event ids before the per-id lookup — postgres.js
    // rejects undefined bindings with UNDEFINED_VALUE and aborts the whole daily scan.
    const eventIds = usableRawEventIds(repairEvidence.map((row) => row.rawEventId)).slice(0, 3);
    for (const rawEventId of eventIds.reverse()) {
      const [anchor] = await db
        .select()
        .from(rawEvents)
        .where(and(eq(rawEvents.teamId, teamId), eq(rawEvents.id, rawEventId)))
        .limit(1);
      if (!anchor?.contentText || anchor.source === 'document' || anchor.source === 'integration')
        continue;
      await runSuggestionExtraction(
        deps,
        objectRepairSource(
          { anchor, teamId, modelId, modelVersion: makeModelVersion(modelId) },
          repairSubject.id,
        ),
        state,
      );
    }
  }

  try {
    await integrations.proposeGithubTaskUpdatesForTeam({
      systemScope: withTeam(db, teamId, PSEUDO_USER, { skipMembershipCheck: true }),
      db,
      teamId,
      ...(opts.objectId ? { restrictToObjectId: opts.objectId } : {}),
    });
  } catch (err) {
    log.warn({ err, teamId }, 'github task proposal scan failed during object cleanup');
  }
}
