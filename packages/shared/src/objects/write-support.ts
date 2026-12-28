import { createHash } from 'node:crypto';

import { relationshipKind, reconciliationOutputs, reconciliationRuns, type Db } from '@timeline/db';

import { requestBoardQualification } from '#src/boards/qualification-request.js';
import { reconcileLinkArtifactsForRawEvent } from '#src/conversational/link-artifacts.js';
import { childLogger } from '#src/logger.js';
import type { ActorKind } from '#src/objects/identity-facets.js';
import type { ObjectType } from '#src/objects/types.js';
import { AUTHORITY_POLICY_VERSION } from '#src/reconciliation/authority.js';
import { buildOutputDedupeKey, reconciliationDedupeKey } from '#src/reconciliation/core.js';
import {
  buildDirectWriteSourceContext as buildObjectDirectWriteSourceContext,
  directWriteSourceEnvelope,
} from '#src/reconciliation/direct-write-source.js';
import { normalizeRawEventsToEvidenceBestEffort } from '#src/reconciliation/normalization.js';
import { stableStringify } from '#src/stable-stringify.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';

export const RELATIONSHIP_KINDS = relationshipKind.enumValues;

export type RelationshipKind = (typeof RELATIONSHIP_KINDS)[number];

export type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];

export type DbOrTx = Db | DbTx;

export const embedLog = childLogger('objects:embed');

export const OBJECT_DIRECT_WRITE_RUN_VERSION = 'object-direct-write-2026-06';

export const OBJECT_DIRECT_WRITE_PLANNER_VERSION = 'object-direct-write-planner-2026-06';

const SYSTEM_DIRECT_WRITE_SOURCE_SNAPSHOT_VERSION = 'system-direct-write-source-snapshot-2026-06';

export function systemDirectWriteSourceMetadata(input: {
  rawEventId: string;
  kind: string;
  metadata: Record<string, unknown>;
  snapshot: Record<string, unknown>;
}): Record<string, unknown> {
  const sourceSnapshot = {
    event_kind: input.kind,
    raw_event_id: input.rawEventId,
    ...input.snapshot,
  };
  const digest = `sha256:${createHash('sha256').update(stableStringify(sourceSnapshot)).digest('hex')}`;
  return {
    ...input.metadata,
    kind: input.kind,
    source_payload_ref: `inline://timeline/system/${input.kind}/${input.rawEventId}`,
    payload_digest: digest,
    source_snapshot_kind: 'system_direct_write_event',
    source_snapshot_version: SYSTEM_DIRECT_WRITE_SOURCE_SNAPSHOT_VERSION,
    source_snapshot: sourceSnapshot,
  };
}

export async function reconcileObjectAuditLinks(
  tx: DbOrTx,
  args: { teamId: string; rawEventId: string | null; text: string },
): Promise<void> {
  if (!args.rawEventId) return;
  await reconcileLinkArtifactsForRawEvent(tx, {
    teamId: args.teamId,
    rawEventId: args.rawEventId,
    text: args.text,
  });
}

/**
 * Best-effort enqueue of a workspace-object embed job. Failures are logged
 * and swallowed — the coverage audit script (apps/worker/src/scripts/
 * embed-coverage.ts) catches drift and the reembed script repairs it. We
 * deliberately do not surface enqueue failures to the caller because the
 * write has already committed; the user shouldn't see an "object created
 * but search is offline" error for a transient Redis hiccup.
 */
export function fireAndForgetEmbed(
  fn: () => Promise<void>,
  context: Record<string, unknown>,
): void {
  void fn().catch((err: unknown) => {
    embedLog.error({ err, ...context }, 'failed to enqueue embed job');
  });
}

export function runOrDeferPostCommit(scope: TeamScopeCore, effect: () => void): void {
  if (scope.postCommitEffects) scope.postCommitEffects.push(effect);
  else effect();
}

export async function normalizeSystemRawEventEvidence(input: {
  db: DbOrTx;
  teamId: string;
  rawEventId: string | null | undefined;
}): Promise<void> {
  await normalizeRawEventsToEvidenceBestEffort({
    db: input.db,
    teamId: input.teamId,
    rawEventIds: [input.rawEventId],
    source: 'objects',
  });
}

export async function emitObjectDirectWriteOutput(input: {
  db: DbTx;
  teamId: string;
  userId: string;
  entityId: string;
  objectType: ObjectType;
  canonicalName: string;
  actor: { kind: ActorKind; userId?: string | null };
  sourceEventId: string | null;
  operation: 'create' | 'update' | 'archive_or_cancel' | 'merge';
  systemEventKind: 'object_create' | 'object_update' | 'object_merge';
  changedFields?: string[];
  changes?: { field: string; previousValue: unknown; newValue: unknown }[];
  merge?: {
    mergedEntityIds: string[];
    mergedObjects: { id: string; canonicalName: string; type: ObjectType }[];
    aliases: string[];
  };
}): Promise<void> {
  if (!input.sourceEventId) return;
  await requestBoardQualification(input.db, {
    teamId: input.teamId,
    userId: input.userId,
    entityId: input.entityId,
    sourceEventId: input.sourceEventId,
    includeRelationshipNeighbors: input.operation !== 'create',
  });
  const sourceContext = await buildObjectDirectWriteSourceContext({
    db: input.db,
    teamId: input.teamId,
    sourceRawEventId: input.sourceEventId,
  });
  const metrics = {
    target_kind: 'object',
    operation: input.operation,
    object_type: input.objectType,
    actor_kind: input.actor.kind,
    ...(input.changedFields ? { changed_fields: input.changedFields } : {}),
    ...(input.merge ? { merged_entity_count: input.merge.mergedEntityIds.length } : {}),
  };
  const [run] = await input.db
    .insert(reconciliationRuns)
    .values({
      teamId: input.teamId,
      trigger: 'raw_event',
      scope: 'object_direct_write',
      status: 'completed',
      inputFingerprint: reconciliationDedupeKey('object-direct-write-run', {
        teamId: input.teamId,
        entityId: input.entityId,
        rawEventId: input.sourceEventId,
        operation: input.operation,
        policyVersion: AUTHORITY_POLICY_VERSION,
      }),
      engineVersion: OBJECT_DIRECT_WRITE_RUN_VERSION,
      completedAt: new Date(),
      metrics,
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
        metrics,
      },
    })
    .returning({ id: reconciliationRuns.id });
  if (!run) return;

  await input.db
    .insert(reconciliationOutputs)
    .values({
      teamId: input.teamId,
      runId: run.id,
      outputKind: 'direct_write',
      targetKind: 'object',
      operation: input.operation,
      targetId: input.entityId,
      payload: {
        source: 'system',
        system_event_kind: input.systemEventKind,
        object_type: input.objectType,
        canonical_name: input.canonicalName,
        actor_kind: input.actor.kind,
        actor_user_id: input.actor.userId ?? null,
        ...(input.changedFields ? { changed_fields: input.changedFields } : {}),
        ...(input.changes ? { changes: input.changes } : {}),
        ...(input.merge
          ? {
              merged_entity_ids: input.merge.mergedEntityIds,
              merged_objects: input.merge.mergedObjects,
              aliases: input.merge.aliases,
            }
          : {}),
      },
      authorityDecision: {
        decision: 'direct_write',
        authority_decision: 'direct',
        reason: 'user_or_agent_confirmed_workspace_write',
        source: 'system',
        provider: null,
        target_kind: 'object',
        target_field:
          input.operation === 'create'
            ? '__create__'
            : input.operation === 'merge'
              ? '__merge__'
              : input.operation === 'archive_or_cancel'
                ? '__archive__'
                : '__update__',
        ...(input.changedFields ? { changed_fields: input.changedFields } : {}),
        policy_version: AUTHORITY_POLICY_VERSION,
      },
      confidence: 'high',
      requiresApproval: false,
      ...directWriteSourceEnvelope(sourceContext),
      dedupeKey: buildOutputDedupeKey({
        teamId: input.teamId,
        targetKind: 'object',
        operation: input.operation,
        targetId: input.entityId,
        sourceRefs: sourceContext.sourceRefs,
        authorityPolicyVersion: AUTHORITY_POLICY_VERSION,
        plannerVersion: OBJECT_DIRECT_WRITE_PLANNER_VERSION,
      }),
      status: 'applied',
    })
    .onConflictDoUpdate({
      target: [reconciliationOutputs.teamId, reconciliationOutputs.dedupeKey],
      set: {
        runId: run.id,
        ...directWriteSourceEnvelope(sourceContext),
        status: 'applied',
        updatedAt: new Date(),
      },
    });
}

export function canonicalRelationshipEndpoints(
  fromEntityId: string,
  toEntityId: string,
  kind: RelationshipKind,
): { fromEntityId: string; toEntityId: string } {
  if (kind !== 'related') return { fromEntityId, toEntityId };
  const [from, to] = [fromEntityId, toEntityId].sort();
  return { fromEntityId: from ?? fromEntityId, toEntityId: to ?? toEntityId };
}
