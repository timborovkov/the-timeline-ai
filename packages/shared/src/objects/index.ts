/**
 * Phase 8 — workspace object helpers.
 *
 * All public functions take a `TeamScopeCore` constructed via `withTeam`, so
 * team isolation + membership are already enforced upstream. The helpers
 * never read the team_id off the function argument — they read it off the
 * scope. That's the chokepoint that keeps a typo in a caller from leaking
 * across teams.
 */
import { randomUUID } from 'node:crypto';

import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  artifactClusters,
  artifactEvidenceAssociations,
  boardLanes,
  boardItems,
  boards,
  calendarEventEntities,
  calendarEvents,
  documentChunks,
  documentVersions,
  documents,
  entities,
  entityRelationships,
  factEntities,
  facts as factsTable,
  notifications,
  meetingTranscriptChunks,
  meetings,
  objectChanges,
  objectIdentityFacets,
  objectNoteMentions,
  objectNotes,
  objectSummaries,
  objectViews,
  rawEvents,
  reconciliationEvidence,
  reconciliationOutputs,
  reconciliationRuns,
  taskCategoryAssignments,
  users,
  type Db,
} from '@timeline/db';
import {
  and,
  asc,
  desc,
  eq,
  exists,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notInArray,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { requestBoardQualification } from '#src/boards/qualification-request.js';
import {
  dispatchDueDateCalendarEffects,
  mergeDueDateCalendarSyncResults,
  notifyObjectDueDate,
  notifyBoardItemDueDate,
  syncBoardItemDueDateCalendarEvent,
  syncObjectDueDateCalendarEvent,
  type DueDateCalendarSyncResult,
} from '#src/calendar/due-dates.js';
import type { ChatContextRef } from '#src/chat-context.js';
import { dueDateRangeConditions } from '#src/due-date-filter.js';
import { importedWorkEvents, relatedWorkReferences } from '#src/evidence-pack/work-references.js';
import { UUID_RE } from '#src/identifiers.js';
import { taskStatusSources } from '#src/integrations/import-sources.js';
import { cursorCondition } from '#src/keyset.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { childLogger } from '#src/logger.js';
import { meetingVisibleToUser } from '#src/meetings/visibility.js';
import { ObjectNotFoundError, StaleWorkspaceStateError } from '#src/mutation-errors.js';
import {
  hasCompletedChatAnswer,
  listChatSessions,
  createChatSession,
  chatSessionExists,
  chatSessionTitleStatus,
  getChatSession,
  appendChatMessages,
  setChatSessionTitle,
  setUniqueChatSessionTitle,
  linkChatSessionToObject,
  mergeChatSessionContextTrail,
  archiveChatSession,
  type AppendChatMessageInput,
} from '#src/objects/chat-sessions.js';
import { createChatTurnScope } from '#src/objects/chat-turns.js';
import {
  normalizeIdentityFacet,
  objectSupportsIdentityFacets,
  validateIdentityFacetValue,
  type ActorKind,
  type IdentityFacetInput,
  type IdentityFacetKind,
  type IdentityFacetRow,
} from '#src/objects/identity-facets.js';
import {
  persistObjectNoteMentions,
  pingObjectDiscussionAgent,
} from '#src/objects/mention-fanout.js';
import { getMergedObjectTarget, getObjectMergePreview, mergeObjects } from '#src/objects/merge.js';
import { mergeObjectMetadata } from '#src/objects/metadata-schemas.js';
import {
  listNotifications,
  notificationCount,
  unreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
} from '#src/objects/notifications.js';
import { recordFromUnknown, stringArrayFromUnknown, toObjectRow } from '#src/objects/row.js';
import { suggestedProjectIsUnusedCondition } from '#src/objects/suggested-projects.js';
import {
  relevantSuggestionEvidenceRows,
  sourceRefRawEventIdsBySuggestionItem,
} from '#src/objects/suggestion-evidence.js';
import {
  enqueueObjectSummaryRefresh,
  fireAndForgetObjectSummaryRefresh,
  getObjectSummary,
  getObjectSummaryFromSnapshot,
  objectSummarySourceSnapshot,
  type ObjectSummaryView,
} from '#src/objects/summaries.js';
import { summarySourcesAreCurrent } from '#src/objects/summary-visibility.js';
import {
  OBJECT_TYPES as CLIENT_OBJECT_TYPES,
  CLOSED_OBJECT_STATUSES,
  MAINTAINED_TASK_FIELDS,
  TASK_PRIMARY_PROJECT_LOOKUP_LIMIT,
  maintainedRecordFields,
  objectActivityRank,
  type ObjectCountFilter,
  type ObjectListFilter,
  type ObjectRow,
  type ObjectSearchFilter,
  type ObjectType,
  type PersonPrimaryCompanyRow,
  type TaskPrimaryProjectRow,
  type MaintainedRecordField,
  type MaintainedTaskField,
  type UpdateActor,
  type ObjectDetail as ObjectDetailContract,
} from '#src/objects/types.js';
import {
  embedLog,
  OBJECT_DIRECT_WRITE_RUN_VERSION,
  OBJECT_DIRECT_WRITE_PLANNER_VERSION,
  systemDirectWriteSourceMetadata,
  reconcileObjectAuditLinks,
  fireAndForgetEmbed,
  runOrDeferPostCommit,
  normalizeSystemRawEventEvidence,
  emitObjectDirectWriteOutput,
  canonicalRelationshipEndpoints,
  type RelationshipKind,
  type DbTx,
  type DbOrTx,
} from '#src/objects/write-support.js';
import { decodeCursor, encodeCursor, pageWindow } from '#src/pagination.js';
import * as embedQueue from '#src/queue/queues.js';
import { AUTHORITY_POLICY_VERSION } from '#src/reconciliation/authority.js';
import { buildOutputDedupeKey, reconciliationDedupeKey } from '#src/reconciliation/core.js';
import {
  buildDirectWriteSourceContext as buildObjectDirectWriteSourceContext,
  directWriteSourceEnvelope,
} from '#src/reconciliation/direct-write-source.js';
import {
  escapeLike,
  likeMentionCondition,
  likePattern,
  textMentionsAnyValue,
} from '#src/sql-like.js';
import { stableStringify } from '#src/stable-stringify.js';
import { reconciliationOutputVisibilityPredicate } from '#src/suggestions/predicates.js';
import {
  readTaskCategoryFilterRefreshState,
  type TaskCategoryFilterRefreshState,
} from '#src/task-categories/filter-refresh.js';
import {
  buildTaskCategoryPacket,
  TASK_CATEGORY_PROMPT_VERSION,
  taskCategoryInputHash,
} from '#src/task-categories/packet.js';
import {
  enqueueTaskCategoryBestEffort,
  invalidateLinkedTaskCategoriesForProject,
  enqueueProjectTaskCategoryInvalidation,
  taskCategoryPacketForRow,
  getTaskCategoryClassificationInput,
  refreshTaskCategoryClassificationRequest,
  setTaskCategory,
  invalidateTaskCategoriesForProject,
  undoTaskCategoryChange,
  resetTaskCategoryToAutomatic,
  retryTaskCategory,
  enqueueTaskCategoryBackfill,
  applyTaskCategoryClassification,
  failTaskCategoryClassification,
} from '#src/task-categories/state.js';
import {
  TASK_CATEGORY_TAXONOMY_VERSION,
  taskCategorySchema,
  type TaskCategory,
  type TaskCategoryFilterKey,
} from '#src/task-categories/types.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';
import { displaySourceSql } from '#src/timeline/agent-capture-sql.js';
import { readableAgentContent } from '#src/timeline/agent-capture.js';
import { rawEventIsActive, rawEventVisibleToUser } from '#src/visibility.js';

export type { UpdateActor } from '#src/objects/types.js';
export {
  getTaskCategoryClassificationInput,
  refreshTaskCategoryClassificationRequest,
  setTaskCategory,
  invalidateTaskCategoriesForProject,
  undoTaskCategoryChange,
  resetTaskCategoryToAutomatic,
  retryTaskCategory,
  enqueueTaskCategoryBackfill,
  applyTaskCategoryClassification,
  failTaskCategoryClassification,
} from '#src/task-categories/state.js';
export { buildDirectWriteSourceContext as buildObjectDirectWriteSourceContext } from '#src/reconciliation/direct-write-source.js';

export {
  fireAndForgetObjectSummaryRefresh,
  generateAndStoreObjectSummary,
  sourceRefCitation,
  listSummariesWithHiddenSources,
  removeAndRebuildSummary,
} from '#src/objects/summaries.js';
export type { ObjectSummarySourceRef } from '#src/objects/summaries.js';
export {
  normalizeDecisionStatus,
  type ObjectCountFilter,
  type ObjectListFilter,
  type ObjectRow,
  type ObjectSearchFilter,
  type ObjectType,
  type PersonPrimaryCompanyRow,
  type TaskPrimaryProjectRow,
} from '#src/objects/types.js';

/** The exhaustive runtime list of user-facing workspace object types. */
export const OBJECT_TYPES: ObjectType[] = [...CLIENT_OBJECT_TYPES];
export {
  normalizeIdentityFacet,
  objectSupportsIdentityFacets,
  type ActorKind,
  type IdentityFacetInput,
  type IdentityFacetKind,
  type IdentityFacetRow,
} from '#src/objects/identity-facets.js';
export {
  humanizeMetadataKey,
  isInternalMetadataKey,
  mergeObjectMetadata,
  parseObjectMetadataPatch,
  readableMetadataEntries,
  slugifyMetadataLabel,
  typedMetadataKeysFor,
} from '#src/objects/metadata-schemas.js';
export {
  type ChatSessionRow,
  type ChatMessageRow,
  hasCompletedChatAnswer,
  listChatSessions,
  createChatSession,
  chatSessionExists,
  chatSessionTitleStatus,
  getChatSession,
  type AppendChatMessageInput,
  appendChatMessages,
  setChatSessionTitle,
  setUniqueChatSessionTitle,
  linkChatSessionToObject,
  mergeChatSessionContextTrail,
  archiveChatSession,
} from '#src/objects/chat-sessions.js';
export {
  type ObjectMergePreview,
  getMergedObjectTarget,
  getObjectMergePreview,
  mergeObjects,
} from '#src/objects/merge.js';
export {
  type NotificationRow,
  listNotifications,
  notificationCount,
  unreadNotificationCount,
  markNotificationRead,
  markAllNotificationsRead,
} from '#src/objects/notifications.js';
export { RELATIONSHIP_KINDS, type RelationshipKind } from '#src/objects/write-support.js';
export { mentionInsertToken, type MentionMember } from '#src/objects/mentions.js';

const summaryRefreshLog = childLogger('objects:summary-refresh');
const OBJECT_QUERY_LIMIT_MAX = 50_000;
const SHAREABLE_RECORD_FIELDS = ['canonicalName', 'status', 'dueAt'];

function hasGuestRecordProjection(type: ObjectType) {
  return type === 'task' || type === 'project';
}

// Keep write proof on the canonical field revision. The storage trigger drops
// it when any writer changes the field, so a repeat value needs fresh proof.
async function attachRecordWriteProof(
  tx: DbTx,
  record: Pick<EntityRow, 'id' | 'teamId' | 'type'>,
  writeEventId: string | null,
  changes: { field: string; id: string }[],
) {
  if (!writeEventId || !hasGuestRecordProjection(record.type)) return;
  const fields = changes.filter(({ field }) => SHAREABLE_RECORD_FIELDS.includes(field));
  if (!fields.length) return;

  let revisions = sql`${entities.recordFieldRevisions}`;
  for (const { field, id } of fields) {
    const stamp = JSON.stringify({ changeId: id, writeEventId });
    revisions = sql`jsonb_set(${revisions}, ARRAY[${field}::text],
      COALESCE(${entities.recordFieldRevisions} -> ${field}::text, '{}'::jsonb)
      || ${stamp}::jsonb)`;
  }

  await tx
    .update(entities)
    .set({ recordFieldRevisions: revisions })
    .where(and(eq(entities.teamId, record.teamId), eq(entities.id, record.id)));
}

export async function readRecordFieldProvenance(
  db: DbOrTx,
  teamId: string,
  entityId: string,
  revisions: EntityRow['recordFieldRevisions'],
): Promise<EntityRow['recordFieldRevisions']> {
  const legacyProofs = Object.entries(revisions).flatMap(([field, revision]) =>
    revision.rawEventId === null && revision.changeId && revision.writeEventId
      ? [{ field, changeId: revision.changeId, writeEventId: revision.writeEventId }]
      : [],
  );
  if (!legacyProofs.length) return revisions;

  // Older guest proof stamps synthesized source-less clocks on agent defaults.
  // The creation audit distinguishes those defaults from an actual manual write.
  const creations = await db
    .select({ id: objectChanges.id })
    .from(objectChanges)
    .where(
      and(
        eq(objectChanges.teamId, teamId),
        eq(objectChanges.entityId, entityId),
        eq(objectChanges.field, '__create__'),
        eq(objectChanges.status, 'applied'),
        ne(objectChanges.actorKind, 'user'),
        inArray(objectChanges.id, [...new Set(legacyProofs.map(({ changeId }) => changeId))]),
      ),
    );
  if (!creations.length) return revisions;
  const creationIds = new Set(creations.map(({ id }) => id));
  const normalized = { ...revisions };
  for (const { field, changeId, writeEventId } of legacyProofs) {
    if (creationIds.has(changeId)) normalized[field] = { changeId, writeEventId };
  }
  return normalized;
}

interface RecordApprovalProof {
  itemId: string;
  outputIds: string[];
}

async function lockActiveProject(tx: DbTx, teamId: string, projectId: string) {
  const [project] = await tx
    .select({
      id: entities.id,
      canonicalName: entities.canonicalName,
      archivedAt: entities.archivedAt,
    })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, teamId),
        eq(entities.id, projectId),
        eq(entities.type, 'project'),
        isNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
      ),
    )
    .for('update')
    .limit(1);
  return project ?? null;
}

async function lockActiveCompany(tx: DbTx, teamId: string, companyId: string) {
  const [company] = await tx
    .select({
      id: entities.id,
      canonicalName: entities.canonicalName,
      archivedAt: entities.archivedAt,
    })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, teamId),
        eq(entities.id, companyId),
        eq(entities.type, 'company'),
        isNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
      ),
    )
    .for('update')
    .limit(1);
  return company ?? null;
}

async function emitRelationshipDirectWriteOutput(input: {
  db: DbTx;
  teamId: string;
  userId: string;
  relationshipId: string;
  qualificationAnchorId?: string;
  fromEntityId: string;
  toEntityId: string;
  relationshipKind: RelationshipKind;
  actor: { kind: ActorKind; userId?: string | null };
  sourceEventId: string | null;
  operation: 'link' | 'unlink';
  systemEventKind: 'relationship_create' | 'relationship_delete';
}): Promise<void> {
  if (!input.sourceEventId) return;
  if (input.qualificationAnchorId) {
    // Replacement holds the child, but need not lock old parents just to enqueue work.
    await requestBoardQualification(input.db, {
      teamId: input.teamId,
      userId: input.userId,
      entityId: input.qualificationAnchorId,
      sourceEventId: input.sourceEventId,
      pendingEntityIds: [input.fromEntityId, input.toEntityId].filter(
        (id) => id !== input.qualificationAnchorId,
      ),
    });
  } else {
    for (const entityId of [input.fromEntityId, input.toEntityId].sort()) {
      await requestBoardQualification(input.db, {
        teamId: input.teamId,
        userId: input.userId,
        entityId,
        sourceEventId: input.sourceEventId,
      });
    }
  }
  const sourceContext = await buildObjectDirectWriteSourceContext({
    db: input.db,
    teamId: input.teamId,
    sourceRawEventId: input.sourceEventId,
  });
  const metrics = {
    target_kind: 'object_relationship',
    operation: input.operation,
    relationship_kind: input.relationshipKind,
    actor_kind: input.actor.kind,
  };
  const [run] = await input.db
    .insert(reconciliationRuns)
    .values({
      teamId: input.teamId,
      trigger: 'raw_event',
      scope: 'relationship_direct_write',
      status: 'completed',
      inputFingerprint: reconciliationDedupeKey('relationship-direct-write-run', {
        teamId: input.teamId,
        relationshipId: input.relationshipId,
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
      targetKind: 'object_relationship',
      operation: input.operation,
      targetId: input.relationshipId,
      payload: {
        source: 'system',
        system_event_kind: input.systemEventKind,
        relationship_id: input.relationshipId,
        from_entity_id: input.fromEntityId,
        to_entity_id: input.toEntityId,
        relationship_kind: input.relationshipKind,
        actor_kind: input.actor.kind,
        actor_user_id: input.actor.userId ?? null,
      },
      authorityDecision: {
        decision: 'direct_write',
        authority_decision: 'direct',
        reason: 'user_or_agent_confirmed_workspace_write',
        source: 'system',
        provider: null,
        target_kind: 'object_relationship',
        target_field:
          input.operation === 'link' ? '__relationship_create__' : '__relationship_delete__',
        policy_version: AUTHORITY_POLICY_VERSION,
      },
      confidence: 'high',
      requiresApproval: false,
      ...directWriteSourceEnvelope(sourceContext),
      dedupeKey: buildOutputDedupeKey({
        teamId: input.teamId,
        targetKind: 'object_relationship',
        operation: input.operation,
        targetId: input.relationshipId,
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

async function emitNoteDirectWriteOutput(input: {
  db: DbTx;
  teamId: string;
  userId: string;
  entityId: string;
  noteId: string;
  actor: { kind: ActorKind; userId?: string | null };
  sourceEventId: string | null;
  operation: 'create' | 'update' | 'archive_or_cancel';
  systemEventKind: 'object_note_create' | 'object_note_update' | 'object_note_delete';
  body?: string | null;
  previousBody?: string | null;
}): Promise<void> {
  if (!input.sourceEventId) return;
  await requestBoardQualification(input.db, {
    teamId: input.teamId,
    userId: input.userId,
    entityId: input.entityId,
    sourceEventId: input.sourceEventId,
  });
  const sourceContext = await buildObjectDirectWriteSourceContext({
    db: input.db,
    teamId: input.teamId,
    sourceRawEventId: input.sourceEventId,
  });
  const metrics = {
    target_kind: 'object_note',
    operation: input.operation,
    actor_kind: input.actor.kind,
  };
  const [run] = await input.db
    .insert(reconciliationRuns)
    .values({
      teamId: input.teamId,
      trigger: 'raw_event',
      scope: 'note_direct_write',
      status: 'completed',
      inputFingerprint: reconciliationDedupeKey('note-direct-write-run', {
        teamId: input.teamId,
        noteId: input.noteId,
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

  const targetField =
    input.operation === 'create'
      ? '__note_create__'
      : input.operation === 'update'
        ? '__note_update__'
        : '__note_delete__';

  await input.db
    .insert(reconciliationOutputs)
    .values({
      teamId: input.teamId,
      runId: run.id,
      outputKind: 'direct_write',
      targetKind: 'object_note',
      operation: input.operation,
      targetId: input.noteId,
      payload: {
        source: 'system',
        system_event_kind: input.systemEventKind,
        entity_id: input.entityId,
        note_id: input.noteId,
        actor_kind: input.actor.kind,
        actor_user_id: input.actor.userId ?? null,
        ...(input.body !== undefined ? { body: input.body } : {}),
        ...(input.previousBody !== undefined ? { previous_body: input.previousBody } : {}),
      },
      authorityDecision: {
        decision: 'direct_write',
        authority_decision: 'direct',
        reason: 'user_or_agent_confirmed_workspace_write',
        source: 'system',
        provider: null,
        target_kind: 'object_note',
        target_field: targetField,
        policy_version: AUTHORITY_POLICY_VERSION,
      },
      confidence: 'high',
      requiresApproval: false,
      ...directWriteSourceEnvelope(sourceContext),
      dedupeKey: buildOutputDedupeKey({
        teamId: input.teamId,
        targetKind: 'object_note',
        operation: input.operation,
        targetId: input.noteId,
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

async function emitIdentityFacetDirectWriteOutput(input: {
  db: DbTx;
  teamId: string;
  userId: string;
  entityId: string;
  identityFacetId: string;
  identityFacetKind: IdentityFacetKind;
  actor: { kind: ActorKind; userId?: string | null };
  sourceEventId: string | null;
  operation: 'create' | 'update';
  systemEventKind: 'identity_facet_create' | 'identity_facet_update';
  value: string;
  normalizedValue: string;
  provider: string | null;
  externalId: string | null;
  linkedUserId: string | null;
  previous?: {
    value: string;
    normalizedValue: string;
    provider: string | null;
    externalId: string | null;
    linkedUserId: string | null;
  };
}): Promise<void> {
  if (!input.sourceEventId) return;
  await requestBoardQualification(input.db, {
    teamId: input.teamId,
    userId: input.userId,
    entityId: input.entityId,
    sourceEventId: input.sourceEventId,
  });
  const sourceContext = await buildObjectDirectWriteSourceContext({
    db: input.db,
    teamId: input.teamId,
    sourceRawEventId: input.sourceEventId,
  });
  const metrics = {
    target_kind: 'identity_facet',
    operation: input.operation,
    identity_facet_kind: input.identityFacetKind,
    actor_kind: input.actor.kind,
  };
  const [run] = await input.db
    .insert(reconciliationRuns)
    .values({
      teamId: input.teamId,
      trigger: 'raw_event',
      scope: 'identity_facet_direct_write',
      status: 'completed',
      inputFingerprint: reconciliationDedupeKey('identity-facet-direct-write-run', {
        teamId: input.teamId,
        identityFacetId: input.identityFacetId,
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

  const targetField =
    input.operation === 'create' ? '__identity_facet_create__' : '__identity_facet_update__';
  await input.db
    .insert(reconciliationOutputs)
    .values({
      teamId: input.teamId,
      runId: run.id,
      outputKind: 'direct_write',
      targetKind: 'identity_facet',
      operation: input.operation,
      targetId: input.identityFacetId,
      payload: {
        source: 'system',
        system_event_kind: input.systemEventKind,
        entity_id: input.entityId,
        identity_facet_id: input.identityFacetId,
        identity_facet_kind: input.identityFacetKind,
        value: input.value,
        normalized_value: input.normalizedValue,
        provider: input.provider,
        external_id: input.externalId,
        linked_user_id: input.linkedUserId,
        actor_kind: input.actor.kind,
        actor_user_id: input.actor.userId ?? null,
        ...(input.previous
          ? {
              previous: {
                value: input.previous.value,
                normalized_value: input.previous.normalizedValue,
                provider: input.previous.provider,
                external_id: input.previous.externalId,
                linked_user_id: input.previous.linkedUserId,
              },
            }
          : {}),
      },
      authorityDecision: {
        decision: 'direct_write',
        authority_decision: 'direct',
        reason: 'user_or_agent_confirmed_workspace_write',
        source: 'system',
        provider: null,
        target_kind: 'identity_facet',
        target_field: targetField,
        policy_version: AUTHORITY_POLICY_VERSION,
      },
      confidence: 'high',
      requiresApproval: false,
      ...directWriteSourceEnvelope(sourceContext),
      dedupeKey: buildOutputDedupeKey({
        teamId: input.teamId,
        targetKind: 'identity_facet',
        operation: input.operation,
        targetId: input.identityFacetId,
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

async function objectSummaryRefreshTargetsForObject(
  db: Db,
  scope: TeamScopeCore,
  object: Pick<ObjectRow, 'id' | 'type'>,
): Promise<string[]> {
  const ids = new Set([object.id]);
  if (object.type !== 'task' && object.type !== 'follow_up') return [...ids];
  const relationships = await db
    .select({
      fromEntityId: entityRelationships.fromEntityId,
      toEntityId: entityRelationships.toEntityId,
      kind: entityRelationships.kind,
    })
    .from(entityRelationships)
    .where(
      and(
        eq(entityRelationships.teamId, scope.teamId),
        or(
          and(
            eq(entityRelationships.fromEntityId, object.id),
            eq(entityRelationships.kind, 'child'),
          ),
          and(
            eq(entityRelationships.toEntityId, object.id),
            eq(entityRelationships.kind, 'parent'),
          ),
        ),
      ),
    );
  for (const relationship of relationships) {
    ids.add(relationship.kind === 'child' ? relationship.toEntityId : relationship.fromEntityId);
  }
  return [...ids];
}

function refreshObjectAndLinkedParentSummaries(
  db: Db,
  scope: TeamScopeCore,
  object: Pick<ObjectRow, 'id' | 'type'>,
  context: Record<string, unknown>,
): void {
  void (async () => {
    const objectIds = await objectSummaryRefreshTargetsForObject(db, scope, object);
    await Promise.all(
      objectIds.map((objectId) =>
        fireAndForgetObjectSummaryRefresh(db, scope, objectId, {
          ...context,
          objectId,
          changedObjectId: object.id,
        }),
      ),
    );
  })().catch((err: unknown) => {
    summaryRefreshLog.error(
      { err, ...context, objectId: object.id },
      'failed to refresh summaries',
    );
  });
}

function uniqueIds(ids: string[]): string[] {
  return Array.from(new Set(ids));
}

function shouldNotifyObjectDueDateOnUpdate(
  changes: { field: string }[],
  current: Pick<typeof entities.$inferSelect, 'archivedAt' | 'status'>,
  updated: Pick<typeof entities.$inferSelect, 'archivedAt' | 'assigneeUserId' | 'dueAt' | 'status'>,
): boolean {
  if (!updated.dueAt) return false;
  if (
    changes.some((change) => ['canonicalName', 'dueAt', 'assigneeUserId'].includes(change.field))
  ) {
    return true;
  }
  if (changes.some((change) => change.field === 'ownerUserId') && !updated.assigneeUserId) {
    return true;
  }
  if (
    changes.some((change) => change.field === 'archivedAt') &&
    current.archivedAt !== null &&
    updated.archivedAt === null
  ) {
    return true;
  }
  return (
    current.status === 'suggested' &&
    updated.status !== 'suggested' &&
    changes.some((change) => change.field === 'status')
  );
}

async function syncBoardItemDueDatesForObject(
  db: DbOrTx,
  scope: TeamScopeCore,
  object: Pick<typeof entities.$inferSelect, 'id' | 'canonicalName' | 'type' | 'archivedAt'>,
  opts: { actor?: UpdateActor; notifyActive?: boolean } = {},
): Promise<DueDateCalendarSyncResult> {
  const rows = await db
    .select({ item: boardItems, board: boards })
    .from(boardItems)
    .innerJoin(boards, eq(boardItems.boardId, boards.id))
    .where(
      and(
        eq(boardItems.teamId, scope.teamId),
        eq(boardItems.entityId, object.id),
        isNull(boardItems.archivedAt),
      ),
    );
  const results: DueDateCalendarSyncResult[] = [];
  for (const row of rows) {
    results.push(await syncBoardItemDueDateCalendarEvent(db, row.item, object, row.board));
    if (opts.notifyActive && opts.actor) {
      await notifyBoardItemDueDate(db, row.item, object, row.board, opts.actor);
    }
  }
  return mergeDueDateCalendarSyncResults(results);
}

function metadataString(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).replace(/\s+/g, ' ').trim();
  return text || null;
}

export function displayObjectTitle(row: Pick<ObjectRow, 'canonicalName' | 'metadata'>): string {
  const explicit = metadataString(row.metadata, 'display_title');
  const explicitSource = metadataString(row.metadata, 'display_title_canonical_name');
  if (explicit && explicitSource && row.canonicalName === explicitSource) return explicit;

  return row.canonicalName;
}

/** Mutable fields a caller may patch via `updateObject`. */
export interface ObjectPatch {
  canonicalName?: string;
  status?: string;
  stage?: string | null;
  priority?: number | null;
  ownerUserId?: string | null;
  assigneeUserId?: string | null;
  dueAt?: Date | null;
  plannedDate?: string | null;
  aliases?: string[];
  metadata?: Record<string, unknown>;
  archivedAt?: Date | null;
  /** Allowed only on create or on agent-suggested rows that humans accept. */
  type?: ObjectType;
}

type EntityRow = typeof entities.$inferSelect;

const NOTE_AUDIT_FIELDS = ['__note_create__', '__note_update__', '__note_delete__'] as const;
const DISCUSSION_NOTE_LIMIT = 100;
const SUMMARY_RELATIONSHIP_LIMIT = 8;
const DISCUSSION_CHANGE_LIMIT = 100;

async function attachCommentCounts(
  db: Db,
  scope: TeamScopeCore,
  rows: ObjectRow[],
): Promise<ObjectRow[]> {
  if (rows.length === 0) return rows;
  const counts = await db
    .select({
      entityId: objectNotes.entityId,
      count: sql<number>`count(*)::int`,
    })
    .from(objectNotes)
    .where(
      and(
        eq(objectNotes.teamId, scope.teamId),
        inArray(
          objectNotes.entityId,
          rows.map((row) => row.id),
        ),
        isNull(objectNotes.deletedAt),
      ),
    )
    .groupBy(objectNotes.entityId);
  const byId = new Map(counts.map((row) => [row.entityId, row.count]));
  return rows.map((row) => {
    const commentCount = byId.get(row.id) ?? 0;
    return commentCount > 0 ? { ...row, commentCount } : row;
  });
}

function toArray<T>(v: T | T[] | undefined): T[] | undefined {
  if (v === undefined) return undefined;
  return Array.isArray(v) ? v : [v];
}

function nullableUuidCondition(
  column: unknown,
  value: string | null | (string | null)[] | undefined,
): SQL | undefined {
  if (value === undefined) return undefined;
  if (value === null) return isNull(column as never);
  const values = toArray(value) ?? [];
  const uuidValues = values.filter(
    (candidate): candidate is string => typeof candidate === 'string' && UUID_RE.test(candidate),
  );
  const includesNull = values.some((candidate) => candidate === null);
  if (uuidValues.length === 0) return includesNull ? isNull(column as never) : sql`false`;
  const uuidCondition = inArray(column as never, uuidValues);
  return includesNull ? or(isNull(column as never), uuidCondition) : uuidCondition;
}

function taskCategoryCondition(filter: ObjectCountFilter): SQL | undefined {
  const categories = toArray(filter.taskCategory) ?? [];
  if (categories.length === 0) {
    return filter.taskCategoryNull ? isNull(entities.taskCategory) : undefined;
  }
  const categorized = inArray(entities.taskCategory, categories);
  return filter.taskCategoryNull ? or(categorized, isNull(entities.taskCategory)) : categorized;
}

function taskCategoryStatusCondition(filter: ObjectCountFilter): SQL | undefined {
  const statuses = toArray(filter.taskCategoryStatus) ?? [];
  return statuses.length > 0 ? inArray(entities.taskCategoryStatus, statuses) : undefined;
}

function primaryProjectCondition(scope: TeamScopeCore, filter: ObjectCountFilter): SQL | undefined {
  const requestedIds = toArray(filter.primaryProjectId);
  if (!requestedIds || requestedIds.length === 0) return undefined;
  const projectIds = requestedIds.filter((id) => UUID_RE.test(id));
  if (projectIds.length === 0) return sql`false`;
  const idList = sql.join(
    projectIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  return sql`${entities.type} = 'task' AND EXISTS (
    SELECT 1
    FROM entity_relationships AS task_project_rel
    INNER JOIN entities AS primary_project
      ON primary_project.id = task_project_rel.to_entity_id
      AND primary_project.team_id = task_project_rel.team_id
    WHERE task_project_rel.team_id = ${scope.teamId}
      AND task_project_rel.from_entity_id = ${entities.id}
      AND task_project_rel.kind = 'child'
      AND primary_project.type = 'project'
      AND primary_project.merged_into_id IS NULL
      AND primary_project.id IN (${idList})
      AND 1 = (
        SELECT count(*)
        FROM entity_relationships AS candidate_project_rel
        INNER JOIN entities AS candidate_project
          ON candidate_project.id = candidate_project_rel.to_entity_id
          AND candidate_project.team_id = candidate_project_rel.team_id
        WHERE candidate_project_rel.team_id = task_project_rel.team_id
          AND candidate_project_rel.from_entity_id = task_project_rel.from_entity_id
          AND candidate_project_rel.kind = 'child'
          AND candidate_project.type = 'project'
          AND candidate_project.merged_into_id IS NULL
      )
  )`;
}

function objectSearchTokens(query: string): string[] {
  return query
    .toLowerCase()
    .replace(/['"]/g, '')
    .split(/[^\p{L}\p{N}]+/u)
    .map((token) => token.trim())
    .filter(Boolean)
    .slice(0, 8);
}

function objectTokenSearchCondition(token: string): SQL {
  const exact = token.toLowerCase();
  const prefix = `${escapeLike(exact)}%`;
  const contains = likePattern(exact);
  const tsPrefix = `${exact}:*`;
  return sql`(
    lower(${entities.canonicalName}) = ${exact}
    OR lower(${entities.canonicalName}) LIKE ${prefix} ESCAPE '\\'
    OR to_tsvector('simple', ${entities.canonicalName}) @@ to_tsquery('simple', ${tsPrefix})
    OR lower(${entities.type}::text) = ${exact}
    OR lower(${entities.status}) = ${exact}
    OR lower(coalesce(${entities.stage}, '')) = ${exact}
    OR lower(replace(coalesce(${entities.taskCategory}, 'uncategorized'), '_', ' ')) LIKE ${contains} ESCAPE '\\'
    OR EXISTS (
      SELECT 1
      FROM jsonb_array_elements_text(${entities.aliases}) AS alias(value)
      WHERE lower(alias.value) = ${exact}
        OR lower(alias.value) LIKE ${prefix} ESCAPE '\\'
        OR to_tsvector('simple', alias.value) @@ to_tsquery('simple', ${tsPrefix})
    )
    OR lower(${entities.metadata}::text) LIKE ${contains} ESCAPE '\\'
  )`;
}

function objectSearchCondition(query: string, tokens: string[]): SQL {
  const exact = query.toLowerCase();
  const exactAlias = sql`EXISTS (
    SELECT 1
    FROM jsonb_array_elements_text(${entities.aliases}) AS alias(value)
    WHERE lower(alias.value) = ${exact}
  )`;
  if (tokens.length === 1) return objectTokenSearchCondition(tokens[0] ?? query);
  return sql`(
    (${and(...tokens.map(objectTokenSearchCondition))})
    OR ${exactAlias}
  )`;
}

const objectActivityRankSql = sql`case when lower(${entities.status}) in (${sql.join(
  CLOSED_OBJECT_STATUSES.map((status) => sql`${status}`),
  sql`, `,
)}) then 0 else 1 end`;
// Date cursors carry milliseconds. Use the same precision for ordering and seek comparisons.
const objectActivityUpdatedAt = sql`date_trunc('milliseconds', ${entities.updatedAt})`;

function objectListOrder(filter: Pick<ObjectListFilter, 'order'>): SQL[] {
  if (filter.order === 'active') {
    return [desc(objectActivityRankSql), desc(objectActivityUpdatedAt), desc(entities.id)];
  }
  if (filter.order === 'due') {
    return [
      sql`(${entities.dueAt} IS NULL) ASC`,
      asc(entities.dueAt),
      desc(entities.updatedAt),
      desc(entities.id),
    ];
  }
  return [desc(entities.updatedAt), desc(entities.id)];
}

function objectListConditions(scope: TeamScopeCore, filter: ObjectCountFilter = {}): SQL[] {
  const conds = [eq(entities.teamId, scope.teamId), isNull(entities.mergedIntoId)];

  const ids = toArray(filter.id);
  if (ids && ids.length > 0) {
    const validIds = ids.filter((id) => UUID_RE.test(id));
    conds.push(validIds.length > 0 ? inArray(entities.id, validIds) : sql`false`);
  }

  const types = toArray(filter.type);
  if (types && types.length > 0) conds.push(inArray(entities.type, types));

  const statuses = toArray(filter.status);
  if (statuses && statuses.length > 0) conds.push(inArray(entities.status, statuses));

  const excludedStatuses = toArray(filter.statusNot);
  if (excludedStatuses && excludedStatuses.length > 0) {
    conds.push(notInArray(entities.status, excludedStatuses));
  }

  const caseInsensitiveExcludedStatuses = toArray(filter.statusNotCaseInsensitive);
  if (caseInsensitiveExcludedStatuses && caseInsensitiveExcludedStatuses.length > 0) {
    conds.push(
      sql`lower(${entities.status}) NOT IN (${sql.join(
        caseInsensitiveExcludedStatuses.map((status) => sql`${status.toLowerCase()}`),
        sql`, `,
      )})`,
    );
  }

  const stages = toArray(filter.stage);
  if (stages && stages.length > 0) {
    // `stage` is nullable — only filter when caller asked for non-null stages.
    conds.push(inArray(entities.stage, stages));
  }

  const priorities = toArray(filter.priority);
  if (filter.priorityNull) conds.push(isNull(entities.priority));
  else if (priorities && priorities.length > 0) conds.push(inArray(entities.priority, priorities));

  const ownerCondition = nullableUuidCondition(entities.ownerUserId, filter.ownerUserId);
  if (ownerCondition) conds.push(ownerCondition);

  const assigneeCondition = nullableUuidCondition(entities.assigneeUserId, filter.assigneeUserId);
  if (assigneeCondition) conds.push(assigneeCondition);

  const categoryCondition = taskCategoryCondition(filter);
  if (categoryCondition) {
    conds.push(eq(entities.type, 'task'));
    conds.push(categoryCondition);
  }
  const categoryStatusCondition = taskCategoryStatusCondition(filter);
  if (categoryStatusCondition) {
    conds.push(eq(entities.type, 'task'));
    conds.push(categoryStatusCondition);
  }
  if (filter.taskCategoryBackfillEligible) {
    conds.push(eq(entities.type, 'task'));
    conds.push(
      sql`(${entities.taskCategoryMode} is null or ${entities.taskCategoryMode} <> 'manual')`,
    );
    conds.push(
      sql`(${entities.taskCategoryStatus} is null or ${entities.taskCategoryStatus} = 'failed')`,
    );
  }
  if (filter.taskCategoryUpdatedAfter) {
    conds.push(gt(entities.taskCategoryUpdatedAt, filter.taskCategoryUpdatedAfter));
  }

  const projectCondition = primaryProjectCondition(scope, filter);
  if (projectCondition) conds.push(projectCondition);

  if (filter.dueNull) conds.push(isNull(entities.dueAt));
  if (filter.dueBefore) conds.push(lt(entities.dueAt, filter.dueBefore));
  if (filter.dueAfter) conds.push(gte(entities.dueAt, filter.dueAfter));
  conds.push(...dueDateRangeConditions(entities.dueAt, filter.dueDateRange));
  if (filter.createdBefore) conds.push(lt(entities.createdAt, filter.createdBefore));
  if (filter.createdAfter) conds.push(gte(entities.createdAt, filter.createdAfter));
  if (filter.updatedBefore) conds.push(lt(entities.updatedAt, filter.updatedBefore));
  if (filter.updatedAfter) conds.push(gte(entities.updatedAt, filter.updatedAfter));

  if (filter.archived === true) conds.push(isNotNull(entities.archivedAt));
  else if (filter.archived !== undefined) conds.push(isNull(entities.archivedAt));

  const query = filter.query?.trim();
  if (query) {
    const tokens = objectSearchTokens(query);
    if (tokens.length > 0) conds.push(objectSearchCondition(tokens.join(' '), tokens));
  }

  return conds;
}

export async function countObjects(
  db: Db,
  scope: TeamScopeCore,
  filter: ObjectCountFilter = {},
): Promise<number> {
  await scope.requireMembership();
  const rows = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(entities)
    .where(and(...objectListConditions(scope, filter)));
  return rows[0]?.total ?? 0;
}

export async function getTaskCategoryFilterRefreshState(
  db: Db,
  scope: TeamScopeCore,
  filter: ObjectCountFilter,
  categoryKeys: readonly TaskCategoryFilterKey[],
  baselineToken?: string,
): Promise<TaskCategoryFilterRefreshState> {
  await scope.requireMembership();
  const { taskCategory: _category, taskCategoryNull: _categoryNull, ...baseFilter } = filter;
  const conditions = objectListConditions(scope, {
    ...baseFilter,
    type: 'task',
  });
  const pendingQuery = db
    .select({ id: entities.id })
    .from(entities)
    .where(and(...conditions, eq(entities.taskCategoryStatus, 'pending')))
    .limit(1);
  return readTaskCategoryFilterRefreshState(
    db,
    scope.teamId,
    categoryKeys,
    pendingQuery,
    baselineToken,
  );
}

export async function listObjects(
  db: Db,
  scope: TeamScopeCore,
  filter: ObjectListFilter = {},
): Promise<ObjectRow[]> {
  const role = await scope.requireMembership();
  const conds = objectListConditions(scope, filter);

  const activeCursor = filter.order === 'active' ? decodeCursor(filter.cursor) : null;
  const cursorSql =
    activeCursor?.rank !== undefined
      ? sql`(${objectActivityRankSql}, ${objectActivityUpdatedAt}, ${entities.id}) < (${activeCursor.rank}, ${activeCursor.at}::timestamptz, ${activeCursor.id}::uuid)`
      : cursorCondition(filter.cursor, entities.updatedAt, entities.id);
  if (cursorSql) conds.push(cursorSql);

  const limit = Math.min(Math.max(filter.limit ?? 100, 1), OBJECT_QUERY_LIMIT_MAX);
  const offset = Math.max(filter.offset ?? 0, 0);

  const rows = await db
    .select()
    .from(entities)
    .where(and(...conds))
    .orderBy(...objectListOrder(filter))
    .limit(limit)
    .offset(offset);
  const objects = rows.map(toObjectRow);
  const statusSources = await taskStatusSources(
    db,
    scope.teamId,
    scope.userId,
    role,
    objects.filter((o) => o.type === 'task').map((o) => o.id),
  );
  for (const object of objects) {
    const source = statusSources.get(object.id);
    if (source) object.statusSource = source;
  }
  return attachCommentCounts(db, scope, objects);
}

export async function listObjectsLinkedToIntegration(
  db: Db,
  scope: TeamScopeCore,
  input: { provider: string; ids: string[] },
): Promise<{ id: string; integrationExternalId: string | null }[]> {
  await scope.requireMembership();
  const ids = [...new Set(input.ids.filter((id) => id.length > 0))];
  if (ids.length === 0) return [];
  const uuidIds = ids.filter((id) => UUID_RE.test(id));
  const metadataMatch = and(
    sql`(${entities.metadata} ->> 'integration_provider') = ${input.provider}`,
    inArray(sql`(${entities.metadata} ->> 'integration_external_id')`, ids),
  );
  const match =
    uuidIds.length > 0 ? or(inArray(entities.id, uuidIds), metadataMatch) : metadataMatch;
  return db
    .select({
      id: entities.id,
      integrationExternalId: sql<string | null>`${entities.metadata} ->> 'integration_external_id'`,
    })
    .from(entities)
    .where(and(eq(entities.teamId, scope.teamId), isNull(entities.mergedIntoId), match))
    .limit(Math.min(Math.max(ids.length, 1), OBJECT_QUERY_LIMIT_MAX));
}

export async function searchObjects(
  db: Db,
  scope: TeamScopeCore,
  filter: ObjectSearchFilter,
): Promise<ObjectRow[]> {
  await scope.requireMembership();
  const conds = objectListConditions(scope, filter);

  const query = filter.query.trim();
  const tokens = objectSearchTokens(query);
  if (tokens.length === 0) return [];
  const searchText = tokens.join(' ');

  const limit = Math.min(Math.max(filter.limit ?? 100, 1), OBJECT_QUERY_LIMIT_MAX);
  const exact = searchText.toLowerCase();
  const prefix = `${escapeLike(exact)}%`;
  const rows = await db
    .select()
    .from(entities)
    .where(and(...conds))
    .orderBy(
      sql`CASE
        WHEN lower(${entities.canonicalName}) = ${exact} THEN 0
        WHEN lower(${entities.canonicalName}) LIKE ${prefix} ESCAPE '\\' THEN 1
        ELSE 2
      END`,
      desc(entities.updatedAt),
    )
    .limit(limit);
  return attachCommentCounts(db, scope, rows.map(toObjectRow));
}

export interface ObjectDetail extends ObjectRow {
  notes: {
    id: string;
    body: string;
    authorUserId: string | null;
    authorName?: string | null;
    createdAt: Date;
    updatedAt: Date;
    mentions?: {
      kind: 'user' | 'agent';
      mentionedUserId: string | null;
      startOffset: number;
      endOffset: number;
    }[];
  }[];
  /** Set when the object has more notes than `notes` holds; pages the `notes` section. */
  olderNotesCursor?: string | null;
  relationships: {
    id: string;
    direction: 'out' | 'in';
    kind: string;
    otherId: string;
    otherName: string;
    otherType: ObjectType;
  }[];
  recentChanges: {
    id: string;
    field: string;
    actorKind: ActorKind;
    actorUserId: string | null;
    actorName?: string | null;
    previousValue: unknown;
    newValue: unknown;
    status: 'applied' | 'suggested' | 'rejected';
    note: string | null;
    changedAt: Date;
  }[];
  identityFacets: IdentityFacetRow[];
  openTasks: ObjectRow[];
  connectedWork: {
    openTasks: ObjectRow[];
    recentTasks: ObjectRow[];
    openTaskCount: number;
    doneTaskCount: number;
    calendarEvents: {
      id: string;
      title: string;
      startAt: Date;
      endAt: Date;
      allDay?: boolean;
      timezone?: string;
      showAs: string;
    }[];
    timelineEvents: ObjectDetailContract['connectedWork']['timelineEvents'];
    objects: {
      id: string;
      canonicalName: string;
      type: ObjectType;
      factCount: number;
    }[];
    boards: {
      boardId: string;
      boardName: string;
      itemId: string;
      laneName: string | null;
      dueAt: Date | null;
      priority: number | null;
      nextStep: string | null;
      notes: string | null;
    }[];
    pendingApprovals: {
      suggestionId: string;
      itemId: string;
      title: string;
      operation: string;
      targetKind: string;
      createdAt: Date;
    }[];
    documents: {
      id: string;
      name: string;
      fileKind: string;
      updatedAt: Date;
    }[];
    links: {
      id: string;
      canonicalName: string;
      canonicalUrl: string | null;
      displayUrl: string | null;
      domain: string | null;
      provider: string | null;
      updatedAt: Date;
    }[];
    capturedFiles: {
      id: string;
      name: string;
      contentType: string | null;
      sourceRawEventId: string | null;
      updatedAt: Date;
    }[];
  };
  provenance: {
    whyThisExists: ObjectProvenanceEntry[];
    whatChangedIt: ObjectProvenanceEntry[];
    relatedEvidence: ObjectProvenanceEntry[];
  };
  summary: ObjectSummaryView | null;
  /** Count of object_changes and notes since the caller's last visit. */
  newSinceLastVisit: number;
  lastVisitedAt: Date | null;
}

export interface ObjectProvenanceEvidence {
  rawEventId: string;
  quote: string | null;
  source: string;
  contentText: string | null;
  occurredAt: Date;
}

export interface ObjectProvenanceEntry {
  id: string;
  title: string;
  reason: string | null;
  operation: string;
  targetKind: string;
  createdAt: Date;
  evidence: ObjectProvenanceEvidence[];
}

export interface ObjectNotePreview {
  id: string;
  body: string;
  authorUserId: string | null;
  createdAt: Date;
  updatedAt: Date;
  object: ObjectRow;
}

export interface ObjectSummarySearchRow {
  entityId: string;
  plainText: string;
  updatedAt: Date;
}

export type ObjectSection = 'events' | 'facts' | 'changes' | 'tasks' | 'relationships' | 'notes';

export interface ObjectSectionPage {
  items: unknown[];
  nextCursor: string | null;
}

function rawEventVisibility(scope: TeamScopeCore) {
  return rawEventVisibleToUser(scope.userId);
}

function objectNamesForMatching(object: Pick<ObjectRow, 'canonicalName' | 'aliases'>): string[] {
  return Array.from(new Set([object.canonicalName, ...object.aliases].map((name) => name.trim())))
    .filter((name) => name.length >= 2)
    .slice(0, 8);
}

const OBJECT_SEARCH_STOP_WORDS = new Set([
  'about',
  'after',
  'before',
  'board',
  'done',
  'follow',
  'from',
  'meeting',
  'object',
  'project',
  'status',
  'task',
  'that',
  'this',
  'todo',
  'with',
  'work',
]);

function objectEvidenceTokens(object: Pick<ObjectRow, 'canonicalName' | 'aliases'>): string[] {
  const tokens = new Set<string>();
  for (const value of [object.canonicalName, ...object.aliases]) {
    for (const token of value.toLowerCase().split(/[^a-z0-9]+/)) {
      if (token.length < 4) continue;
      if (/^\d+$/.test(token)) continue;
      if (OBJECT_SEARCH_STOP_WORDS.has(token)) continue;
      tokens.add(token);
    }
  }
  return [...tokens].slice(0, 10);
}

function objectContentMatchCondition(
  column: unknown,
  names: readonly string[],
  tokens: readonly string[],
): SQL | undefined {
  const exactMatch = likeMentionCondition(column, names);
  const tokenGroupMatches: SQL[] = [];
  for (let left = 0; left < tokens.length; left += 1) {
    const leftToken = tokens[left];
    if (!leftToken) continue;
    for (let middle = left + 1; middle < tokens.length; middle += 1) {
      const middleToken = tokens[middle];
      if (!middleToken) continue;
      for (let right = middle + 1; right < tokens.length; right += 1) {
        const rightToken = tokens[right];
        if (!rightToken) continue;
        const groupMatch = and(
          sql`lower(${column as never}) LIKE ${likePattern(leftToken)} ESCAPE '\\'`,
          sql`lower(${column as never}) LIKE ${likePattern(middleToken)} ESCAPE '\\'`,
          sql`lower(${column as never}) LIKE ${likePattern(rightToken)} ESCAPE '\\'`,
        );
        if (groupMatch) tokenGroupMatches.push(groupMatch);
      }
    }
  }
  if (exactMatch && tokenGroupMatches.length > 0) return or(exactMatch, ...tokenGroupMatches);
  if (exactMatch) return exactMatch;
  return tokenGroupMatches.length > 0 ? or(...tokenGroupMatches) : undefined;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function textMentionsToken(text: string, token: string): boolean {
  return new RegExp(`(^|[^a-z0-9])${escapeRegex(token)}([^a-z0-9]|$)`, 'i').test(text);
}

function textMatchesObjectSearch(
  text: string,
  names: readonly string[],
  tokens: readonly string[],
): boolean {
  if (textMentionsAnyValue(text, names)) return true;
  let matches = 0;
  for (const token of tokens) {
    if (!textMentionsToken(text, token)) continue;
    matches += 1;
    if (matches >= 3) return true;
  }
  return false;
}

function jsonishText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function calendarVisibleToScope(scope: TeamScopeCore): SQL {
  return sql`(
    ${calendarEvents.visibility} = 'team'
    OR ${calendarEvents.createdByUserId} = ${scope.userId}
    OR (
      ${calendarEvents.visibility} = 'specific_users'
      AND ${scope.userId} = ANY(${calendarEvents.visibilityUserIds})
    )
  )`;
}

function documentVisibleToScope(scope: TeamScopeCore): SQL {
  return sql`(
    ${documents.visibility} = 'team'
    OR (${documents.visibility} = 'private' AND ${documents.ownerUserId} = ${scope.userId})
    OR (
      ${documents.visibility} = 'specific_users'
      AND ${scope.userId} = ANY(${documents.visibilityUserIds})
    )
  )`;
}

function suggestionVisibleToScope(scope: TeamScopeCore): SQL {
  return sql`(
    ${agentSuggestions.visibility} = 'team'
    OR (
      ${agentSuggestions.visibility} = 'private'
      AND ${agentSuggestions.visibilityOwnerUserId} = ${scope.userId}
    )
    OR (
      ${agentSuggestions.visibility} = 'specific_users'
      AND ${scope.userId} = ANY(${agentSuggestions.visibilityUserIds})
    )
  )`;
}

function artifactAssociationVisibleToScope(scope: TeamScopeCore): SQL {
  return sql`(
    (
      ${artifactEvidenceAssociations.visibility} = 'team'
      OR (
        ${artifactEvidenceAssociations.visibility} = 'private'
        AND ${artifactEvidenceAssociations.visibilityOwnerUserId} = ${scope.userId}
      )
      OR (
        ${artifactEvidenceAssociations.visibility} = 'specific_users'
        AND ${scope.userId} = ANY(${artifactEvidenceAssociations.visibilityUserIds})
      )
    )
    AND (
      ${artifactEvidenceAssociations.visibilityFloor} = 'team'
      OR (
        ${artifactEvidenceAssociations.visibilityFloor} = 'private'
        AND ${artifactEvidenceAssociations.visibilityFloorOwnerUserId} = ${scope.userId}
      )
      OR (
        ${artifactEvidenceAssociations.visibilityFloor} = 'specific_users'
        AND ${scope.userId} = ANY(${artifactEvidenceAssociations.visibilityFloorUserIds})
      )
    )
  )`;
}

async function artifactAssociatedRawEventIds(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
): Promise<string[]> {
  const rows = await db
    .select({
      rawEventId: sql<string>`COALESCE(${artifactEvidenceAssociations.rawEventId}, ${reconciliationEvidence.rawEventId})`,
    })
    .from(artifactEvidenceAssociations)
    .innerJoin(
      artifactClusters,
      and(
        eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
        eq(artifactClusters.teamId, scope.teamId),
      ),
    )
    .innerJoin(
      reconciliationEvidence,
      and(
        eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
        eq(reconciliationEvidence.teamId, scope.teamId),
      ),
    )
    .where(
      and(
        eq(artifactEvidenceAssociations.teamId, scope.teamId),
        eq(artifactClusters.canonicalEntityId, entityId),
        isNull(artifactClusters.archivedAt),
        artifactAssociationVisibleToScope(scope),
      ),
    )
    .orderBy(desc(artifactEvidenceAssociations.createdAt), desc(artifactEvidenceAssociations.id))
    .limit(100);
  return Array.from(new Set(rows.map((row) => row.rawEventId).filter(Boolean)));
}

function artifactAssociatedRawEventCondition(db: Db, scope: TeamScopeCore, entityId: string): SQL {
  return exists(
    db
      .select({ id: artifactEvidenceAssociations.id })
      .from(artifactEvidenceAssociations)
      .innerJoin(
        artifactClusters,
        and(
          eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
          eq(artifactClusters.teamId, scope.teamId),
        ),
      )
      .innerJoin(
        reconciliationEvidence,
        and(
          eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
          eq(reconciliationEvidence.teamId, scope.teamId),
        ),
      )
      .where(
        and(
          eq(artifactEvidenceAssociations.teamId, scope.teamId),
          eq(artifactClusters.canonicalEntityId, entityId),
          isNull(artifactClusters.archivedAt),
          artifactAssociationVisibleToScope(scope),
          sql`COALESCE(${artifactEvidenceAssociations.rawEventId}, ${reconciliationEvidence.rawEventId}) = ${rawEvents.id}`,
        ),
      ),
  );
}

function emptyObjectProvenance(): ObjectDetail['provenance'] {
  return { whyThisExists: [], whatChangedIt: [], relatedEvidence: [] };
}

function provenanceEntryKey(
  row: Pick<ObjectProvenanceEntry, 'id' | 'operation' | 'targetKind'>,
): string {
  return `${row.id}:${row.operation}:${row.targetKind}`;
}

async function getObjectProvenance(
  db: Db,
  scope: TeamScopeCore,
  object: Pick<ObjectRow, 'id' | 'metadata'>,
  timelineEvents: ObjectDetail['connectedWork']['timelineEvents'] = [],
): Promise<ObjectDetail['provenance']> {
  const agentSuggestionItemId = metadataString(object.metadata, 'agent_suggestion_item_id');
  const payloadMention = likePattern(object.id);
  const objectMatchConditions: SQL[] = [
    eq(agentSuggestionItems.targetId, object.id),
    eq(agentSuggestionItems.resultId, object.id),
    sql`${agentSuggestionItems.proposedPayload}::text LIKE ${payloadMention}`,
  ];
  if (agentSuggestionItemId) {
    objectMatchConditions.push(eq(agentSuggestionItems.id, agentSuggestionItemId));
  }
  const rows = await db
    .select({
      suggestionId: agentSuggestions.id,
      suggestionTitle: agentSuggestions.title,
      suggestionReason: agentSuggestions.reason,
      suggestionCreatedAt: agentSuggestions.createdAt,
      itemId: agentSuggestionItems.id,
      operation: agentSuggestionItems.operation,
      targetKind: agentSuggestionItems.targetKind,
      targetId: agentSuggestionItems.targetId,
      resultId: agentSuggestionItems.resultId,
      itemTitle: agentSuggestionItems.title,
      itemMetadata: agentSuggestionItems.metadata,
      proposedPayload: agentSuggestionItems.proposedPayload,
      bundleEvidenceCount: sql<number>`(
        SELECT COUNT(*)::int
        FROM agent_suggestion_evidence AS all_evidence
        WHERE all_evidence.suggestion_id = ${agentSuggestionItems.suggestionId}
          AND all_evidence.team_id = ${scope.teamId}
      )`,
      rawEventId: agentSuggestionEvidence.rawEventId,
      quote: agentSuggestionEvidence.quote,
      source: displaySourceSql(),
      contentText: rawEvents.contentText,
      occurredAt: rawEvents.occurredAt,
    })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .innerJoin(
      agentSuggestionEvidence,
      eq(agentSuggestionEvidence.suggestionId, agentSuggestions.id),
    )
    .innerJoin(rawEvents, eq(rawEvents.id, agentSuggestionEvidence.rawEventId))
    .where(
      and(
        eq(agentSuggestions.teamId, scope.teamId),
        eq(agentSuggestionItems.teamId, scope.teamId),
        eq(agentSuggestionEvidence.teamId, scope.teamId),
        eq(rawEvents.teamId, scope.teamId),
        eq(agentSuggestionItems.status, 'accepted'),
        suggestionVisibleToScope(scope),
        rawEventVisibility(scope),
        sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
        or(...objectMatchConditions),
      ),
    )
    .orderBy(desc(agentSuggestions.createdAt), desc(rawEvents.occurredAt), desc(rawEvents.id))
    .limit(80);

  const byItem = new Map<string, ObjectProvenanceEntry>();
  const rowsByItemId = new Map<string, typeof rows>();
  for (const row of rows) {
    rowsByItemId.set(row.itemId, [...(rowsByItemId.get(row.itemId) ?? []), row]);
  }
  const outputRawEventIdsByItemId = await sourceRefRawEventIdsBySuggestionItem(db, scope, rows);
  for (const itemRows of rowsByItemId.values()) {
    const firstRow = itemRows[0];
    const outputRawEventIds = firstRow ? outputRawEventIdsByItemId.get(firstRow.itemId) : undefined;
    const relevantRows = relevantSuggestionEvidenceRows(itemRows, outputRawEventIds);
    for (const row of relevantRows) {
      const id = row.itemId;
      const existing =
        byItem.get(id) ??
        ({
          id,
          title: row.itemTitle || row.suggestionTitle,
          reason: row.suggestionReason,
          operation: row.operation,
          targetKind: row.targetKind,
          createdAt: row.suggestionCreatedAt,
          evidence: [],
        } satisfies ObjectProvenanceEntry);
      if (!existing.evidence.some((ev) => ev.rawEventId === row.rawEventId)) {
        existing.evidence.push({
          rawEventId: row.rawEventId,
          quote: row.quote,
          source: row.source,
          contentText: readableAgentContent(row.contentText),
          occurredAt: row.occurredAt,
        });
      }
      byItem.set(id, existing);
    }
  }

  const provenance = emptyObjectProvenance();
  const usedRelated = new Set<string>();
  for (const entry of byItem.values()) {
    if (
      entry.operation === 'create' &&
      (entry.targetKind === 'object' || entry.targetKind === 'task')
    ) {
      provenance.whyThisExists.push(entry);
      continue;
    }
    provenance.whatChangedIt.push(entry);
    for (const evidence of entry.evidence) usedRelated.add(evidence.rawEventId);
  }
  for (const entry of provenance.whyThisExists) {
    for (const evidence of entry.evidence) usedRelated.add(evidence.rawEventId);
  }

  for (const event of timelineEvents) {
    if (usedRelated.has(event.id)) continue;
    provenance.relatedEvidence.push({
      id: `observed:${event.id}`,
      title: objectProvenancePreview(event.contentText),
      reason: 'Observed through connected work and concrete object evidence.',
      operation: 'observed',
      targetKind: 'raw_event',
      createdAt: event.occurredAt,
      evidence: [
        {
          rawEventId: event.id,
          quote: null,
          source: event.source,
          contentText: objectProvenancePreview(event.contentText, 320),
          occurredAt: event.occurredAt,
        },
      ],
    });
  }

  const sortEntries = (entries: ObjectProvenanceEntry[]) =>
    entries
      .filter(
        (entry, index, list) =>
          list.findIndex((other) => provenanceEntryKey(other) === provenanceEntryKey(entry)) ===
          index,
      )
      .sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime());
  return {
    whyThisExists: sortEntries(provenance.whyThisExists),
    whatChangedIt: sortEntries(provenance.whatChangedIt),
    relatedEvidence: sortEntries(provenance.relatedEvidence).slice(0, 8),
  };
}

function objectProvenancePreview(contentText: string | null, maxChars = 160): string {
  const cleaned = (contentText ?? 'Related source event').replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) return 'Related source event';
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, Math.max(0, maxChars - 3))}...`;
}

function reconciliationOutputCitesAnyRawEventId(rawEventIds: string[]): SQL {
  const sourceRefIdList = sql.join(
    rawEventIds.map((id) => sql`${id}`),
    sql`, `,
  );
  return sql`EXISTS (
    SELECT 1
    FROM jsonb_array_elements(${reconciliationOutputs.sourceRefs}) AS source_ref
    WHERE source_ref ->> 'rawEventId' IN (${sourceRefIdList})
  )`;
}

export async function getObjectSectionPage(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
  section: ObjectSection,
  args: { limit?: number; cursor?: string | null } = {},
): Promise<ObjectSectionPage | null> {
  await scope.requireMembership();
  if (!UUID_RE.test(entityId)) return null;
  const exists = await db
    .select({ id: entities.id, canonicalName: entities.canonicalName, aliases: entities.aliases })
    .from(entities)
    .where(
      and(
        eq(entities.id, entityId),
        eq(entities.teamId, scope.teamId),
        isNull(entities.mergedIntoId),
      ),
    )
    .limit(1);
  if (!exists[0]) return null;

  const limit = Math.min(Math.max(args.limit ?? 20, 1), 100);
  if (section === 'notes') {
    const cursorSql = cursorCondition(args.cursor, objectNotes.createdAt, objectNotes.id);
    const rows = await listDiscussionNotes(db, scope, entityId, limit + 1, cursorSql);
    const page = pageWindow(rows, limit, (row) => ({
      at: row.createdAt.toISOString(),
      id: row.id,
    }));
    return { ...page, items: page.items.map(({ total: _total, ...note }) => note) };
  }
  if (section === 'changes') {
    const cursorSql = cursorCondition(args.cursor, objectChanges.changedAt, objectChanges.id);
    const rows = await db
      .select({
        id: objectChanges.id,
        field: objectChanges.field,
        actorKind: objectChanges.actorKind,
        actorUserId: objectChanges.actorUserId,
        previousValue: objectChanges.previousValue,
        newValue: objectChanges.newValue,
        status: objectChanges.status,
        note: objectChanges.note,
        changedAt: objectChanges.changedAt,
      })
      .from(objectChanges)
      .where(
        and(
          eq(objectChanges.teamId, scope.teamId),
          eq(objectChanges.entityId, entityId),
          ...(cursorSql ? [cursorSql] : []),
        ),
      )
      .orderBy(desc(objectChanges.changedAt), desc(objectChanges.id))
      .limit(limit + 1);
    return pageWindow(rows, limit, (row) => ({ at: row.changedAt.toISOString(), id: row.id }));
  }
  if (section === 'tasks') {
    const taskIds = await listExplicitlyLinkedTaskIds(db, scope, entityId);
    if (taskIds.length === 0) return { items: [], nextCursor: null };
    const cursorSql = cursorCondition(args.cursor, entities.updatedAt, entities.id);
    const rows = await db
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.teamId, scope.teamId),
          inArray(entities.id, taskIds),
          inArray(entities.type, [...CONNECTED_TASK_TYPES]),
          isNull(entities.archivedAt),
          isNull(entities.mergedIntoId),
          ne(entities.status, 'done'),
          ne(entities.status, 'cancelled'),
          ...(cursorSql ? [cursorSql] : []),
        ),
      )
      .orderBy(desc(entities.updatedAt), desc(entities.id))
      .limit(limit + 1);
    return pageWindow(rows.map(toObjectRow), limit, (row) => ({
      at: row.updatedAt.toISOString(),
      id: row.id,
    }));
  }
  if (section === 'relationships') {
    const cursorSql = cursorCondition(
      args.cursor,
      entityRelationships.createdAt,
      entityRelationships.id,
    );
    const isOut = sql`${entityRelationships.fromEntityId} = ${entityId}`;
    const rows = await db
      .select({
        id: entityRelationships.id,
        direction: sql<'out' | 'in'>`CASE WHEN ${isOut} THEN 'out' ELSE 'in' END`,
        kind: entityRelationships.kind,
        otherId: entities.id,
        otherName: entities.canonicalName,
        otherType: entities.type,
        createdAt: entityRelationships.createdAt,
      })
      .from(entityRelationships)
      .innerJoin(
        entities,
        sql`${entities.id} = CASE WHEN ${isOut} THEN ${entityRelationships.toEntityId} ELSE ${entityRelationships.fromEntityId} END`,
      )
      .where(
        and(
          eq(entityRelationships.teamId, scope.teamId),
          or(isOut, eq(entityRelationships.toEntityId, entityId)),
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
          ...(cursorSql ? [cursorSql] : []),
        ),
      )
      .orderBy(desc(entityRelationships.createdAt), desc(entityRelationships.id))
      .limit(limit + 1);
    return pageWindow(rows, limit, (row) => ({ at: row.createdAt.toISOString(), id: row.id }));
  }
  if (section === 'facts') {
    const cursorSql = cursorCondition(
      args.cursor,
      rawEvents.occurredAt,
      factsTable.id,
      sql`${factsTable} INNER JOIN ${rawEvents} ON ${rawEvents.id} = ${factsTable.rawEventId}`,
    );
    const rows = await db
      .select({
        id: factsTable.id,
        statement: factsTable.statement,
        confidence: factsTable.confidence,
        rawEventId: factsTable.rawEventId,
        extractedAt: factsTable.extractedAt,
        occurredAt: rawEvents.occurredAt,
        source: displaySourceSql(),
        sharedObjects: sql<
          { id: string; canonicalName: string; type: ObjectType; role: string }[]
        >`coalesce(
          (
            select json_agg(
              json_build_object(
                'id', shared_objects.id,
                'canonicalName', shared_objects.canonical_name,
                'type', shared_objects.type,
                'role', shared_objects.role
              )
              order by shared_objects.canonical_name, shared_objects.id
            )
            from (
              select
                shared_entities.id,
                shared_entities.canonical_name,
                shared_entities.type,
                string_agg(
                  distinct shared_fact_entities.role::text,
                  ', '
                  order by shared_fact_entities.role::text
                ) as role
              from fact_entities shared_fact_entities
              inner join entities shared_entities
                on shared_entities.id = shared_fact_entities.entity_id
              where shared_fact_entities.fact_id = ${factsTable.id}
                and shared_fact_entities.entity_id <> ${entityId}
                and shared_entities.team_id = ${scope.teamId}
                and shared_entities.merged_into_id is null
              group by shared_entities.id, shared_entities.canonical_name, shared_entities.type
            )
            shared_objects
          ),
          '[]'::json
        )`,
      })
      .from(factEntities)
      .innerJoin(factsTable, eq(factsTable.id, factEntities.factId))
      .innerJoin(rawEvents, eq(rawEvents.id, factsTable.rawEventId))
      .where(
        and(
          eq(factEntities.entityId, entityId),
          eq(factsTable.teamId, scope.teamId),
          eq(rawEvents.teamId, scope.teamId),
          rawEventVisibility(scope),
          ...(cursorSql ? [cursorSql] : []),
        ),
      )
      .orderBy(desc(rawEvents.occurredAt), desc(factsTable.id))
      .limit(limit + 1);
    return pageWindow(rows, limit, (row) => ({ at: row.occurredAt.toISOString(), id: row.id }));
  }

  const objectForMatching = exists[0];
  const names = objectNamesForMatching({
    canonicalName: objectForMatching.canonicalName,
    aliases: stringArrayFromUnknown(objectForMatching.aliases),
  });
  const tokens = objectEvidenceTokens({
    canonicalName: objectForMatching.canonicalName,
    aliases: stringArrayFromUnknown(objectForMatching.aliases),
  });
  const factRawEventRows = await db
    .select({ rawEventId: factsTable.rawEventId })
    .from(factEntities)
    .innerJoin(factsTable, eq(factsTable.id, factEntities.factId))
    .innerJoin(rawEvents, eq(rawEvents.id, factsTable.rawEventId))
    .where(
      and(
        eq(factEntities.entityId, entityId),
        eq(factsTable.teamId, scope.teamId),
        eq(rawEvents.teamId, scope.teamId),
        rawEventVisibility(scope),
      ),
    )
    .limit(300);
  const factRawEventIds = Array.from(new Set(factRawEventRows.map((row) => row.rawEventId)));
  const artifactEventMatch = artifactAssociatedRawEventCondition(db, scope, entityId);
  const eventConditions: SQL[] = [sql`${rawEvents.sourceMetadata} ->> 'entity_id' = ${entityId}`];
  if (factRawEventIds.length > 0) eventConditions.push(inArray(rawEvents.id, factRawEventIds));
  eventConditions.push(artifactEventMatch);
  const eventContentMatch = objectContentMatchCondition(rawEvents.contentText, names, tokens);
  if (eventContentMatch) eventConditions.push(eventContentMatch);
  const cursorSql = cursorCondition(args.cursor, rawEvents.occurredAt, rawEvents.id);
  const rows = await db
    .select({
      id: rawEvents.id,
      teamId: rawEvents.teamId,
      source: rawEvents.source,
      authorUserId: rawEvents.authorUserId,
      contentText: rawEvents.contentText,
      contentAudioUrl: rawEvents.contentAudioUrl,
      sourceMetadata: rawEvents.sourceMetadata,
      visibility: rawEvents.visibility,
      visibilityUserIds: rawEvents.visibilityUserIds,
      occurredAt: rawEvents.occurredAt,
      createdAt: rawEvents.createdAt,
      sourceEntityId: sql<string | null>`${rawEvents.sourceMetadata} ->> 'entity_id'`,
      artifactAssociated: artifactEventMatch,
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, scope.teamId),
        ne(rawEvents.source, 'system'),
        rawEventVisibility(scope),
        sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
        or(...eventConditions),
        ...(cursorSql ? [cursorSql] : []),
      ),
    )
    .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
    .limit(limit + 1);
  const factRawEventIdSet = new Set(factRawEventIds);
  // The cursor follows the rows read, not the matches: a page whose matches are
  // filtered out must still lead to the next one.
  const page = pageWindow(rows, limit, (row) => ({
    at: row.occurredAt.toISOString(),
    id: row.id,
  }));
  const items = page.items.filter((row) => {
    if (
      row.sourceEntityId === entityId ||
      factRawEventIdSet.has(row.id) ||
      row.artifactAssociated
    ) {
      return true;
    }
    return textMatchesObjectSearch(row.contentText ?? '', names, tokens);
  });
  return { items, nextCursor: page.nextCursor };
}

const CONNECTED_TASK_TYPES = ['task', 'follow_up'] as const;
const CONNECTED_OPEN_TASK_PREVIEW = 12;
const CONNECTED_RECENT_TASK_PREVIEW = 8;
const TERMINAL_TASK_STATUSES = ['done', 'cancelled'] as const;

function isTerminalTaskStatus(status: string): boolean {
  return status === 'done' || status === 'cancelled';
}

async function listExplicitlyLinkedTaskIds(
  db: Db,
  scope: TeamScopeCore,
  objectId: string,
): Promise<string[]> {
  const linkedTask = alias(entities, 'linked_task');
  const rows = await db
    .select({ id: linkedTask.id })
    .from(entityRelationships)
    .innerJoin(
      linkedTask,
      and(
        eq(linkedTask.teamId, entityRelationships.teamId),
        inArray(linkedTask.type, [...CONNECTED_TASK_TYPES]),
        isNull(linkedTask.archivedAt),
        isNull(linkedTask.mergedIntoId),
        or(
          and(
            eq(entityRelationships.fromEntityId, objectId),
            eq(linkedTask.id, entityRelationships.toEntityId),
          ),
          and(
            eq(entityRelationships.toEntityId, objectId),
            eq(linkedTask.id, entityRelationships.fromEntityId),
          ),
        ),
      ),
    )
    .where(eq(entityRelationships.teamId, scope.teamId))
    .orderBy(desc(linkedTask.updatedAt), desc(linkedTask.id))
    .limit(400);
  return Array.from(new Set(rows.map((row) => row.id)));
}

/**
 * When each record entered its current closed status, from the latest applied
 * status change. Records whose latest status change is not a close (or that
 * have none, such as rows created closed) are left out so callers fall back to
 * `updatedAt` instead of showing an older close that was later reopened.
 */
async function appliedCompletionTimes(
  db: Db,
  scope: TeamScopeCore,
  entityIds: string[],
): Promise<Map<string, Date>> {
  const completedAtById = new Map<string, Date>();
  const ids = Array.from(new Set(entityIds));
  if (ids.length === 0) return completedAtById;
  const rows = await db
    .selectDistinctOn([objectChanges.entityId], {
      entityId: objectChanges.entityId,
      newValue: objectChanges.newValue,
      changedAt: objectChanges.changedAt,
    })
    .from(objectChanges)
    .where(
      and(
        eq(objectChanges.teamId, scope.teamId),
        inArray(objectChanges.entityId, ids),
        eq(objectChanges.field, 'status'),
        eq(objectChanges.status, 'applied'),
      ),
    )
    .orderBy(objectChanges.entityId, desc(objectChanges.changedAt), desc(objectChanges.id));
  for (const row of rows) {
    if (typeof row.newValue !== 'string' || objectActivityRank(row.newValue) !== 0) continue;
    completedAtById.set(row.entityId, row.changedAt);
  }
  return completedAtById;
}

/** Adds `completedAt` to closed rows whose latest status change closed them. */
export async function withCompletionTimes(
  db: Db,
  scope: TeamScopeCore,
  rows: ObjectRow[],
): Promise<ObjectRow[]> {
  const closedIds = rows.filter((row) => objectActivityRank(row.status) === 0).map((row) => row.id);
  if (closedIds.length === 0) return rows;
  const completionTimes = await appliedCompletionTimes(db, scope, closedIds);
  return rows.map((row) => {
    const completedAt = completionTimes.get(row.id);
    return completedAt ? { ...row, completedAt } : row;
  });
}

async function relatedMeetingExcerpts(db: Db, scope: TeamScopeCore, object: ObjectRow) {
  const excerpts = new Map<string, { text: string; startMs: number; reason: string }>();
  const titleTokens = objectEvidenceTokens({ canonicalName: object.canonicalName, aliases: [] });
  const terms = titleTokens.slice(0, 3);
  if (terms.length < 2) return excerpts;
  const chunks = await db
    .select({
      id: rawEvents.id,
      text: meetingTranscriptChunks.text,
      startMs: meetingTranscriptChunks.startMs,
    })
    .from(meetingTranscriptChunks)
    .innerJoin(rawEvents, eq(rawEvents.id, meetingTranscriptChunks.rawEventId))
    .innerJoin(meetings, eq(meetings.id, meetingTranscriptChunks.meetingId))
    .where(
      and(
        eq(meetingTranscriptChunks.teamId, scope.teamId),
        eq(meetings.teamId, scope.teamId),
        eq(rawEvents.teamId, scope.teamId),
        eq(rawEvents.source, 'meeting'),
        rawEventIsActive(),
        rawEventVisibility(scope),
        meetingVisibleToUser(scope.userId),
        sql`to_tsvector('simple',${meetingTranscriptChunks.text}) @@ plainto_tsquery('simple',${terms.join(' ')})`,
      ),
    )
    .orderBy(
      desc(rawEvents.occurredAt),
      rawEvents.id,
      meetingTranscriptChunks.startMs,
      meetingTranscriptChunks.id,
    )
    .limit(24);
  for (const chunk of chunks)
    if (!excerpts.has(chunk.id))
      excerpts.set(chunk.id, {
        text: chunk.text,
        startMs: chunk.startMs,
        reason: 'Possible discussion · matching wording',
      });
  return excerpts;
}

async function getConnectedWork(
  db: Db,
  scope: TeamScopeCore,
  object: ObjectRow,
): Promise<ObjectDetail['connectedWork']> {
  const names = objectNamesForMatching(object);
  const tokens = objectEvidenceTokens(object);

  const [factIdRows, imported, excerpts] = await Promise.all([
    db
      .select({ factId: factEntities.factId, rawEventId: factsTable.rawEventId })
      .from(factEntities)
      .innerJoin(factsTable, eq(factsTable.id, factEntities.factId))
      .innerJoin(rawEvents, eq(rawEvents.id, factsTable.rawEventId))
      .where(
        and(
          eq(factEntities.entityId, object.id),
          eq(factsTable.teamId, scope.teamId),
          eq(rawEvents.teamId, scope.teamId),
          rawEventVisibility(scope),
        ),
      )
      .limit(300),
    importedWorkEvents(db, scope, object.id),
    relatedMeetingExcerpts(db, scope, object),
  ]);
  const factIds = Array.from(new Set(factIdRows.map((row) => row.factId)));
  const factRawEventIds = Array.from(new Set(factIdRows.map((row) => row.rawEventId)));
  const explicit = await relatedWorkReferences(db, scope, [...imported, ...factRawEventIds], false);
  const reasons = new Map([
    ...imported.map((id) => [id, 'Imported source record'] as const),
    ...explicit.map(({ event, reason }) => [event.id, reason] as const),
  ]);
  for (const [id, excerpt] of excerpts) if (!reasons.has(id)) reasons.set(id, excerpt.reason);

  const [
    linkedTaskIds,
    sharedObjectRows,
    linkedCalendarRows,
    artifactRawEventIds,
    boardRows,
    pendingApprovalRows,
    pendingReconciliationOutputRows,
    documentRows,
    noteRawEventRows,
  ] = await Promise.all([
    listExplicitlyLinkedTaskIds(db, scope, object.id),
    factIds.length > 0
      ? db
          .select({
            id: entities.id,
            canonicalName: entities.canonicalName,
            type: entities.type,
            factCount: sql<number>`count(distinct ${factEntities.factId})::int`,
          })
          .from(factEntities)
          .innerJoin(entities, eq(entities.id, factEntities.entityId))
          .where(
            and(
              inArray(factEntities.factId, factIds),
              ne(factEntities.entityId, object.id),
              eq(entities.teamId, scope.teamId),
              isNull(entities.archivedAt),
              isNull(entities.mergedIntoId),
            ),
          )
          .groupBy(entities.id, entities.canonicalName, entities.type)
          .orderBy(
            desc(sql<number>`count(distinct ${factEntities.factId})`),
            entities.canonicalName,
          )
          .limit(20)
      : Promise.resolve([]),
    db
      .select({ calendarEventId: calendarEventEntities.calendarEventId })
      .from(calendarEventEntities)
      .where(
        and(
          eq(calendarEventEntities.teamId, scope.teamId),
          eq(calendarEventEntities.entityId, object.id),
        ),
      )
      .limit(100),
    artifactAssociatedRawEventIds(db, scope, object.id),
    db
      .select({
        boardId: boards.id,
        boardName: boards.name,
        itemId: boardItems.id,
        laneName: boardLanes.name,
        dueAt: boardItems.dueAt,
        priority: boardItems.priority,
        nextStep: boardItems.nextStep,
        notes: boardItems.notes,
      })
      .from(boardItems)
      .innerJoin(boards, eq(boardItems.boardId, boards.id))
      .leftJoin(
        boardLanes,
        and(eq(boardItems.laneId, boardLanes.id), eq(boardLanes.teamId, scope.teamId)),
      )
      .where(
        and(
          eq(boardItems.teamId, scope.teamId),
          eq(boardItems.entityId, object.id),
          eq(boards.teamId, scope.teamId),
          isNull(boardItems.archivedAt),
          isNull(boards.archivedAt),
        ),
      )
      .orderBy(desc(boardItems.updatedAt), desc(boardItems.id))
      .limit(8),
    db
      .select({
        suggestionId: agentSuggestions.id,
        itemId: agentSuggestionItems.id,
        suggestionTitle: agentSuggestions.title,
        summary: agentSuggestions.summary,
        reason: agentSuggestions.reason,
        title: agentSuggestionItems.title,
        description: agentSuggestionItems.description,
        operation: agentSuggestionItems.operation,
        targetKind: agentSuggestionItems.targetKind,
        targetId: agentSuggestionItems.targetId,
        resultId: agentSuggestionItems.resultId,
        proposedPayload: agentSuggestionItems.proposedPayload,
        createdAt: agentSuggestions.createdAt,
      })
      .from(agentSuggestionItems)
      .innerJoin(agentSuggestions, eq(agentSuggestionItems.suggestionId, agentSuggestions.id))
      .where(
        and(
          eq(agentSuggestions.teamId, scope.teamId),
          eq(agentSuggestionItems.teamId, scope.teamId),
          eq(agentSuggestions.status, 'pending'),
          eq(agentSuggestionItems.status, 'pending'),
          suggestionVisibleToScope(scope),
          or(
            eq(agentSuggestionItems.targetId, object.id),
            eq(agentSuggestionItems.resultId, object.id),
            sql`${agentSuggestionItems.proposedPayload}::text LIKE ${likePattern(object.id)}`,
            ...(names.length > 0
              ? [
                  likeMentionCondition(agentSuggestions.title, names),
                  likeMentionCondition(agentSuggestions.summary, names),
                  likeMentionCondition(agentSuggestions.reason, names),
                  likeMentionCondition(agentSuggestionItems.title, names),
                  likeMentionCondition(agentSuggestionItems.description, names),
                  likeMentionCondition(sql`${agentSuggestionItems.proposedPayload}::text`, names),
                ].filter((condition): condition is SQL => Boolean(condition))
              : []),
          ),
        ),
      )
      .orderBy(desc(agentSuggestions.createdAt), desc(agentSuggestionItems.id))
      .limit(16),
    db
      .select({
        outputId: reconciliationOutputs.id,
        title: sql<string | null>`${reconciliationOutputs.payload} ->> 'title'`,
        operation: reconciliationOutputs.operation,
        targetKind: reconciliationOutputs.targetKind,
        targetId: reconciliationOutputs.targetId,
        payload: reconciliationOutputs.payload,
        createdAt: reconciliationOutputs.createdAt,
      })
      .from(reconciliationOutputs)
      .where(
        and(
          eq(reconciliationOutputs.status, 'pending'),
          eq(reconciliationOutputs.requiresApproval, true),
          reconciliationOutputVisibilityPredicate(scope.teamId, scope.userId),
          or(
            eq(reconciliationOutputs.targetId, object.id),
            sql`${reconciliationOutputs.payload}::text LIKE ${likePattern(object.id)}`,
            ...(names.length > 0
              ? [likeMentionCondition(sql`${reconciliationOutputs.payload}::text`, names)].filter(
                  (condition): condition is SQL => Boolean(condition),
                )
              : []),
          ),
        ),
      )
      .orderBy(desc(reconciliationOutputs.createdAt), desc(reconciliationOutputs.id))
      .limit(16),
    names.length > 0
      ? db
          .select({
            id: documents.id,
            name: documents.name,
            fileKind: documents.fileKind,
            metadata: documents.metadata,
            chunkText: documentChunks.text,
            updatedAt: documents.updatedAt,
          })
          .from(documents)
          .leftJoin(
            documentChunks,
            and(
              eq(documentChunks.teamId, scope.teamId),
              eq(documentChunks.documentId, documents.id),
            ),
          )
          .where(
            and(
              eq(documents.teamId, scope.teamId),
              eq(documents.fileKind, 'document'),
              isNull(documents.deletedAt),
              documentVisibleToScope(scope),
              or(
                likeMentionCondition(documents.name, names),
                likeMentionCondition(sql`${documents.metadata}::text`, names),
                likeMentionCondition(documentChunks.text, names),
              ),
            ),
          )
          .orderBy(desc(documents.updatedAt), desc(documents.id))
          .limit(40)
      : Promise.resolve([]),
    db
      .select({
        id: rawEvents.id,
        noteId: sql<string>`${rawEvents.sourceMetadata} ->> 'note_id'`,
      })
      .from(rawEvents)
      .innerJoin(
        objectNotes,
        and(
          eq(objectNotes.teamId, scope.teamId),
          eq(objectNotes.entityId, object.id),
          isNull(objectNotes.deletedAt),
          sql`${objectNotes.id}::text = ${rawEvents.sourceMetadata} ->> 'note_id'`,
        ),
      )
      .where(
        and(
          eq(rawEvents.teamId, scope.teamId),
          eq(rawEvents.source, 'system'),
          rawEventVisibility(scope),
          sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
          sql`${rawEvents.sourceMetadata} ->> 'entity_id' = ${object.id}`,
          inArray(sql`${rawEvents.sourceMetadata} ->> 'kind'`, [
            'object_note_create',
            'object_note_update',
          ]),
        ),
      )
      .orderBy(desc(rawEvents.occurredAt), desc(rawEvents.id))
      .limit(100),
  ]);

  const currentNoteRawEventRows = Array.from(
    noteRawEventRows
      .reduce((rowsByNoteId, row) => {
        if (!rowsByNoteId.has(row.noteId)) rowsByNoteId.set(row.noteId, { id: row.id });
        return rowsByNoteId;
      }, new Map<string, { id: string }>())
      .values(),
  );

  const taskIds = new Set<string>(linkedTaskIds);
  for (const row of sharedObjectRows) {
    if (row.type === 'task' || row.type === 'follow_up') taskIds.add(row.id);
  }

  let openTaskCount = 0;
  let doneTaskCount = 0;
  let openTasks: ObjectRow[] = [];
  let recentTaskRows: ObjectRow[] = [];
  if (taskIds.size > 0) {
    const ids = Array.from(taskIds);
    const connectedTaskScope = and(
      eq(entities.teamId, scope.teamId),
      inArray(entities.id, ids),
      inArray(entities.type, [...CONNECTED_TASK_TYPES]),
      isNull(entities.archivedAt),
      isNull(entities.mergedIntoId),
    );
    const [statusCounts, openTaskPreviewRows, doneTaskPreviewRows] = await Promise.all([
      db
        .select({
          status: entities.status,
          count: sql<number>`count(*)::int`,
        })
        .from(entities)
        .where(connectedTaskScope)
        .groupBy(entities.status),
      db
        .select()
        .from(entities)
        .where(and(connectedTaskScope, notInArray(entities.status, [...TERMINAL_TASK_STATUSES])))
        .orderBy(desc(entities.updatedAt), desc(entities.id))
        .limit(CONNECTED_OPEN_TASK_PREVIEW),
      db
        .select()
        .from(entities)
        .where(and(connectedTaskScope, inArray(entities.status, [...TERMINAL_TASK_STATUSES])))
        .orderBy(desc(entities.updatedAt), desc(entities.id))
        .limit(CONNECTED_RECENT_TASK_PREVIEW),
    ]);
    for (const row of statusCounts) {
      if (isTerminalTaskStatus(row.status)) {
        doneTaskCount += row.count;
      } else {
        openTaskCount += row.count;
      }
    }
    openTasks = openTaskPreviewRows.map(toObjectRow);
    recentTaskRows = doneTaskPreviewRows.map(toObjectRow);
  }
  const completionTimes = await appliedCompletionTimes(
    db,
    scope,
    recentTaskRows.map((task) => task.id),
  );
  const recentTasks = recentTaskRows.map((task) => {
    const completedAt = completionTimes.get(task.id);
    return completedAt ? { ...task, completedAt } : task;
  });

  const timelineConditions: SQL[] = [
    sql`${rawEvents.sourceMetadata} ->> 'entity_id' = ${object.id}`,
  ];
  if (factRawEventIds.length > 0) {
    timelineConditions.push(inArray(rawEvents.id, factRawEventIds));
  }
  const sourceRefLinkedPendingReconciliationOutputRows =
    artifactRawEventIds.length > 0
      ? await db
          .select({
            outputId: reconciliationOutputs.id,
            title: sql<string | null>`${reconciliationOutputs.payload} ->> 'title'`,
            operation: reconciliationOutputs.operation,
            targetKind: reconciliationOutputs.targetKind,
            targetId: reconciliationOutputs.targetId,
            payload: reconciliationOutputs.payload,
            createdAt: reconciliationOutputs.createdAt,
          })
          .from(reconciliationOutputs)
          .where(
            and(
              eq(reconciliationOutputs.status, 'pending'),
              eq(reconciliationOutputs.requiresApproval, true),
              reconciliationOutputVisibilityPredicate(scope.teamId, scope.userId),
              reconciliationOutputCitesAnyRawEventId(artifactRawEventIds),
            ),
          )
          .orderBy(desc(reconciliationOutputs.createdAt), desc(reconciliationOutputs.id))
          .limit(16)
      : [];
  const allPendingReconciliationOutputRows = Array.from(
    new Map(
      [...pendingReconciliationOutputRows, ...sourceRefLinkedPendingReconciliationOutputRows].map(
        (row) => [row.outputId, row],
      ),
    ).values(),
  );
  if (artifactRawEventIds.length > 0) {
    timelineConditions.push(inArray(rawEvents.id, artifactRawEventIds));
  }
  if (reasons.size) timelineConditions.push(inArray(rawEvents.id, [...reasons.keys()]));
  const eventContentMatch = objectContentMatchCondition(rawEvents.contentText, names, tokens);
  if (eventContentMatch) timelineConditions.push(eventContentMatch);
  const timelineRows =
    timelineConditions.length > 0
      ? await db
          .select({
            id: rawEvents.id,
            source: displaySourceSql(),
            contentText: rawEvents.contentText,
            occurredAt: rawEvents.occurredAt,
            sourceEntityId: sql<string | null>`${rawEvents.sourceMetadata} ->> 'entity_id'`,
          })
          .from(rawEvents)
          .where(
            and(
              eq(rawEvents.teamId, scope.teamId),
              ne(rawEvents.source, 'system'),
              rawEventVisibility(scope),
              sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
              or(...timelineConditions),
            ),
          )
          .orderBy(
            ...(reasons.size ? [desc(inArray(rawEvents.id, [...reasons.keys()]))] : []),
            desc(rawEvents.occurredAt),
            desc(rawEvents.id),
          )
          .limit(24)
      : [];
  const factRawEventIdSet = new Set(factRawEventIds);
  const artifactRawEventIdSet = new Set(artifactRawEventIds);
  const filteredTimelineRows = timelineRows
    .filter((row) => {
      if (
        reasons.has(row.id) ||
        row.sourceEntityId === object.id ||
        factRawEventIdSet.has(row.id) ||
        artifactRawEventIdSet.has(row.id)
      ) {
        return true;
      }
      return textMatchesObjectSearch(row.contentText ?? '', names, tokens);
    })
    .slice(0, 12)
    .map((row) => ({
      ...row,
      contentText: excerpts.get(row.id)?.text ?? readableAgentContent(row.contentText),
      reason:
        reasons.get(row.id) ??
        (row.sourceEntityId === object.id ||
        factRawEventIdSet.has(row.id) ||
        artifactRawEventIdSet.has(row.id)
          ? 'Linked evidence'
          : 'Possible match from the wording'),
      ...(excerpts.has(row.id) ? { startMs: excerpts.get(row.id)?.startMs } : {}),
    }));

  const calendarConditions = [];
  const linkedCalendarIds = linkedCalendarRows.map((row) => row.calendarEventId);
  if (linkedCalendarIds.length > 0) {
    calendarConditions.push(inArray(calendarEvents.id, linkedCalendarIds));
  }
  const calendarTitleMatch = likeMentionCondition(calendarEvents.title, names);
  if (calendarTitleMatch) calendarConditions.push(calendarTitleMatch);
  const calendarDescriptionMatch = likeMentionCondition(calendarEvents.description, names);
  if (calendarDescriptionMatch) calendarConditions.push(calendarDescriptionMatch);
  const calendarRows =
    calendarConditions.length > 0
      ? await db
          .select({
            id: calendarEvents.id,
            title: calendarEvents.title,
            description: calendarEvents.description,
            startAt: calendarEvents.startAt,
            endAt: calendarEvents.endAt,
            allDay: calendarEvents.allDay,
            timezone: calendarEvents.timezone,
            showAs: calendarEvents.showAs,
          })
          .from(calendarEvents)
          .where(
            and(
              eq(calendarEvents.teamId, scope.teamId),
              isNull(calendarEvents.deletedAt),
              calendarVisibleToScope(scope),
              or(...calendarConditions),
            ),
          )
          .orderBy(desc(calendarEvents.startAt), desc(calendarEvents.id))
          .limit(20)
      : [];
  const linkedCalendarIdSet = new Set(linkedCalendarIds);
  const filteredCalendarRows = calendarRows
    .filter((row) => {
      if (linkedCalendarIdSet.has(row.id)) return true;
      return textMentionsAnyValue(`${row.title} ${row.description ?? ''}`, names);
    })
    .slice(0, 10);
  const filteredPendingApprovalRows = pendingApprovalRows
    .filter((row) => {
      if (row.targetId === object.id || row.resultId === object.id) return true;
      if (jsonishText(row.proposedPayload).includes(object.id)) return true;
      return textMentionsAnyValue(
        [
          row.suggestionTitle,
          row.summary,
          row.reason,
          row.title,
          row.description,
          jsonishText(row.proposedPayload),
        ]
          .filter(Boolean)
          .join(' '),
        names,
      );
    })
    .slice(0, 8);
  const projectedApprovalKeys = new Set(
    filteredPendingApprovalRows.map((row) =>
      [row.operation, row.targetKind, row.targetId ?? '', jsonishText(row.proposedPayload)].join(
        '\0',
      ),
    ),
  );
  const pendingReconciliationApprovals = allPendingReconciliationOutputRows
    .filter((row) => {
      const key = [
        row.operation,
        row.targetKind,
        row.targetId ?? '',
        jsonishText(row.payload),
      ].join('\0');
      return !projectedApprovalKeys.has(key);
    })
    .map((row) => ({
      suggestionId: row.outputId,
      itemId: row.outputId,
      title: row.title ?? 'Review reconciliation output',
      operation: row.operation,
      targetKind: row.targetKind,
      createdAt: row.createdAt,
    }));
  const filteredDocumentRows = Array.from(
    new Map(
      documentRows
        .filter((row) =>
          textMentionsAnyValue(
            `${row.name} ${jsonishText(row.metadata)} ${row.chunkText ?? ''}`,
            names,
          ),
        )
        .map((row) => [
          row.id,
          {
            id: row.id,
            name: row.name,
            fileKind: row.fileKind,
            updatedAt: row.updatedAt,
          },
        ]),
    ).values(),
  ).slice(0, 8);
  const relatedRawEventIds = Array.from(
    new Set([
      ...factRawEventIds,
      ...filteredTimelineRows.map((row) => row.id),
      ...currentNoteRawEventRows.map((row) => row.id),
    ]),
  );
  const [linkAssociationRows, capturedFileRows] =
    relatedRawEventIds.length > 0
      ? await Promise.all([
          db
            .select({
              id: artifactClusters.id,
              canonicalName: artifactClusters.canonicalName,
              metadata: artifactEvidenceAssociations.metadata,
              provider: sql<string | null>`${artifactEvidenceAssociations.metadata} ->> 'provider'`,
              updatedAt: artifactClusters.updatedAt,
            })
            .from(artifactEvidenceAssociations)
            .innerJoin(
              reconciliationEvidence,
              and(
                eq(reconciliationEvidence.id, artifactEvidenceAssociations.evidenceId),
                eq(reconciliationEvidence.teamId, scope.teamId),
              ),
            )
            .innerJoin(
              artifactClusters,
              and(
                eq(artifactClusters.id, artifactEvidenceAssociations.clusterId),
                eq(artifactClusters.teamId, scope.teamId),
              ),
            )
            .where(
              and(
                eq(artifactEvidenceAssociations.teamId, scope.teamId),
                inArray(
                  sql<string>`COALESCE(${artifactEvidenceAssociations.rawEventId}, ${reconciliationEvidence.rawEventId})`,
                  relatedRawEventIds,
                ),
                eq(artifactClusters.artifactType, 'link'),
                isNull(artifactClusters.archivedAt),
                artifactAssociationVisibleToScope(scope),
              ),
            )
            .orderBy(desc(artifactEvidenceAssociations.createdAt), desc(artifactClusters.id))
            .limit(20),
          db
            .select({
              id: documents.id,
              name: documents.name,
              contentType: documentVersions.contentType,
              sourceRawEventId: documents.sourceRawEventId,
              updatedAt: documents.updatedAt,
            })
            .from(documents)
            .leftJoin(documentVersions, eq(documentVersions.id, documents.currentVersionId))
            .where(
              and(
                eq(documents.teamId, scope.teamId),
                eq(documents.fileKind, 'captured'),
                inArray(documents.sourceRawEventId, relatedRawEventIds),
                isNull(documents.deletedAt),
                documentVisibleToScope(scope),
              ),
            )
            .orderBy(desc(documents.updatedAt), desc(documents.id))
            .limit(12),
        ])
      : [[], []];
  const filteredLinkRows = Array.from(
    new Map(
      linkAssociationRows.map((row) => {
        const metadata = recordFromUnknown(row.metadata);
        return [
          row.id,
          {
            id: row.id,
            canonicalName: row.canonicalName,
            canonicalUrl: metadataString(metadata, 'canonical_url'),
            displayUrl: metadataString(metadata, 'display_url'),
            domain: metadataString(metadata, 'domain'),
            provider: row.provider ?? metadataString(metadata, 'provider'),
            updatedAt: row.updatedAt,
          },
        ];
      }),
    ).values(),
  ).slice(0, 8);

  return {
    openTasks,
    recentTasks,
    openTaskCount,
    doneTaskCount,
    calendarEvents: filteredCalendarRows,
    timelineEvents: filteredTimelineRows,
    objects: sharedObjectRows
      .filter((row) => row.type !== 'task' && row.type !== 'follow_up')
      .slice(0, 12),
    boards: boardRows,
    pendingApprovals: [...filteredPendingApprovalRows, ...pendingReconciliationApprovals].slice(
      0,
      8,
    ),
    documents: filteredDocumentRows,
    links: filteredLinkRows,
    capturedFiles: capturedFileRows,
  };
}

/** Newest first; `total` counts every note on the object, not only this page. */
async function listDiscussionNotes(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
  limit: number,
  cursorSql?: SQL,
) {
  const noteAuthors = alias(users, 'note_authors');
  const noteRows = await db
    .select({
      id: objectNotes.id,
      body: objectNotes.body,
      authorUserId: objectNotes.authorUserId,
      authorName: noteAuthors.name,
      createdAt: objectNotes.createdAt,
      updatedAt: objectNotes.updatedAt,
      total: sql<number>`(count(*) OVER ())::int`,
    })
    .from(objectNotes)
    .leftJoin(noteAuthors, eq(noteAuthors.id, objectNotes.authorUserId))
    .where(
      and(
        eq(objectNotes.teamId, scope.teamId),
        eq(objectNotes.entityId, entityId),
        isNull(objectNotes.deletedAt),
        cursorSql,
      ),
    )
    .orderBy(desc(objectNotes.createdAt), desc(objectNotes.id))
    .limit(limit);
  if (noteRows.length === 0) return [];
  const mentionRows = await db
    .select({
      noteId: objectNoteMentions.noteId,
      kind: objectNoteMentions.kind,
      mentionedUserId: objectNoteMentions.mentionedUserId,
      startOffset: objectNoteMentions.startOffset,
      endOffset: objectNoteMentions.endOffset,
    })
    .from(objectNoteMentions)
    .where(
      and(
        eq(objectNoteMentions.teamId, scope.teamId),
        inArray(
          objectNoteMentions.noteId,
          noteRows.map((row) => row.id),
        ),
      ),
    );
  return noteRows.map((note) => ({
    ...note,
    mentions: mentionRows
      .filter((mention) => mention.noteId === note.id)
      .map(({ noteId: _noteId, kind, ...mention }) => ({
        ...mention,
        kind: kind === 'agent' ? ('agent' as const) : ('user' as const),
      })),
  }));
}

async function findObjectRow(
  db: Db,
  scope: TeamScopeCore,
  idOrName: string,
): Promise<EntityRow | null> {
  await scope.requireMembership();
  const trimmed = idOrName.trim();
  if (!trimmed) return null;
  const [row] = await db
    .select()
    .from(entities)
    .where(
      and(
        eq(entities.teamId, scope.teamId),
        isNull(entities.mergedIntoId),
        UUID_RE.test(trimmed)
          ? eq(entities.id, trimmed)
          : sql`lower(${entities.canonicalName}) = lower(${trimmed})`,
      ),
    )
    .orderBy(desc(entities.updatedAt))
    .limit(1);
  return row ?? null;
}

/** The record alone. `getObject` adds the discussion, connected work and evidence of a detail page. */
export async function getObjectRecord(
  db: Db,
  scope: TeamScopeCore,
  idOrName: string,
): Promise<ObjectRow | null> {
  const row = await findObjectRow(db, scope, idOrName);
  return row ? toObjectRow(row) : null;
}

/** The record with the approved proposals that created or changed it. */
export async function getObjectWithProposals(
  db: Db,
  scope: TeamScopeCore,
  id: string,
): Promise<
  (ObjectRow & Pick<ObjectDetail['provenance'], 'whyThisExists' | 'whatChangedIt'>) | null
> {
  const object = await getObjectRecord(db, scope, id);
  if (!object) return null;
  const { whyThisExists, whatChangedIt } = await getObjectProvenance(db, scope, object);
  return { ...object, whyThisExists, whatChangedIt };
}

export async function getObject(
  db: Db,
  scope: TeamScopeCore,
  idOrName: string,
): Promise<ObjectDetail | null> {
  const entityRow = await findObjectRow(db, scope, idOrName);
  if (!entityRow) return null;
  const base = toObjectRow(entityRow);

  const changeActors = alias(users, 'change_actors');
  const [
    notes,
    outRows,
    inRows,
    changeRows,
    identityFacetRows,
    viewRows,
    factCountRows,
    summaryNoteCountRows,
    summaryTaskCountRows,
    summaryChangeCountRows,
    createEvidenceCountRows,
    statusSources,
    { connectedWork, provenance },
  ] = await Promise.all([
    listDiscussionNotes(db, scope, entityRow.id, DISCUSSION_NOTE_LIMIT),
    db
      .select({
        id: entityRelationships.id,
        kind: entityRelationships.kind,
        otherId: entities.id,
        otherName: entities.canonicalName,
        otherType: entities.type,
      })
      .from(entityRelationships)
      .innerJoin(entities, eq(entityRelationships.toEntityId, entities.id))
      .where(
        and(
          eq(entityRelationships.teamId, scope.teamId),
          eq(entityRelationships.fromEntityId, entityRow.id),
          // Defense-in-depth: the relationship row's team_id is already
          // pinned by the filter above and addRelationship validates both
          // endpoints, but pinning the joined entity's team_id too means a
          // stray cross-team edge (e.g. from a future code path that skips
          // the endpoint check) can never leak through this view.
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .orderBy(desc(entityRelationships.createdAt), desc(entityRelationships.id))
      .limit(20),
    db
      .select({
        id: entityRelationships.id,
        kind: entityRelationships.kind,
        otherId: entities.id,
        otherName: entities.canonicalName,
        otherType: entities.type,
      })
      .from(entityRelationships)
      .innerJoin(entities, eq(entityRelationships.fromEntityId, entities.id))
      .where(
        and(
          eq(entityRelationships.teamId, scope.teamId),
          eq(entityRelationships.toEntityId, entityRow.id),
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .orderBy(desc(entityRelationships.createdAt), desc(entityRelationships.id))
      .limit(20),
    db
      .select({
        id: objectChanges.id,
        field: objectChanges.field,
        actorKind: objectChanges.actorKind,
        actorUserId: objectChanges.actorUserId,
        actorName: changeActors.name,
        previousValue: objectChanges.previousValue,
        newValue: objectChanges.newValue,
        status: objectChanges.status,
        note: objectChanges.note,
        changedAt: objectChanges.changedAt,
      })
      .from(objectChanges)
      .leftJoin(changeActors, eq(changeActors.id, objectChanges.actorUserId))
      .where(
        and(
          eq(objectChanges.teamId, scope.teamId),
          eq(objectChanges.entityId, entityRow.id),
          notInArray(objectChanges.field, [...NOTE_AUDIT_FIELDS]),
        ),
      )
      .orderBy(desc(objectChanges.changedAt), desc(objectChanges.id))
      .limit(DISCUSSION_CHANGE_LIMIT),
    db
      .select({
        id: objectIdentityFacets.id,
        entityId: objectIdentityFacets.entityId,
        kind: objectIdentityFacets.kind,
        value: objectIdentityFacets.value,
        normalizedValue: objectIdentityFacets.normalizedValue,
        provider: objectIdentityFacets.provider,
        externalId: objectIdentityFacets.externalId,
        linkedUserId: objectIdentityFacets.linkedUserId,
      })
      .from(objectIdentityFacets)
      .where(
        and(
          eq(objectIdentityFacets.teamId, scope.teamId),
          eq(objectIdentityFacets.entityId, entityRow.id),
          eq(objectIdentityFacets.status, 'approved'),
          isNull(objectIdentityFacets.archivedAt),
        ),
      )
      .orderBy(objectIdentityFacets.kind, objectIdentityFacets.value),
    db
      .select({
        lastVisitedAt: objectViews.lastVisitedAt,
        // Counted separately because `changeRows` is capped. Creating, editing
        // or deleting a note writes a change row, so notes are included. The
        // reader's own changes are not news to them; agent changes are.
        newChanges: sql<number>`(
          SELECT count(*)::int FROM ${objectChanges}
          WHERE ${objectChanges.teamId} = ${scope.teamId}
            AND ${objectChanges.entityId} = ${entityRow.id}
            AND ${objectChanges.changedAt} >= ${objectViews.lastVisitedAt}
            AND ${objectChanges.actorUserId} IS DISTINCT FROM ${scope.userId}
        )`,
      })
      .from(objectViews)
      .where(
        and(
          eq(objectViews.teamId, scope.teamId),
          eq(objectViews.userId, scope.userId),
          eq(objectViews.entityId, entityRow.id),
        ),
      )
      .limit(1),
    db
      .select({
        facts: sql<number>`count(*)::int`,
        events: sql<number>`count(distinct summary_fact_sources.raw_event_id)::int`,
      })
      .from(
        db
          .select({
            id: factsTable.id,
            rawEventId: sql<string>`${factsTable.rawEventId}`.as('raw_event_id'),
          })
          .from(factsTable)
          .innerJoin(factEntities, eq(factEntities.factId, factsTable.id))
          .innerJoin(rawEvents, eq(rawEvents.id, factsTable.rawEventId))
          .where(
            and(
              eq(factsTable.teamId, scope.teamId),
              eq(factEntities.entityId, entityRow.id),
              eq(rawEvents.teamId, scope.teamId),
              eq(rawEvents.visibility, 'team'),
              sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
            ),
          )
          .orderBy(desc(rawEvents.occurredAt), desc(factsTable.extractedAt))
          .limit(24)
          .as('summary_fact_sources'),
      ),
    db
      .select({
        notes: sql<number>`count(*) FILTER (WHERE length(trim(summary_note_sources.body)) >= 40)::int`,
      })
      .from(
        db
          .select({
            id: objectNotes.id,
            body: sql<string>`${objectNotes.body}`.as('body'),
          })
          .from(objectNotes)
          .where(
            and(
              eq(objectNotes.teamId, scope.teamId),
              eq(objectNotes.entityId, entityRow.id),
              isNull(objectNotes.deletedAt),
            ),
          )
          .orderBy(desc(objectNotes.updatedAt), desc(objectNotes.id))
          .limit(8)
          .as('summary_note_sources'),
      ),
    db
      .select({
        tasks: sql<number>`count(*)::int`,
      })
      .from(
        db
          .select({ id: entities.id })
          .from(entityRelationships)
          .innerJoin(entities, eq(entities.id, entityRelationships.fromEntityId))
          .where(
            and(
              eq(entityRelationships.teamId, scope.teamId),
              eq(entityRelationships.toEntityId, entityRow.id),
              eq(entityRelationships.kind, 'child'),
              eq(entities.teamId, scope.teamId),
              eq(entities.type, 'task'),
              isNull(entities.archivedAt),
              isNull(entities.mergedIntoId),
              ne(entities.status, 'done'),
              ne(entities.status, 'cancelled'),
            ),
          )
          .orderBy(desc(entities.updatedAt), desc(entities.id))
          .limit(8)
          .as('summary_task_sources'),
      ),
    db
      .select({
        changes: sql<number>`count(*)::int`,
      })
      .from(
        db
          .select({ id: objectChanges.id })
          .from(objectChanges)
          .where(
            and(
              eq(objectChanges.teamId, scope.teamId),
              eq(objectChanges.entityId, entityRow.id),
              isNull(objectChanges.sourceEventId),
            ),
          )
          .orderBy(desc(objectChanges.changedAt), desc(objectChanges.id))
          .limit(8)
          .as('summary_change_sources'),
      ),
    db
      .select({
        events: sql<number>`count(distinct ${rawEvents.id})::int`,
      })
      .from(agentSuggestionItems)
      .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
      .innerJoin(
        agentSuggestionEvidence,
        eq(agentSuggestionEvidence.suggestionId, agentSuggestions.id),
      )
      .innerJoin(rawEvents, eq(rawEvents.id, agentSuggestionEvidence.rawEventId))
      .where(
        and(
          eq(agentSuggestions.teamId, scope.teamId),
          eq(agentSuggestionItems.teamId, scope.teamId),
          eq(agentSuggestionEvidence.teamId, scope.teamId),
          eq(rawEvents.teamId, scope.teamId),
          eq(agentSuggestionItems.status, 'accepted'),
          eq(agentSuggestionItems.operation, 'create'),
          eq(agentSuggestions.visibility, 'team'),
          eq(rawEvents.visibility, 'team'),
          sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
          or(
            eq(agentSuggestionItems.targetId, entityRow.id),
            eq(agentSuggestionItems.resultId, entityRow.id),
          ),
        ),
      ),
    base.type === 'task'
      ? scope
          .requireMembership()
          .then((role) => taskStatusSources(db, scope.teamId, scope.userId, role, [base.id]))
      : null,
    getConnectedWork(db, scope, base).then(async (work) => ({
      connectedWork: work,
      provenance: await getObjectProvenance(db, scope, base, work.timelineEvents),
    })),
  ]);

  const lastVisitedAt = viewRows[0]?.lastVisitedAt ?? null;
  const commentCount = notes[0]?.total ?? 0;
  const oldestNote = notes.at(-1);
  const statusSource = statusSources?.get(base.id);
  if (statusSource) base.statusSource = statusSource;
  const relationships = [
    ...outRows.map((r) => ({ ...r, direction: 'out' as const })),
    ...inRows.map((r) => ({ ...r, direction: 'in' as const })),
  ];
  const summary = await getObjectSummaryFromSnapshot(
    db,
    scope,
    entityRow.id,
    objectSummarySourceSnapshot(entityRow, {
      facts: factCountRows[0]?.facts ?? 0,
      events: (factCountRows[0]?.events ?? 0) + (createEvidenceCountRows[0]?.events ?? 0),
      notes: summaryNoteCountRows[0]?.notes ?? 0,
      relationships:
        Math.min(outRows.length, SUMMARY_RELATIONSHIP_LIMIT) +
        Math.min(inRows.length, SUMMARY_RELATIONSHIP_LIMIT),
      tasks: summaryTaskCountRows[0]?.tasks ?? 0,
      changes: summaryChangeCountRows[0]?.changes ?? 0,
    }),
  );
  return {
    ...base,
    ...(commentCount > 0 ? { commentCount } : {}),
    notes: notes.map(({ total: _total, ...note }) => note).reverse(),
    olderNotesCursor:
      oldestNote && commentCount > notes.length
        ? encodeCursor({ at: oldestNote.createdAt.toISOString(), id: oldestNote.id })
        : null,
    relationships,
    recentChanges: changeRows,
    identityFacets: identityFacetRows,
    openTasks: connectedWork.openTasks,
    connectedWork,
    provenance,
    summary,
    newSinceLastVisit: viewRows[0]?.newChanges ?? 0,
    lastVisitedAt,
  };
}

export async function findActiveProjectsByNameOrAlias(
  db: Db,
  scope: TeamScopeCore,
  name: string,
): Promise<Pick<ObjectRow, 'id' | 'canonicalName'>[]> {
  const rows = await findActiveObjectsByNameOrAlias(db, scope, 'project', name, false);
  return rows.map(({ id, canonicalName }) => ({ id, canonicalName }));
}

async function findActiveObjectsByNameOrAlias(
  db: Db,
  scope: TeamScopeCore,
  type: 'person' | 'project',
  name: string,
  matchEvidenceTypography: boolean,
) {
  await scope.requireMembership();
  if (!name.trim()) return [];
  // Evidence accepts typographical dashes and apostrophes. Check uniqueness
  // under the same equivalence, including collisions with a canonical name.
  const fold = (value: SQL) =>
    matchEvidenceTypography
      ? sql`translate(lower(${value}), ${'‘’‐‑‒–—'}, ${"''-----"})`
      : sql`lower(${value})`;
  const normalizedName = fold(sql`${name.trim()}::text`);

  return db
    .select({
      id: entities.id,
      type: entities.type,
      canonicalName: entities.canonicalName,
      aliases: entities.aliases,
      metadata: entities.metadata,
    })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, scope.teamId),
        eq(entities.type, type),
        isNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
        or(
          sql`${fold(sql`${entities.canonicalName}`)} = ${normalizedName}`,
          sql`EXISTS (
            SELECT 1
            FROM jsonb_array_elements_text(${entities.aliases}) AS alias(value)
            WHERE ${fold(sql`alias.value`)} = ${normalizedName}
          )`,
        ),
      ),
    )
    .orderBy(asc(entities.id))
    .limit(2);
}

export async function getObjectNotePreview(
  db: Db,
  scope: TeamScopeCore,
  noteId: string,
): Promise<ObjectNotePreview | null> {
  await scope.requireMembership();
  if (!UUID_RE.test(noteId)) return null;
  const rows = await db
    .select({ note: objectNotes, object: entities })
    .from(objectNotes)
    .innerJoin(entities, eq(objectNotes.entityId, entities.id))
    .where(
      and(
        eq(objectNotes.id, noteId),
        eq(objectNotes.teamId, scope.teamId),
        eq(entities.teamId, scope.teamId),
        isNull(objectNotes.deletedAt),
        isNull(entities.mergedIntoId),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.note.id,
    body: row.note.body,
    authorUserId: row.note.authorUserId,
    createdAt: row.note.createdAt,
    updatedAt: row.note.updatedAt,
    object: toObjectRow(row.object),
  };
}

export async function listReadyObjectSummaries(
  db: Db,
  scope: TeamScopeCore,
  entityIds: string[],
): Promise<ObjectSummarySearchRow[]> {
  await scope.requireMembership();
  const ids = uniqueIds(entityIds.filter((id) => UUID_RE.test(id)));
  if (ids.length === 0) return [];
  return db
    .select({
      entityId: objectSummaries.entityId,
      plainText: objectSummaries.plainText,
      updatedAt: objectSummaries.updatedAt,
    })
    .from(objectSummaries)
    .where(
      and(
        eq(objectSummaries.teamId, scope.teamId),
        inArray(objectSummaries.status, ['ready', 'stale']),
        inArray(objectSummaries.entityId, ids),
        summarySourcesAreCurrent(scope.teamId),
      ),
    );
}

export async function searchObjectsBySummary(
  db: Db,
  scope: TeamScopeCore,
  input: Pick<
    ObjectSearchFilter,
    'query' | 'archived' | 'limit' | 'updatedAfter' | 'updatedBefore'
  >,
): Promise<ObjectRow[]> {
  await scope.requireMembership();
  const tokens = objectSearchTokens(input.query);
  if (tokens.length === 0) return [];
  const conds = [
    eq(objectSummaries.teamId, scope.teamId),
    inArray(objectSummaries.status, ['ready', 'stale']),
    summarySourcesAreCurrent(scope.teamId),
    eq(entities.teamId, scope.teamId),
    isNull(entities.mergedIntoId),
  ];
  if (input.archived === true) conds.push(isNotNull(entities.archivedAt));
  else if (input.archived !== undefined) conds.push(isNull(entities.archivedAt));
  if (input.updatedAfter) conds.push(gte(entities.updatedAt, input.updatedAfter));
  if (input.updatedBefore) conds.push(lt(entities.updatedAt, input.updatedBefore));
  for (const token of tokens) {
    const pattern = likePattern(token);
    conds.push(sql`lower(${objectSummaries.plainText}) LIKE ${pattern} ESCAPE '\\'`);
  }
  const rows = await db
    .select({ object: entities })
    .from(objectSummaries)
    .innerJoin(entities, eq(entities.id, objectSummaries.entityId))
    .where(and(...conds))
    .orderBy(desc(objectSummaries.updatedAt))
    .limit(Math.min(Math.max(input.limit ?? 100, 1), OBJECT_QUERY_LIMIT_MAX));
  return rows.map((row) => toObjectRow(row.object));
}

export interface TaskFieldEvidence {
  rawEventId: string;
  assertedAt: Date;
}

export interface CreateObjectInput {
  type: ObjectType;
  canonicalName: string;
  status?: string;
  stage?: string | null;
  priority?: number | null;
  ownerUserId?: string | null;
  assigneeUserId?: string | null;
  dueAt?: Date | null;
  plannedDate?: string | null;
  plannedDateEvidence?: TaskFieldEvidence;
  taskFieldEvidence?: Partial<Record<MaintainedRecordField, TaskFieldEvidence>>;
  aliases?: string[];
  metadata?: Record<string, unknown>;
  parentObjectId?: string | null;
  /** A proposal-time model result. It is applied in the create transaction only
   * when its exact task/project packet still matches. */
  precomputedTaskCategory?: {
    category: TaskCategory;
    confidence: number;
    model: string;
    inputHash: string;
    taxonomyVersion: string;
  };
  approvalProof?: RecordApprovalProof;
  /** A teammate-selected category applied atomically with task creation. */
  initialManualTaskCategory?: {
    category: TaskCategory;
    actorUserId: string;
  };
  /** Who/what created this. Users go through server actions; agents through
   *  `propose_object_change`/`suggest_task` tools. */
  actor: { kind: ActorKind; userId?: string | null };
}

function parseTaskPlannedDate(type: EntityRow['type'], value: string | null): string | null {
  if (value === null) return null;
  if (type !== 'task') throw new Error('Only tasks can have a planned date');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value.startsWith('0000-')) {
    throw new Error('Planned date must be a valid calendar date');
  }
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
    throw new Error('Planned date must be a valid calendar date');
  }
  return value;
}

export async function createObject(
  db: Db,
  scope: TeamScopeCore,
  input: CreateObjectInput,
): Promise<ObjectRow> {
  await scope.requireMembership();
  const name = input.canonicalName.trim();
  if (!name) throw new Error('canonicalName is required');
  const plannedDate = parseTaskPlannedDate(input.type, input.plannedDate ?? null);

  // Owner/assignee FK is to `users.id` (system-wide), so the FK alone
  // does not prove team membership. Without this gate an actor (human
  // or agent) could plant a foreign user, and later `updateObject` fan-
  // out would deliver a notification whose summary leaks the entity
  // name to a non-member. Verify membership before the write.
  if (input.ownerUserId) await scope.requireTeamMember(input.ownerUserId);
  if (input.assigneeUserId && input.assigneeUserId !== input.ownerUserId) {
    await scope.requireTeamMember(input.assigneeUserId);
  }
  if (input.initialManualTaskCategory) {
    if (input.type !== 'task') throw new Error('Only tasks can have a category');
    if (input.precomputedTaskCategory) {
      throw new Error('A task category cannot be both manual and precomputed');
    }
    await scope.requireTeamMember(input.initialManualTaskCategory.actorUserId);
  }
  const initialManualTaskCategory = input.initialManualTaskCategory
    ? {
        category: taskCategorySchema.parse(input.initialManualTaskCategory.category),
        actorUserId: input.initialManualTaskCategory.actorUserId,
      }
    : null;

  const txResult = await db.transaction(async (tx) => {
    let primaryProject: { id: string; canonicalName: string } | null = null;
    if (input.parentObjectId !== undefined && input.parentObjectId !== null) {
      if (input.type !== 'task') throw new Error('Only tasks can have a primary project');
      if (!UUID_RE.test(input.parentObjectId)) throw new Error('Invalid project id');
      const project = await lockActiveProject(tx, scope.teamId, input.parentObjectId);
      if (!project) throw new Error('Project not found');
      primaryProject = project;
    }
    const taskPacket =
      input.type === 'task'
        ? buildTaskCategoryPacket({
            title: name,
            ...(input.aliases ? { aliases: input.aliases } : {}),
            ...(input.metadata ? { metadata: input.metadata } : {}),
            ...(primaryProject ? { primaryProjectName: primaryProject.canonicalName } : {}),
          })
        : null;
    const taskCategoryHash = taskPacket
      ? taskCategoryInputHash(taskPacket, TIMELINE_MODELS.taskCategorization.id)
      : null;
    const parsedPrecomputedCategory = taskCategorySchema.safeParse(
      input.precomputedTaskCategory?.category,
    );
    const precomputedTaskCategory =
      taskPacket &&
      taskCategoryHash &&
      input.precomputedTaskCategory &&
      parsedPrecomputedCategory.success &&
      input.precomputedTaskCategory.inputHash === taskCategoryHash &&
      input.precomputedTaskCategory.taxonomyVersion === TASK_CATEGORY_TAXONOMY_VERSION &&
      Number.isFinite(input.precomputedTaskCategory.confidence) &&
      input.precomputedTaskCategory.confidence >= 0 &&
      input.precomputedTaskCategory.confidence <= 1 &&
      input.precomputedTaskCategory.model.trim().length > 0
        ? { ...input.precomputedTaskCategory, category: parsedPrecomputedCategory.data }
        : null;
    const categoryReady = initialManualTaskCategory !== null || precomputedTaskCategory !== null;
    const categoryRequestPending = Boolean(taskPacket && taskCategoryHash && !categoryReady);
    const requestedCategoryHash = categoryRequestPending ? taskCategoryHash : null;
    const insertRows = await tx
      .insert(entities)
      .values({
        teamId: scope.teamId,
        type: input.type,
        canonicalName: name,
        status: input.status ?? 'open',
        stage: input.stage ?? null,
        priority: input.priority ?? null,
        ownerUserId: input.ownerUserId ?? null,
        assigneeUserId: input.assigneeUserId ?? null,
        dueAt: input.dueAt ?? null,
        plannedDate,
        plannedDateRevisionAt:
          input.plannedDate !== undefined
            ? (input.plannedDateEvidence?.assertedAt ?? new Date())
            : null,
        plannedDateEvidenceId: input.plannedDateEvidence?.rawEventId ?? null,
        recordFieldRevisions: Object.fromEntries(
          maintainedRecordFields(input.type).flatMap((field) => {
            const evidence = input.taskFieldEvidence?.[field];
            if (input[field] === undefined || (!evidence && input.actor.kind !== 'user')) return [];
            return [
              [
                field,
                {
                  assertedAt: (evidence?.assertedAt ?? new Date()).toISOString(),
                  rawEventId: evidence?.rawEventId ?? null,
                },
              ],
            ];
          }),
        ),
        aliases: input.aliases ?? [],
        metadata: input.metadata ?? {},
        sourceEventId: null,
        agentSuggested: false,
        taskCategory:
          initialManualTaskCategory?.category ?? precomputedTaskCategory?.category ?? null,
        taskCategoryMode: taskPacket ? (initialManualTaskCategory ? 'manual' : 'automatic') : null,
        taskCategorySource: initialManualTaskCategory
          ? 'user'
          : precomputedTaskCategory
            ? 'llm'
            : null,
        taskCategoryStatus: categoryReady ? 'ready' : categoryRequestPending ? 'pending' : null,
        taskCategoryAppliedInputHash: precomputedTaskCategory?.inputHash ?? null,
        taskCategoryRequestedInputHash: requestedCategoryHash,
        taskCategoryTaxonomyVersion:
          taskPacket && (categoryReady || categoryRequestPending)
            ? TASK_CATEGORY_TAXONOMY_VERSION
            : null,
        taskCategoryUpdatedAt:
          taskPacket && (categoryReady || categoryRequestPending) ? new Date() : null,
      })
      .returning();
    const row = insertRows[0];
    if (!row) throw new Error('Failed to create object');

    // Audit event for the create itself. One row per object, field='__create__'
    // so the UI can group create/edit/archive consistently.
    const rawEventId = randomUUID();
    const eventText = `${input.actor.kind === 'agent' ? 'Agent created' : 'Created'} ${input.type}: ${name}`;
    const eventInsert = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: input.actor.kind === 'user' ? (input.actor.userId ?? null) : null,
        source: 'system',
        contentText: eventText,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'object_create',
          metadata: {
            entity_id: row.id,
            actor_kind: input.actor.kind,
          },
          snapshot: {
            entity_id: row.id,
            object_type: input.type,
            canonical_name: name,
            status: row.status,
            stage: row.stage,
            priority: row.priority,
            owner_user_id: row.ownerUserId,
            assignee_user_id: row.assigneeUserId,
            due_at: row.dueAt?.toISOString() ?? null,
            ...(input.approvalProof && hasGuestRecordProjection(input.type)
              ? { approval_proof: input.approvalProof }
              : {}),
            aliases: row.aliases,
            metadata: row.metadata,
            actor_kind: input.actor.kind,
            actor_user_id: input.actor.userId ?? null,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = eventInsert[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: eventText,
    });

    const [creation] = await tx
      .insert(objectChanges)
      .values({
        teamId: scope.teamId,
        entityId: row.id,
        actorUserId: input.actor.userId ?? null,
        actorKind: input.actor.kind,
        status: 'applied',
        field: '__create__',
        previousValue: null,
        newValue: { type: input.type, canonicalName: name, status: row.status },
        sourceEventId: null,
      })
      .returning({ id: objectChanges.id });
    if (creation) {
      await attachRecordWriteProof(
        tx,
        row,
        sourceEventId,
        SHAREABLE_RECORD_FIELDS.map((field) => ({ field, id: creation.id })),
      );
    }
    if (initialManualTaskCategory) {
      await tx.insert(taskCategoryAssignments).values({
        teamId: scope.teamId,
        entityId: row.id,
        category: initialManualTaskCategory.category,
        source: 'user',
        mode: 'manual',
        actorUserId: initialManualTaskCategory.actorUserId,
        taxonomyVersion: TASK_CATEGORY_TAXONOMY_VERSION,
        outcome: 'applied',
      });
      await tx.insert(objectChanges).values({
        teamId: scope.teamId,
        entityId: row.id,
        actorUserId: initialManualTaskCategory.actorUserId,
        actorKind: 'user',
        status: 'applied',
        field: 'taskCategory',
        previousValue: null,
        newValue: initialManualTaskCategory.category,
        sourceEventId: null,
      });
    } else if (precomputedTaskCategory) {
      await tx.insert(taskCategoryAssignments).values({
        teamId: scope.teamId,
        entityId: row.id,
        category: precomputedTaskCategory.category,
        source: 'llm',
        mode: 'automatic',
        confidence: precomputedTaskCategory.confidence,
        model: precomputedTaskCategory.model,
        promptVersion: TASK_CATEGORY_PROMPT_VERSION,
        taxonomyVersion: TASK_CATEGORY_TAXONOMY_VERSION,
        inputHash: precomputedTaskCategory.inputHash,
        outcome: 'applied',
        latencyMs: 0,
      });
      await tx.insert(objectChanges).values({
        teamId: scope.teamId,
        entityId: row.id,
        actorUserId: null,
        actorKind: 'agent',
        status: 'applied',
        field: 'taskCategory',
        previousValue: null,
        newValue: precomputedTaskCategory.category,
        sourceEventId: null,
      });
    }
    await emitObjectDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId: row.id,
      objectType: input.type,
      canonicalName: name,
      actor: input.actor,
      sourceEventId,
      operation: 'create',
      systemEventKind: 'object_create',
    });

    if (primaryProject) {
      // task → parent via `child` edge (the row reads "task is a child of parent")
      const [relationship] = await tx
        .insert(entityRelationships)
        .values({
          teamId: scope.teamId,
          fromEntityId: row.id,
          toEntityId: primaryProject.id,
          kind: 'child',
          createdBy: input.actor.userId ?? null,
        })
        .onConflictDoNothing()
        .returning({ id: entityRelationships.id });
      if (relationship) {
        const relationshipEventId = randomUUID();
        const relationshipText = `Set project for task ${name}: ${primaryProject.canonicalName}`;
        const [relationshipEvent] = await tx
          .insert(rawEvents)
          .values({
            id: relationshipEventId,
            teamId: scope.teamId,
            authorUserId: input.actor.kind === 'user' ? (input.actor.userId ?? null) : null,
            source: 'system',
            contentText: relationshipText,
            occurredAt: new Date(),
            visibility: 'team',
            sourceMetadata: systemDirectWriteSourceMetadata({
              rawEventId: relationshipEventId,
              kind: 'relationship_create',
              metadata: {
                relationship_id: relationship.id,
                task_id: row.id,
                project_id: primaryProject.id,
              },
              snapshot: {
                relationship_id: relationship.id,
                from_entity_id: row.id,
                to_entity_id: primaryProject.id,
                relationship_kind: 'child',
                task_name: name,
                project_name: primaryProject.canonicalName,
                actor_kind: input.actor.kind,
                actor_user_id: input.actor.userId ?? null,
              },
            }),
          })
          .returning({ id: rawEvents.id });
        const relationshipSourceEventId = relationshipEvent?.id ?? null;
        await normalizeSystemRawEventEvidence({
          db: tx,
          teamId: scope.teamId,
          rawEventId: relationshipSourceEventId,
        });
        await reconcileObjectAuditLinks(tx, {
          teamId: scope.teamId,
          rawEventId: relationshipSourceEventId,
          text: relationshipText,
        });
        await tx.insert(objectChanges).values({
          teamId: scope.teamId,
          entityId: row.id,
          actorUserId: input.actor.userId ?? null,
          actorKind: input.actor.kind,
          status: 'applied',
          field: 'primaryProjectId',
          previousValue: null,
          newValue: primaryProject.id,
          sourceEventId: null,
        });
        await emitRelationshipDirectWriteOutput({
          db: tx,
          teamId: scope.teamId,
          userId: scope.userId,
          relationshipId: relationship.id,
          fromEntityId: row.id,
          toEntityId: primaryProject.id,
          relationshipKind: 'child',
          actor: { kind: input.actor.kind, userId: input.actor.userId ?? null },
          sourceEventId: relationshipSourceEventId,
          operation: 'link',
          systemEventKind: 'relationship_create',
        });
      }
    }

    const dueDateCalendarSync = await syncObjectDueDateCalendarEvent(tx, row);
    await notifyObjectDueDate(tx, row, input.actor);

    return { object: toObjectRow(row), dueDateCalendarSync, requestedCategoryHash };
  });

  // Embed AFTER the transaction commits so the worker (which reads from a
  // separate connection) sees the row. Two points per object: the workspace
  // narrative ('object' scope) and the entity disambiguation text ('entity'
  // scope) — different retrieval modes share the row.
  runOrDeferPostCommit(scope, () => {
    const effectsDb = scope.postCommitDb ?? db;
    fireAndForgetEmbed(() => embedQueue.enqueueObjectEmbedJob(scope.teamId, txResult.object.id), {
      teamId: scope.teamId,
      objectId: txResult.object.id,
      op: 'createObject',
    });
    fireAndForgetEmbed(() => embedQueue.enqueueEntityEmbedJob(scope.teamId, txResult.object.id), {
      teamId: scope.teamId,
      entityId: txResult.object.id,
      op: 'createObject',
    });
    refreshObjectAndLinkedParentSummaries(effectsDb, scope, txResult.object, {
      teamId: scope.teamId,
      op: 'createObject',
    });
    fireAndForgetEmbed(
      () => dispatchDueDateCalendarEffects({ teamId: scope.teamId }, txResult.dueDateCalendarSync),
      {
        teamId: scope.teamId,
        op: 'createObjectDueDateCalendar',
      },
    );
    if (txResult.requestedCategoryHash) {
      const inputHash = txResult.requestedCategoryHash;
      fireAndForgetEmbed(
        async () => {
          await embedQueue.enqueueTaskCategoryJob({
            teamId: scope.teamId,
            taskId: txResult.object.id,
            inputHash,
            trigger: 'create',
          });
        },
        {
          teamId: scope.teamId,
          taskId: txResult.object.id,
          op: 'createObject:taskCategory',
        },
      );
    }
  });
  return txResult.object;
}

type PostCommitEffect = () => void | Promise<void>;

interface ObjectMutationOptions {
  expectedUpdatedAt?: string | undefined;
  plannedDateEvidence?: TaskFieldEvidence | undefined;
  taskFieldEvidence?: Partial<Record<MaintainedRecordField, TaskFieldEvidence>>;
  taskFieldApprovalItemId?: string;
  undoTaskFieldChanges?: Partial<Record<MaintainedTaskField | 'plannedDate', string>>;
  approvalProof?: RecordApprovalProof;
  transactionClient?: DbOrTx;
  postCommitEffects?: PostCommitEffect[];
  requireActive?: boolean;
}

/**
 * Apply a patch to an object. Each changed field gets its own immutable
 * `object_changes` row; a single `raw_events` row anchors the whole patch
 * so the timeline shows one entry per save (not one per field). Owner and
 * assignee receive an `object_changed` notification — fan-out is in-process
 * for v1 and out-of-scope for fan-out queues. Returns the updated row plus
 * the list of fields that actually changed (no-op patches return `[]`).
 */
export async function updateObject(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
  patch: ObjectPatch,
  actor: UpdateActor,
  options?: ObjectMutationOptions & { archiveSuggestedProjectIfUnusedForItemId?: string },
): Promise<{ object: ObjectRow; changedFields: string[] }> {
  await scope.requireMembership();
  if (!UUID_RE.test(entityId)) throw new Error('Invalid entity id');

  // See createObject — owner/assignee FK is system-wide, so verify the
  // referenced user actually belongs to this team before letting an
  // edit reassign to a foreign user. Skip when the patch clears the
  // field (`null`) — that's always safe.
  if (patch.ownerUserId) await scope.requireTeamMember(patch.ownerUserId);
  if (patch.assigneeUserId && patch.assigneeUserId !== patch.ownerUserId) {
    await scope.requireTeamMember(patch.assigneeUserId);
  }

  const txResult = await (options?.transactionClient ?? db).transaction(async (tx) => {
    const currentRows = await tx
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.id, entityId),
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .for('update')
      .limit(1);
    const currentRow = currentRows[0];
    if (!currentRow) throw new ObjectNotFoundError();
    const current: EntityRow = currentRow;
    if (options?.expectedUpdatedAt && current.updatedAt.toISOString() !== options.expectedUpdatedAt)
      throw new StaleWorkspaceStateError();
    if (options?.requireActive && current.archivedAt) throw new Error('Object is archived');

    const unchangedResult = () => ({
      object: toObjectRow(current),
      changedFields: [] as string[],
      changeIds: [] as string[],
      dueDateCalendarSync: mergeDueDateCalendarSyncResults([]),
      requestedCategoryHash: null as string | null,
      linkedTaskCategoryJobs: [] as { taskId: string; inputHash: string }[],
      linkedTaskCategoryFanout: null as {
        projectId: string;
        projectVersion: string;
        afterTaskId: string;
      } | null,
    });
    const undoChanges = options?.undoTaskFieldChanges;
    const undoIds = Object.values(undoChanges ?? {});
    if (undoChanges && undoIds.length) {
      if (current.type !== 'task') throw new StaleWorkspaceStateError();
      const currentIds = {
        plannedDate: current.plannedDateChangeId,
        ...Object.fromEntries(
          MAINTAINED_TASK_FIELDS.map((field) => [
            field,
            current.recordFieldRevisions[field]?.changeId,
          ]),
        ),
      };
      if (
        Object.entries(undoChanges).some(
          ([field, id]) => currentIds[field as keyof typeof currentIds] !== id,
        )
      ) {
        const reversed = await tx
          .select({ id: objectChanges.undoesChangeId })
          .from(objectChanges)
          .where(
            and(
              eq(objectChanges.teamId, scope.teamId),
              eq(objectChanges.entityId, entityId),
              inArray(objectChanges.undoesChangeId, undoIds),
            ),
          );
        if (new Set(reversed.map((row) => row.id)).size === undoIds.length)
          return unchangedResult();
        throw new Error('A task field changed again. Open the task to edit its current values.');
      }
    }
    const suggestionItemId = options?.archiveSuggestedProjectIfUnusedForItemId;
    if (suggestionItemId) {
      const metadata = recordFromUnknown(current.metadata);
      if (
        current.type !== 'project' ||
        current.archivedAt !== null ||
        metadata.agent_suggestion_project_for_item_id !== suggestionItemId
      ) {
        return unchangedResult();
      }
      const [unused] = await tx
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.id, current.id),
            eq(entities.teamId, scope.teamId),
            suggestedProjectIsUnusedCondition(scope.teamId, sql`${current.id}`),
          ),
        )
        .limit(1);
      if (!unused) return unchangedResult();
    }

    const changes: {
      field: string;
      previousValue: unknown;
      newValue: unknown;
    }[] = [];
    const next: Record<string, unknown> = {};

    function diff<K extends keyof EntityRow>(field: K, candidate: EntityRow[K] | undefined): void {
      if (candidate === undefined) return;
      const before = current[field];
      // Date comparison: equal-by-time wins; otherwise stable-stringify so
      // metadata `{a:1,b:2}` and `{b:2,a:1}` aren't reported as a change.
      // A naive JSON.stringify treats key order as significant and would
      // spam `object_changes`/`raw_events` with phantom rows every time
      // the form serializes metadata in a different order.
      const equal =
        before instanceof Date && candidate instanceof Date
          ? before.getTime() === candidate.getTime()
          : stableStringify(before) === stableStringify(candidate);
      if (equal) return;
      changes.push({ field: field, previousValue: before, newValue: candidate });
      next[field] = candidate;
    }

    const fieldRevisions = {
      ...(options?.taskFieldEvidence && Object.keys(options.taskFieldEvidence).length
        ? await readRecordFieldProvenance(tx, scope.teamId, entityId, current.recordFieldRevisions)
        : current.recordFieldRevisions),
    };
    const maintainedFields = maintainedRecordFields(current.type);
    const revisedFields = new Set<MaintainedRecordField>();
    function diffMaintainedField<K extends MaintainedRecordField>(
      field: K,
      candidate: EntityRow[K] | undefined,
    ): void {
      if (candidate === undefined) return;
      if (!maintainedFields.includes(field)) {
        diff(field, candidate);
        return;
      }
      const asserted = options?.taskFieldEvidence?.[field];
      const prior = fieldRevisions[field];
      const latest = prior?.assertedAt ? Date.parse(prior.assertedAt) : 0;
      if (
        asserted &&
        prior &&
        (asserted.assertedAt.getTime() <= latest || asserted.rawEventId === prior.rawEventId)
      ) {
        return;
      }
      const previousCount = changes.length;
      diff(field, candidate);
      const unchanged = changes.length === previousCount;
      if (unchanged && !asserted) return;
      fieldRevisions[field] = {
        assertedAt: (asserted?.assertedAt ?? new Date(Math.max(Date.now(), latest))).toISOString(),
        rawEventId: unchanged && prior?.rawEventId === null ? null : (asserted?.rawEventId ?? null),
        ...(prior?.changeId ? { changeId: prior.changeId } : {}),
        ...(unchanged && prior?.writeEventId ? { writeEventId: prior.writeEventId } : {}),
      };
      revisedFields.add(field);
      next.recordFieldRevisions = fieldRevisions;
    }
    if (patch.canonicalName !== undefined) {
      const trimmed = patch.canonicalName.trim();
      if (!trimmed) throw new Error('canonicalName cannot be empty');
      diffMaintainedField('canonicalName', trimmed);
    }
    diffMaintainedField('status', patch.status);
    diffMaintainedField('stage', patch.stage);
    if (patch.priority !== undefined) diff('priority', patch.priority);
    if (patch.ownerUserId !== undefined) diff('ownerUserId', patch.ownerUserId);
    diffMaintainedField('assigneeUserId', patch.assigneeUserId);
    diffMaintainedField('dueAt', patch.dueAt);
    if (patch.plannedDate !== undefined) {
      const asserted = options?.plannedDateEvidence;
      if (
        asserted &&
        current.plannedDateRevisionAt &&
        (asserted.assertedAt <= current.plannedDateRevisionAt ||
          asserted.rawEventId === current.plannedDateEvidenceId)
      ) {
        if (patch.plannedDate !== current.plannedDate && revisedFields.size === 0) {
          throw new StaleWorkspaceStateError();
        }
      } else {
        diff('plannedDate', parseTaskPlannedDate(patch.type ?? current.type, patch.plannedDate));
        if (asserted || patch.plannedDate !== current.plannedDate) {
          next.plannedDateRevisionAt =
            asserted?.assertedAt ??
            new Date(Math.max(Date.now(), current.plannedDateRevisionAt?.getTime() ?? 0));
          next.plannedDateEvidenceId =
            patch.plannedDate === current.plannedDate &&
            current.plannedDateRevisionAt &&
            current.plannedDateEvidenceId === null
              ? null
              : (asserted?.rawEventId ?? null);
        }
      }
    } else if (patch.type !== undefined && patch.type !== 'task' && current.plannedDate !== null) {
      diff('plannedDate', null);
      next.plannedDateRevisionAt = new Date();
      next.plannedDateEvidenceId = null;
    }
    if (patch.aliases !== undefined) diff('aliases', patch.aliases);
    if (patch.metadata !== undefined) {
      const currentMetadata = recordFromUnknown(current.metadata);
      diff('metadata', mergeObjectMetadata(currentMetadata, patch.metadata));
    }
    if (patch.archivedAt !== undefined) diff('archivedAt', patch.archivedAt);
    if (patch.type !== undefined) diff('type', patch.type);

    if (changes.length === 0) {
      if (next.plannedDateRevisionAt !== undefined || revisedFields.size > 0) {
        await tx.update(entities).set(next).where(eq(entities.id, entityId));
      }
      return unchangedResult();
    }

    let requestedCategoryHash: string | null = null;
    const nextType = (next.type as EntityRow['type'] | undefined) ?? current.type;
    const nextArchivedAt =
      next.archivedAt === undefined ? current.archivedAt : (next.archivedAt as Date | null);
    if (current.type === 'project' && nextType !== 'project') {
      const [linkedCount] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(entityRelationships)
        .innerJoin(
          entities,
          and(
            eq(entities.teamId, entityRelationships.teamId),
            eq(entities.id, entityRelationships.fromEntityId),
            eq(entities.type, 'task'),
            isNull(entities.mergedIntoId),
          ),
        )
        .where(
          and(
            eq(entityRelationships.teamId, scope.teamId),
            eq(entityRelationships.toEntityId, current.id),
            eq(entityRelationships.kind, 'child'),
          ),
        );
      if ((linkedCount?.total ?? 0) > 0) {
        throw new Error(
          `Reassign or remove ${linkedCount?.total ?? 0} linked task projects before changing this project type`,
        );
      }
    }
    if (current.type !== 'task' && nextType === 'task') {
      const projectEdges = await tx
        .select({ id: entityRelationships.id })
        .from(entityRelationships)
        .innerJoin(
          entities,
          and(
            eq(entities.teamId, entityRelationships.teamId),
            eq(entities.id, entityRelationships.toEntityId),
            eq(entities.type, 'project'),
            isNull(entities.mergedIntoId),
          ),
        )
        .where(
          and(
            eq(entityRelationships.teamId, scope.teamId),
            eq(entityRelationships.fromEntityId, current.id),
            eq(entityRelationships.kind, 'child'),
          ),
        )
        .limit(2);
      if (projectEdges.length > 1) {
        throw new Error(
          'Resolve multiple project relationships before changing this object to a task',
        );
      }
    }
    if (current.type === 'task' && nextType !== 'task') {
      Object.assign(next, {
        taskCategory: null,
        taskCategoryMode: null,
        taskCategorySource: null,
        taskCategoryStatus: null,
        taskCategoryAppliedInputHash: null,
        taskCategoryRequestedInputHash: null,
        taskCategoryTaxonomyVersion: null,
        taskCategoryUpdatedAt: null,
      });
    } else if (current.type !== 'task' && nextType === 'task') {
      Object.assign(next, {
        taskCategory: null,
        taskCategoryMode: 'automatic',
        taskCategorySource: null,
        taskCategoryStatus: null,
        taskCategoryAppliedInputHash: null,
        taskCategoryRequestedInputHash: null,
        taskCategoryTaxonomyVersion: null,
        taskCategoryUpdatedAt: null,
      });
      if (nextArchivedAt === null) {
        const packet = await taskCategoryPacketForRow(tx, scope.teamId, {
          id: current.id,
          canonicalName: (next.canonicalName as string | undefined) ?? current.canonicalName,
          aliases: next.aliases ?? current.aliases,
          metadata: next.metadata ?? current.metadata,
        });
        const inputHash = taskCategoryInputHash(packet, TIMELINE_MODELS.taskCategorization.id);
        requestedCategoryHash = inputHash;
        Object.assign(next, {
          taskCategoryStatus: 'pending',
          taskCategoryRequestedInputHash: inputHash,
          taskCategoryTaxonomyVersion: TASK_CATEGORY_TAXONOMY_VERSION,
          taskCategoryUpdatedAt: new Date(),
        });
      }
    } else if (
      nextType === 'task' &&
      nextArchivedAt === null &&
      current.taskCategoryMode !== 'manual' &&
      (changes.some((change) =>
        ['canonicalName', 'aliases', 'metadata', 'type'].includes(change.field),
      ) ||
        (current.archivedAt !== null && next.archivedAt === null))
    ) {
      const packet = await taskCategoryPacketForRow(tx, scope.teamId, {
        id: current.id,
        canonicalName: (next.canonicalName as string | undefined) ?? current.canonicalName,
        aliases: next.aliases ?? current.aliases,
        metadata: next.metadata ?? current.metadata,
      });
      const inputHash = taskCategoryInputHash(packet, TIMELINE_MODELS.taskCategorization.id);
      const existingInputHash =
        current.taskCategoryStatus === 'ready'
          ? current.taskCategoryAppliedInputHash
          : current.taskCategoryRequestedInputHash;
      const restoringPendingRequest =
        current.archivedAt !== null &&
        current.taskCategoryStatus === 'pending' &&
        inputHash === existingInputHash;
      if (inputHash !== existingInputHash || restoringPendingRequest) {
        requestedCategoryHash = inputHash;
        Object.assign(next, {
          taskCategoryMode: 'automatic',
          taskCategoryStatus: 'pending',
          taskCategoryRequestedInputHash: inputHash,
          taskCategoryTaxonomyVersion: TASK_CATEGORY_TAXONOMY_VERSION,
          taskCategoryUpdatedAt: new Date(),
        });
      }
    }

    const updatedRows = await tx
      .update(entities)
      .set({ ...next, updatedAt: new Date() })
      .where(eq(entities.id, entityId))
      .returning();
    const updated = updatedRows[0];
    if (!updated) throw new Error('Update failed');

    const linkedTaskCategoryInvalidation =
      updated.type === 'project' &&
      changes.some((change) => change.field === 'canonicalName' || change.field === 'type')
        ? await invalidateLinkedTaskCategoriesForProject(tx, scope.teamId, updated)
        : { jobs: [], fanout: null };

    const summary = changes
      .map((c) => `${c.field}: ${JSON.stringify(c.previousValue)} → ${JSON.stringify(c.newValue)}`)
      .join('; ');
    const rawEventId = randomUUID();
    const eventText = `${actor.kind === 'agent' ? 'Agent applied' : 'Updated'} ${updated.type}: ${updated.canonicalName} — ${summary}`;
    const eventInsert = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: actor.kind === 'user' ? actor.userId : null,
        source: 'system',
        contentText: eventText,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'object_update',
          metadata: {
            entity_id: entityId,
            actor_kind: actor.kind,
            changed_fields: changes.map((c) => c.field),
          },
          snapshot: {
            entity_id: entityId,
            object_type: updated.type,
            canonical_name: updated.canonicalName,
            actor_kind: actor.kind,
            actor_user_id: actor.userId ?? null,
            ...(options?.approvalProof && hasGuestRecordProjection(updated.type)
              ? { approval_proof: options.approvalProof }
              : {}),
            changes,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = eventInsert[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: eventText,
    });

    const changeRows = await tx
      .insert(objectChanges)
      .values(
        changes.map((c) => ({
          teamId: scope.teamId,
          entityId,
          actorUserId: actor.userId,
          actorKind: actor.kind,
          status: 'applied' as const,
          field: c.field,
          previousValue: c.previousValue as never,
          newValue: c.newValue as never,
          sourceEventId: null,
          approvalItemId: options?.taskFieldApprovalItemId,
          undoesChangeId: undoChanges?.[c.field as MaintainedTaskField | 'plannedDate'],
        })),
      )
      .returning({ id: objectChanges.id, field: objectChanges.field });
    for (const field of revisedFields) {
      const change = changeRows.find((row) => row.field === field);
      const revision = fieldRevisions[field];
      if (change && revision) revision.changeId = change.id;
    }
    if (revisedFields.size > 0) {
      await tx
        .update(entities)
        .set({ recordFieldRevisions: fieldRevisions })
        .where(eq(entities.id, entityId));
    }
    const plannedDateChange = changeRows.find((change) => change.field === 'plannedDate');
    if (plannedDateChange) {
      await tx
        .update(entities)
        .set({ plannedDateChangeId: plannedDateChange.id })
        .where(eq(entities.id, entityId));
    }
    await attachRecordWriteProof(tx, updated, sourceEventId, changeRows);
    const reconciliationOperation =
      changes.length === 1 && changes[0]?.field === 'archivedAt' && updated.archivedAt !== null
        ? 'archive_or_cancel'
        : 'update';
    await emitObjectDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId,
      objectType: updated.type,
      canonicalName: updated.canonicalName,
      actor,
      sourceEventId,
      operation: reconciliationOperation,
      systemEventKind: 'object_update',
      changedFields: changes.map((c) => c.field),
      changes,
    });

    // Fan out to owner + assignee. The actor shouldn't notify themselves on
    // their own change, so we filter actor.userId out. Dedup by recipient so
    // when owner == assignee they get one row, not two.
    const recipients = new Set<string>();
    if (updated.ownerUserId) recipients.add(updated.ownerUserId);
    if (updated.assigneeUserId) recipients.add(updated.assigneeUserId);
    if (actor.userId) recipients.delete(actor.userId);
    const firstChangeId = changeRows[0]?.id ?? null;
    if (recipients.size > 0 && firstChangeId) {
      await tx.insert(notifications).values(
        Array.from(recipients).map((uid) => ({
          teamId: scope.teamId,
          userId: uid,
          kind: 'object_changed' as const,
          entityId,
          objectChangeId: firstChangeId,
          summary: `${updated.canonicalName}: ${summary}`,
          payload: {
            entity_id: entityId,
            changed_fields: changes.map((c) => c.field),
          },
        })),
      );
    }

    const dueDateRelevantChange = changes.some((c) =>
      [
        'canonicalName',
        'type',
        'status',
        'ownerUserId',
        'assigneeUserId',
        'dueAt',
        'archivedAt',
      ].includes(c.field),
    );
    const dueDateCalendarSyncResults: DueDateCalendarSyncResult[] = [];
    if (dueDateRelevantChange) {
      dueDateCalendarSyncResults.push(await syncObjectDueDateCalendarEvent(tx, updated));
      if (shouldNotifyObjectDueDateOnUpdate(changes, current, updated)) {
        await notifyObjectDueDate(tx, updated, actor);
      }
    }
    if (changes.some((c) => ['canonicalName', 'type', 'archivedAt'].includes(c.field))) {
      const shouldNotifyActiveBoardItems = changes.some((c) => c.field === 'canonicalName');
      dueDateCalendarSyncResults.push(
        await syncBoardItemDueDatesForObject(tx, scope, updated, {
          actor,
          notifyActive:
            shouldNotifyActiveBoardItems ||
            (current.archivedAt !== null &&
              updated.archivedAt === null &&
              changes.some((c) => c.field === 'archivedAt')),
        }),
      );
    }

    return {
      object: toObjectRow(updated),
      changedFields: changes.map((c) => c.field),
      changeIds: changeRows.map((r) => r.id),
      dueDateCalendarSync: mergeDueDateCalendarSyncResults(dueDateCalendarSyncResults),
      requestedCategoryHash,
      linkedTaskCategoryJobs: linkedTaskCategoryInvalidation.jobs,
      linkedTaskCategoryFanout: linkedTaskCategoryInvalidation.fanout,
    };
  });

  const runPostCommitEffects = () => {
    const effectsDb = scope.postCommitDb ?? db;
    // Re-embed object + entity on every update — the narrative text bakes in
    // status/stage/owner/etc., so any patch can shift the vector. Skip when
    // the patch was a no-op (no actual changes).
    if (txResult.changedFields.length > 0) {
      fireAndForgetEmbed(() => embedQueue.enqueueObjectEmbedJob(scope.teamId, entityId), {
        teamId: scope.teamId,
        objectId: entityId,
        op: 'updateObject',
      });
      // Only re-embed entity when its text inputs (canonicalName/aliases/type)
      // actually changed — those drive the entity disambiguation point. A
      // pure status flip doesn't need a new entity vector.
      const entityFieldChanged = txResult.changedFields.some(
        (f) => f === 'canonicalName' || f === 'aliases' || f === 'type',
      );
      if (entityFieldChanged) {
        fireAndForgetEmbed(() => embedQueue.enqueueEntityEmbedJob(scope.teamId, entityId), {
          teamId: scope.teamId,
          entityId,
          op: 'updateObject',
        });
      }
      for (const changeId of txResult.changeIds) {
        fireAndForgetEmbed(() => embedQueue.enqueueObjectChangeEmbedJob(scope.teamId, changeId), {
          teamId: scope.teamId,
          changeId,
          op: 'updateObject',
        });
      }
      refreshObjectAndLinkedParentSummaries(effectsDb, scope, txResult.object, {
        teamId: scope.teamId,
        op: 'updateObject',
      });
    }
    fireAndForgetEmbed(
      () => dispatchDueDateCalendarEffects({ teamId: scope.teamId }, txResult.dueDateCalendarSync),
      {
        teamId: scope.teamId,
        op: 'updateObjectDueDateCalendar',
      },
    );
    if (txResult.requestedCategoryHash) {
      enqueueTaskCategoryBestEffort(
        {
          teamId: scope.teamId,
          taskId: entityId,
          inputHash: txResult.requestedCategoryHash,
          trigger: 'context_change',
        },
        { teamId: scope.teamId, taskId: entityId, op: 'updateObject:taskCategory' },
      );
    }
    enqueueProjectTaskCategoryInvalidation(
      scope.teamId,
      { jobs: txResult.linkedTaskCategoryJobs, fanout: txResult.linkedTaskCategoryFanout },
      'updateObject',
    );
  };
  const postCommitEffects = options?.postCommitEffects ?? scope.postCommitEffects;
  if (postCommitEffects) postCommitEffects.push(runPostCommitEffects);
  else runPostCommitEffects();
  return { object: txResult.object, changedFields: txResult.changedFields };
}

export async function archiveObject(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
  actor: UpdateActor,
  options?: ObjectMutationOptions,
): Promise<ObjectRow & { changedFields: string[] }> {
  await scope.requireMembership();
  const [current] = await (options?.transactionClient ?? db)
    .select()
    .from(entities)
    .where(
      and(
        eq(entities.id, entityId),
        eq(entities.teamId, scope.teamId),
        isNull(entities.mergedIntoId),
      ),
    )
    .limit(1);
  if (!current) throw new ObjectNotFoundError();
  if (current.archivedAt) return { ...toObjectRow(current), changedFields: [] };

  const result = await updateObject(
    db,
    scope,
    entityId,
    { archivedAt: new Date() },
    actor,
    options,
  );
  return { ...result.object, changedFields: result.changedFields };
}

export async function archiveSuggestedProjectIfUnused(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
  suggestionItemId: string,
  actor: UpdateActor,
  options?: ObjectMutationOptions,
): Promise<boolean> {
  const result = await updateObject(db, scope, entityId, { archivedAt: new Date() }, actor, {
    ...options,
    archiveSuggestedProjectIfUnusedForItemId: suggestionItemId,
  });
  return result.changedFields.includes('archivedAt');
}

function suggestionCreatedObjectAdoptionCondition(
  teamId: string,
  entityId: string,
  suggestionItemId: string,
): SQL {
  // Compared in SQL: a JS Date drops microseconds, so rows written with the
  // object itself would look like later activity.
  const createdAt = entities.createdAt;
  return sql`(
    EXISTS (
      SELECT 1
      FROM object_changes AS adoption_change
      WHERE adoption_change.team_id = ${teamId}
        AND adoption_change.entity_id = ${entityId}
        AND adoption_change.actor_kind = 'user'
        AND adoption_change.status = 'applied'
        AND adoption_change.changed_at > ${createdAt}
    )
    OR EXISTS (
      SELECT 1
      FROM object_notes AS adoption_note
      WHERE adoption_note.team_id = ${teamId}
        AND adoption_note.entity_id = ${entityId}
        AND adoption_note.author_user_id IS NOT NULL
        AND adoption_note.deleted_at IS NULL
        AND adoption_note.created_at > ${createdAt}
    )
    OR EXISTS (
      SELECT 1
      FROM board_items AS adoption_board_item
      WHERE adoption_board_item.team_id = ${teamId}
        AND adoption_board_item.entity_id = ${entityId}
        AND adoption_board_item.archived_at IS NULL
        AND adoption_board_item.created_at > ${createdAt}
    )
    OR EXISTS (
      SELECT 1
      FROM entity_relationships AS adoption_relationship
      WHERE adoption_relationship.team_id = ${teamId}
        AND (
          adoption_relationship.from_entity_id = ${entityId}
          OR adoption_relationship.to_entity_id = ${entityId}
        )
        AND adoption_relationship.created_by IS NOT NULL
        AND adoption_relationship.created_at > ${createdAt}
    )
    OR EXISTS (
      SELECT 1
      FROM raw_events AS approved_artifact_event
      INNER JOIN agent_suggestion_items AS approved_artifact_item
        ON approved_artifact_item.id::text =
          approved_artifact_event.source_metadata ->> 'agent_suggestion_item_id'
        AND approved_artifact_item.team_id = approved_artifact_event.team_id
      WHERE approved_artifact_event.team_id = ${teamId}
        AND approved_artifact_event.occurred_at > ${createdAt}
        AND approved_artifact_item.id <> ${suggestionItemId}
        AND approved_artifact_item.status = 'accepted'
        AND (
          (
            approved_artifact_event.source_metadata ->> 'kind' = 'object_note_create'
            AND approved_artifact_event.source_metadata ->> 'entity_id' = ${entityId}
          )
          OR (
            approved_artifact_event.source_metadata ->> 'kind' = 'relationship_create'
            AND (
              approved_artifact_event.source_metadata ->> 'from_entity_id' = ${entityId}
              OR approved_artifact_event.source_metadata ->> 'to_entity_id' = ${entityId}
            )
          )
        )
    )
    OR EXISTS (
      SELECT 1
      FROM agent_suggestion_items AS accepted_update_item
      WHERE accepted_update_item.team_id = ${teamId}
        AND accepted_update_item.id <> ${suggestionItemId}
        AND accepted_update_item.status = 'accepted'
        AND accepted_update_item.operation = 'update'
        AND accepted_update_item.target_kind IN ('task', 'object')
        AND (
          accepted_update_item.target_id = ${entityId}
          OR accepted_update_item.result_id = ${entityId}
        )
        AND accepted_update_item.resolved_at > ${createdAt}
    )
  )`;
}

export async function archiveSuggestionCreatedObjectIfUnadopted(
  db: Db,
  scope: TeamScopeCore,
  suggestionItemId: string,
  actor: UpdateActor,
  options?: ObjectMutationOptions,
): Promise<'archived' | 'adopted' | 'missing'> {
  await scope.requireMembership();
  if (!UUID_RE.test(suggestionItemId)) throw new Error('Invalid suggestion item id');
  const postCommitEffects = options?.postCommitEffects ?? scope.postCommitEffects ?? [];
  const runsOwnPostCommitEffects =
    options?.postCommitEffects === undefined && scope.postCommitEffects === undefined;
  const outcome = await (options?.transactionClient ?? db).transaction(async (tx) => {
    const [created] = await tx
      .select({
        id: entities.id,
        type: entities.type,
        archivedAt: entities.archivedAt,
      })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
          sql`${entities.metadata} ->> 'agent_suggestion_item_id' = ${suggestionItemId}`,
        ),
      )
      .for('update')
      .limit(1);
    if (!created) return 'missing' as const;
    if (created.archivedAt) return 'archived' as const;

    const [adopted] = await tx
      .select({ id: entities.id })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, scope.teamId),
          eq(entities.id, created.id),
          suggestionCreatedObjectAdoptionCondition(scope.teamId, created.id, suggestionItemId),
        ),
      )
      .limit(1);
    if (adopted) return 'adopted' as const;

    if (created.type === 'task') {
      await setTaskProject(db, scope, created.id, null, actor, {
        transactionClient: tx,
        postCommitEffects,
      });
    }
    await archiveObject(db, scope, created.id, actor, {
      transactionClient: tx,
      postCommitEffects,
    });
    return 'archived' as const;
  });
  if (runsOwnPostCommitEffects) {
    for (const effect of postCommitEffects) {
      await Promise.resolve(effect());
    }
  }
  return outcome;
}

export async function unarchiveObject(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
  actor: UpdateActor,
  expectedUpdatedAt?: string,
): Promise<ObjectRow & { changedFields: string[] }> {
  const result = await updateObject(db, scope, entityId, { archivedAt: null }, actor, {
    expectedUpdatedAt,
  });
  return { ...result.object, changedFields: result.changedFields };
}

export async function addRelationship(
  db: Db,
  scope: TeamScopeCore,
  input: {
    fromEntityId: string;
    toEntityId: string;
    kind: RelationshipKind;
    actorUserId: string | null;
    // Optional so existing user-driven callers (server actions) keep working
    // without passing an actor. Agent tools that call this helper should pass
    // `{ kind: 'agent', userId: null }` so the audit row attributes the link
    // to the agent, not a user.
    actor?: UpdateActor;
    metadata?: Record<string, unknown>;
  },
): Promise<{ id: string } | null> {
  await scope.requireMembership();
  if (!UUID_RE.test(input.fromEntityId) || !UUID_RE.test(input.toEntityId)) {
    throw new Error('Invalid entity id');
  }
  if (input.fromEntityId === input.toEntityId) {
    throw new Error('Cannot link an object to itself');
  }
  const endpoints = canonicalRelationshipEndpoints(
    input.fromEntityId,
    input.toEntityId,
    input.kind,
  );

  const result = await db.transaction(async (tx) => {
    // Both endpoints must belong to this team. Re-select to validate.
    const ends = await tx
      .select({
        id: entities.id,
        canonicalName: entities.canonicalName,
        type: entities.type,
        aliases: entities.aliases,
        metadata: entities.metadata,
        archivedAt: entities.archivedAt,
        taskCategoryMode: entities.taskCategoryMode,
      })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, scope.teamId),
          inArray(entities.id, [endpoints.fromEntityId, endpoints.toEntityId]),
          isNull(entities.mergedIntoId),
        ),
      )
      // Project mutations lock the project before linked tasks. Use the same
      // order here; employment updates lock company before person, then UUID within each type.
      .orderBy(
        sql`CASE WHEN ${entities.type} = 'project' THEN 0 WHEN ${entities.type} = 'task' THEN 1 WHEN ${entities.type} = 'company' THEN 2 WHEN ${entities.type} = 'person' THEN 3 ELSE 4 END`,
        asc(entities.id),
      )
      .for('update');
    if (ends.length !== 2) throw new Error('Both objects must belong to this team');
    if (
      ends.some(
        (endpoint) =>
          endpoint.archivedAt !== null &&
          typeof recordFromUnknown(endpoint.metadata).agent_suggestion_project_for_item_id ===
            'string',
      )
    ) {
      throw new Error('Archived suggested projects cannot receive new relationships');
    }

    const from = ends.find((row) => row.id === endpoints.fromEntityId);
    const to = ends.find((row) => row.id === endpoints.toEntityId);
    const isTaskProjectHierarchy =
      (input.kind === 'child' && from?.type === 'task' && to?.type === 'project') ||
      (input.kind === 'parent' && from?.type === 'project' && to?.type === 'task');
    if (isTaskProjectHierarchy) {
      throw new Error('Use the task Project field to manage a primary project');
    }
    // Person↔company employment is owned by the Company picker (`setPersonCompany`).
    // Generic `related` links would collide with that singular primary and get wiped
    // when the picker changes.
    if (
      input.kind === 'related' &&
      ((from?.type === 'person' && to?.type === 'company') ||
        (from?.type === 'company' && to?.type === 'person'))
    ) {
      throw new Error('Use the person Company field to manage employment');
    }

    const inserted = await tx
      .insert(entityRelationships)
      .values({
        teamId: scope.teamId,
        fromEntityId: endpoints.fromEntityId,
        toEntityId: endpoints.toEntityId,
        kind: input.kind,
        createdBy: input.actorUserId,
      })
      .onConflictDoNothing()
      .returning({ id: entityRelationships.id });
    const row = inserted[0] ?? null;
    // onConflictDoNothing returns nothing on a duplicate; skip audit writes
    // in that case — the relationship already existed and the prior insert
    // logged it. Mirrors the email-event dedup path.
    if (!row) {
      const existing = await tx
        .select({ id: entityRelationships.id })
        .from(entityRelationships)
        .where(
          and(
            eq(entityRelationships.teamId, scope.teamId),
            eq(entityRelationships.fromEntityId, endpoints.fromEntityId),
            eq(entityRelationships.toEntityId, endpoints.toEntityId),
            eq(entityRelationships.kind, input.kind),
          ),
        )
        .limit(1);
      return existing[0] ?? null;
    }

    const fromEnt = ends.find((e) => e.id === endpoints.fromEntityId);
    const toEnt = ends.find((e) => e.id === endpoints.toEntityId);
    const summary = `Linked ${fromEnt?.canonicalName ?? endpoints.fromEntityId} → ${toEnt?.canonicalName ?? endpoints.toEntityId} (${input.kind})`;

    const rawEventId = randomUUID();
    const ev = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: input.actorUserId,
        source: 'system',
        contentText: summary,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'relationship_create',
          metadata: {
            ...(input.metadata ?? {}),
            relationship_id: row.id,
            from_entity_id: endpoints.fromEntityId,
            to_entity_id: endpoints.toEntityId,
            relationship_kind: input.kind,
          },
          snapshot: {
            relationship_id: row.id,
            from_entity_id: endpoints.fromEntityId,
            from_canonical_name: fromEnt?.canonicalName ?? null,
            to_entity_id: endpoints.toEntityId,
            to_canonical_name: toEnt?.canonicalName ?? null,
            relationship_kind: input.kind,
            actor_kind: input.actor?.kind ?? 'user',
            actor_user_id: input.actor?.userId ?? input.actorUserId,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = ev[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: summary,
    });

    // Write one object_change row per endpoint so both object pages surface
    // the link in their "Recent changes" pane. Newer-first sorts naturally.
    await tx.insert(objectChanges).values([
      {
        teamId: scope.teamId,
        entityId: endpoints.fromEntityId,
        actorUserId: input.actor?.userId ?? input.actorUserId,
        actorKind: input.actor?.kind ?? 'user',
        status: 'applied',
        field: '__relationship_create__',
        previousValue: null,
        newValue: { relationship_id: row.id, to: endpoints.toEntityId, kind: input.kind },
        sourceEventId: null,
      },
      {
        teamId: scope.teamId,
        entityId: endpoints.toEntityId,
        actorUserId: input.actor?.userId ?? input.actorUserId,
        actorKind: input.actor?.kind ?? 'user',
        status: 'applied',
        field: '__relationship_create__',
        previousValue: null,
        newValue: { relationship_id: row.id, from: endpoints.fromEntityId, kind: input.kind },
        sourceEventId: null,
      },
    ]);
    await emitRelationshipDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      relationshipId: row.id,
      fromEntityId: endpoints.fromEntityId,
      toEntityId: endpoints.toEntityId,
      relationshipKind: input.kind,
      actor: {
        kind: input.actor?.kind ?? 'user',
        userId: input.actor?.userId ?? input.actorUserId,
      },
      sourceEventId,
      operation: 'link',
      systemEventKind: 'relationship_create',
    });

    return row;
  });
  if (result) {
    runOrDeferPostCommit(scope, () => {
      const effectsDb = scope.postCommitDb ?? db;
      for (const objectId of [endpoints.fromEntityId, endpoints.toEntityId]) {
        void fireAndForgetObjectSummaryRefresh(effectsDb, scope, objectId, {
          teamId: scope.teamId,
          objectId,
          relationshipId: result.id,
          op: 'addRelationship',
        });
      }
    });
  }
  return result;
}

export async function listPrimaryProjectsForTasks(
  db: Db,
  scope: TeamScopeCore,
  taskIds: string[],
): Promise<TaskPrimaryProjectRow[]> {
  await scope.requireMembership();
  const ids = Array.from(new Set(taskIds.filter((id) => UUID_RE.test(id)))).slice(
    0,
    TASK_PRIMARY_PROJECT_LOOKUP_LIMIT,
  );
  if (ids.length === 0) return [];
  const tasks = alias(entities, 'primary_project_tasks');
  return db
    .select({
      taskId: entityRelationships.fromEntityId,
      projectId: entities.id,
      projectName: entities.canonicalName,
      archivedAt: entities.archivedAt,
    })
    .from(entityRelationships)
    .innerJoin(
      tasks,
      and(
        eq(tasks.teamId, entityRelationships.teamId),
        eq(tasks.id, entityRelationships.fromEntityId),
        eq(tasks.type, 'task'),
        isNull(tasks.mergedIntoId),
      ),
    )
    .innerJoin(
      entities,
      and(
        eq(entities.teamId, entityRelationships.teamId),
        eq(entities.id, entityRelationships.toEntityId),
      ),
    )
    .where(
      and(
        eq(entityRelationships.teamId, scope.teamId),
        inArray(entityRelationships.fromEntityId, ids),
        eq(entityRelationships.kind, 'child'),
        eq(entities.type, 'project'),
        isNull(entities.mergedIntoId),
        sql`1 = (
          SELECT count(*)
          FROM entity_relationships AS candidate_project_rel
          INNER JOIN entities AS candidate_project
            ON candidate_project.id = candidate_project_rel.to_entity_id
            AND candidate_project.team_id = candidate_project_rel.team_id
          WHERE candidate_project_rel.team_id = ${entityRelationships.teamId}
            AND candidate_project_rel.from_entity_id = ${entityRelationships.fromEntityId}
            AND candidate_project_rel.kind = 'child'
            AND candidate_project.type = 'project'
            AND candidate_project.merged_into_id IS NULL
        )`,
      ),
    )
    .orderBy(asc(entityRelationships.createdAt), asc(entityRelationships.id));
}

export async function auditTaskPrimaryProjectEdges(
  db: Db,
  scope: TeamScopeCore,
): Promise<{ ambiguousTaskIds: string[]; hasMore: boolean }> {
  await scope.requireMembership();
  const tasks = alias(entities, 'ambiguous_primary_project_tasks');
  const projects = alias(entities, 'ambiguous_primary_projects');
  const rows = await db
    .select({ taskId: entityRelationships.fromEntityId })
    .from(entityRelationships)
    .innerJoin(
      tasks,
      and(
        eq(tasks.teamId, entityRelationships.teamId),
        eq(tasks.id, entityRelationships.fromEntityId),
        eq(tasks.type, 'task'),
        isNull(tasks.mergedIntoId),
        isNull(tasks.archivedAt),
      ),
    )
    .innerJoin(
      projects,
      and(
        eq(projects.teamId, entityRelationships.teamId),
        eq(projects.id, entityRelationships.toEntityId),
        eq(projects.type, 'project'),
        isNull(projects.mergedIntoId),
      ),
    )
    .where(and(eq(entityRelationships.teamId, scope.teamId), eq(entityRelationships.kind, 'child')))
    .groupBy(entityRelationships.fromEntityId)
    .having(sql`count(*) > 1`)
    .orderBy(asc(entityRelationships.fromEntityId))
    .limit(101);
  return {
    ambiguousTaskIds: rows.slice(0, 100).map((row) => row.taskId),
    hasMore: rows.length > 100,
  };
}

export async function setTaskProject(
  db: Db,
  scope: TeamScopeCore,
  taskId: string,
  projectId: string | null,
  actor: UpdateActor,
  options?: ObjectMutationOptions & { preserveUserChangesAfter?: Date },
): Promise<{ changed: boolean; project: TaskPrimaryProjectRow | null; touchedIds: string[] }> {
  await scope.requireMembership();
  if (!UUID_RE.test(taskId) || (projectId !== null && !UUID_RE.test(projectId))) {
    throw new Error('Invalid entity id');
  }

  const result = await (options?.transactionClient ?? db).transaction(async (tx) => {
    // Match relationship creation and project mutations: project before linked tasks.
    const project = projectId ? await lockActiveProject(tx, scope.teamId, projectId) : null;
    if (projectId && !project) throw new Error('Project not found');

    const [task] = await tx
      .select({
        id: entities.id,
        canonicalName: entities.canonicalName,
        type: entities.type,
        aliases: entities.aliases,
        metadata: entities.metadata,
        taskCategoryMode: entities.taskCategoryMode,
      })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, scope.teamId),
          eq(entities.id, taskId),
          isNull(entities.mergedIntoId),
          isNull(entities.archivedAt),
        ),
      )
      .for('update')
      .limit(1);
    if (task?.type !== 'task') throw new Error('Task not found');

    const existing = await tx
      .select({
        id: entityRelationships.id,
        projectId: entityRelationships.toEntityId,
        projectName: entities.canonicalName,
        archivedAt: entities.archivedAt,
      })
      .from(entityRelationships)
      .innerJoin(
        entities,
        and(
          eq(entities.teamId, entityRelationships.teamId),
          eq(entities.id, entityRelationships.toEntityId),
          eq(entities.type, 'project'),
        ),
      )
      .where(
        and(
          eq(entityRelationships.teamId, scope.teamId),
          eq(entityRelationships.fromEntityId, taskId),
          eq(entityRelationships.kind, 'child'),
          isNull(entities.mergedIntoId),
        ),
      )
      .for('update', { of: entityRelationships });

    if (actor.kind === 'agent' && options?.preserveUserChangesAfter) {
      const [userOverride] = await tx
        .select({ id: objectChanges.id })
        .from(objectChanges)
        .where(
          and(
            eq(objectChanges.teamId, scope.teamId),
            eq(objectChanges.entityId, taskId),
            eq(objectChanges.actorKind, 'user'),
            eq(objectChanges.status, 'applied'),
            eq(objectChanges.field, 'primaryProjectId'),
            gt(objectChanges.changedAt, options.preserveUserChangesAfter),
          ),
        )
        .limit(1);
      if (userOverride) {
        const current = existing.length === 1 ? existing[0] : null;
        return {
          changed: false,
          project: current
            ? {
                taskId,
                projectId: current.projectId,
                projectName: current.projectName,
                archivedAt: current.archivedAt,
              }
            : null,
          touchedIds: [] as string[],
          requestedCategoryHash: null as string | null,
        };
      }
    }

    if (
      (existing.length === 0 && projectId === null) ||
      (existing.length === 1 && existing[0]?.projectId === projectId)
    ) {
      return {
        changed: false,
        project: project
          ? {
              taskId,
              projectId: project.id,
              projectName: project.canonicalName,
              archivedAt: project.archivedAt,
            }
          : null,
        touchedIds: [] as string[],
        requestedCategoryHash: null as string | null,
      };
    }

    if (existing.length > 0) {
      await tx.delete(entityRelationships).where(
        inArray(
          entityRelationships.id,
          existing.map((row) => row.id),
        ),
      );
    }

    const [created] = project
      ? await tx
          .insert(entityRelationships)
          .values({
            teamId: scope.teamId,
            fromEntityId: taskId,
            toEntityId: project.id,
            kind: 'child',
            createdBy: actor.userId,
          })
          .returning({ id: entityRelationships.id })
      : [];

    const previous = existing.map((row) => ({ id: row.projectId, name: row.projectName }));
    const eventText = project
      ? `Set project for task ${task.canonicalName}: ${project.canonicalName}`
      : `Removed project from task ${task.canonicalName}`;
    const rawEventId = randomUUID();
    const [event] = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: actor.kind === 'user' ? actor.userId : null,
        source: 'system',
        contentText: eventText,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: project ? 'relationship_create' : 'relationship_delete',
          metadata: {
            task_id: taskId,
            previous_project_ids: previous.map((row) => row.id),
            project_id: project?.id ?? null,
          },
          snapshot: {
            task_id: taskId,
            task_name: task.canonicalName,
            previous_projects: previous,
            project_id: project?.id ?? null,
            project_name: project?.canonicalName ?? null,
            actor_kind: actor.kind,
            actor_user_id: actor.userId,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = event?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: eventText,
    });

    await tx.insert(objectChanges).values({
      teamId: scope.teamId,
      entityId: taskId,
      actorUserId: actor.userId,
      actorKind: actor.kind,
      status: 'applied',
      field: 'primaryProjectId',
      previousValue: previous.length === 1 ? previous[0]?.id : previous.map((row) => row.id),
      newValue: project?.id ?? null,
      sourceEventId: null,
    });

    for (const old of existing) {
      await emitRelationshipDirectWriteOutput({
        qualificationAnchorId: taskId,
        db: tx,
        teamId: scope.teamId,
        userId: scope.userId,
        relationshipId: old.id,
        fromEntityId: taskId,
        toEntityId: old.projectId,
        relationshipKind: 'child',
        actor,
        sourceEventId,
        operation: 'unlink',
        systemEventKind: 'relationship_delete',
      });
    }
    if (created && project) {
      await emitRelationshipDirectWriteOutput({
        qualificationAnchorId: taskId,
        db: tx,
        teamId: scope.teamId,
        userId: scope.userId,
        relationshipId: created.id,
        fromEntityId: taskId,
        toEntityId: project.id,
        relationshipKind: 'child',
        actor,
        sourceEventId,
        operation: 'link',
        systemEventKind: 'relationship_create',
      });
    }

    let requestedCategoryHash: string | null = null;
    if (task.taskCategoryMode === 'automatic') {
      const packet = await taskCategoryPacketForRow(tx, scope.teamId, task);
      requestedCategoryHash = taskCategoryInputHash(packet, TIMELINE_MODELS.taskCategorization.id);
      await tx
        .update(entities)
        .set({
          taskCategoryStatus: 'pending',
          taskCategoryRequestedInputHash: requestedCategoryHash,
          taskCategoryTaxonomyVersion: TASK_CATEGORY_TAXONOMY_VERSION,
          taskCategoryUpdatedAt: new Date(),
        })
        .where(and(eq(entities.teamId, scope.teamId), eq(entities.id, taskId)));
    }

    return {
      changed: true,
      project: project
        ? {
            taskId,
            projectId: project.id,
            projectName: project.canonicalName,
            archivedAt: project.archivedAt,
          }
        : null,
      touchedIds: [
        taskId,
        ...existing.map((row) => row.projectId),
        ...(project ? [project.id] : []),
      ],
      requestedCategoryHash,
    };
  });

  const runPostCommitEffects = () => {
    const effectsDb = scope.postCommitDb ?? db;
    for (const objectId of new Set(result.touchedIds)) {
      void fireAndForgetObjectSummaryRefresh(effectsDb, scope, objectId, {
        teamId: scope.teamId,
        objectId,
        taskId,
        op: 'setTaskProject',
      });
    }
    if (result.requestedCategoryHash) {
      enqueueTaskCategoryBestEffort(
        {
          teamId: scope.teamId,
          taskId,
          inputHash: result.requestedCategoryHash,
          trigger: 'project_change',
        },
        { teamId: scope.teamId, taskId, op: 'setTaskProject:taskCategory' },
      );
    }
  };
  const postCommitEffects = options?.postCommitEffects ?? scope.postCommitEffects;
  if (postCommitEffects) postCommitEffects.push(runPostCommitEffects);
  else runPostCommitEffects();
  return { changed: result.changed, project: result.project, touchedIds: result.touchedIds };
}

export async function listPrimaryCompaniesForPeople(
  db: Db,
  scope: TeamScopeCore,
  personIds: string[],
): Promise<PersonPrimaryCompanyRow[]> {
  await scope.requireMembership();
  const ids = Array.from(new Set(personIds.filter((id) => UUID_RE.test(id)))).slice(0, 500);
  if (ids.length === 0) return [];

  const people = alias(entities, 'primary_company_people');
  const companies = alias(entities, 'primary_companies');
  const rows = await db
    .select({
      personId: people.id,
      companyId: companies.id,
      companyName: companies.canonicalName,
      archivedAt: companies.archivedAt,
    })
    .from(entityRelationships)
    .innerJoin(
      people,
      and(
        eq(people.teamId, entityRelationships.teamId),
        or(
          eq(people.id, entityRelationships.fromEntityId),
          eq(people.id, entityRelationships.toEntityId),
        ),
        eq(people.type, 'person'),
        isNull(people.mergedIntoId),
      ),
    )
    .innerJoin(
      companies,
      and(
        eq(companies.teamId, entityRelationships.teamId),
        or(
          and(
            eq(entityRelationships.fromEntityId, people.id),
            eq(companies.id, entityRelationships.toEntityId),
          ),
          and(
            eq(entityRelationships.toEntityId, people.id),
            eq(companies.id, entityRelationships.fromEntityId),
          ),
        ),
        eq(companies.type, 'company'),
        isNull(companies.mergedIntoId),
      ),
    )
    .where(
      and(
        eq(entityRelationships.teamId, scope.teamId),
        inArray(people.id, ids),
        eq(entityRelationships.kind, 'related'),
      ),
    )
    .orderBy(asc(entityRelationships.createdAt), asc(entityRelationships.id));

  // Prefer the oldest company link when a person has several related companies so
  // the Company picker stays populated after Connected work "Link" adds another.
  const seen = new Set<string>();
  const primary: PersonPrimaryCompanyRow[] = [];
  for (const row of rows) {
    if (seen.has(row.personId)) continue;
    seen.add(row.personId);
    primary.push(row);
  }
  return primary;
}

export async function setPersonCompany(
  db: Db,
  scope: TeamScopeCore,
  personId: string,
  companyId: string | null,
  actor: UpdateActor,
  options?: ObjectMutationOptions,
): Promise<{ changed: boolean; company: PersonPrimaryCompanyRow | null; touchedIds: string[] }> {
  await scope.requireMembership();
  if (!UUID_RE.test(personId) || (companyId !== null && !UUID_RE.test(companyId))) {
    throw new Error('Invalid entity id');
  }

  const result = await (options?.transactionClient ?? db).transaction(async (tx) => {
    const company = companyId ? await lockActiveCompany(tx, scope.teamId, companyId) : null;
    if (companyId && !company) throw new Error('Company not found');

    const [person] = await tx
      .select({
        id: entities.id,
        canonicalName: entities.canonicalName,
        type: entities.type,
      })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, scope.teamId),
          eq(entities.id, personId),
          isNull(entities.mergedIntoId),
          isNull(entities.archivedAt),
        ),
      )
      .for('update')
      .limit(1);
    if (person?.type !== 'person') throw new Error('Person not found');

    const people = alias(entities, 'existing_company_people');
    const companies = alias(entities, 'existing_companies');
    const existing = await tx
      .select({
        id: entityRelationships.id,
        companyId: companies.id,
        companyName: companies.canonicalName,
        archivedAt: companies.archivedAt,
      })
      .from(entityRelationships)
      .innerJoin(
        people,
        and(
          eq(people.teamId, entityRelationships.teamId),
          or(
            eq(people.id, entityRelationships.fromEntityId),
            eq(people.id, entityRelationships.toEntityId),
          ),
          eq(people.id, personId),
          eq(people.type, 'person'),
        ),
      )
      .innerJoin(
        companies,
        and(
          eq(companies.teamId, entityRelationships.teamId),
          or(
            and(
              eq(entityRelationships.fromEntityId, personId),
              eq(companies.id, entityRelationships.toEntityId),
            ),
            and(
              eq(entityRelationships.toEntityId, personId),
              eq(companies.id, entityRelationships.fromEntityId),
            ),
          ),
          eq(companies.type, 'company'),
          isNull(companies.mergedIntoId),
        ),
      )
      .where(
        and(eq(entityRelationships.teamId, scope.teamId), eq(entityRelationships.kind, 'related')),
      )
      .orderBy(asc(entityRelationships.createdAt), asc(entityRelationships.id))
      .for('update', { of: entityRelationships });

    // Oldest person↔company related link is the primary (matches listPrimaryCompaniesForPeople).
    const primary = existing[0] ?? null;
    if ((primary?.companyId ?? null) === companyId) {
      return {
        changed: false,
        company: company
          ? {
              personId,
              companyId: company.id,
              companyName: company.canonicalName,
              archivedAt: company.archivedAt,
            }
          : primary
            ? {
                personId,
                companyId: primary.companyId,
                companyName: primary.companyName,
                archivedAt: primary.archivedAt,
              }
            : null,
        touchedIds: [] as string[],
      };
    }

    // Company field is exclusive: replace every person↔company related edge so the
    // picker cannot leave stale secondary employment links behind.
    if (existing.length > 0) {
      await tx.delete(entityRelationships).where(
        inArray(
          entityRelationships.id,
          existing.map((row) => row.id),
        ),
      );
    }

    const endpoints =
      company !== null ? canonicalRelationshipEndpoints(personId, company.id, 'related') : null;
    const [created] =
      company && endpoints
        ? await tx
            .insert(entityRelationships)
            .values({
              teamId: scope.teamId,
              fromEntityId: endpoints.fromEntityId,
              toEntityId: endpoints.toEntityId,
              kind: 'related',
              createdBy: actor.userId,
            })
            .returning({ id: entityRelationships.id })
        : [];

    const previous = existing.map((row) => ({ id: row.companyId, name: row.companyName }));
    const eventText = company
      ? `Set company for person ${person.canonicalName}: ${company.canonicalName}`
      : `Removed company from person ${person.canonicalName}`;
    const rawEventId = randomUUID();
    const [event] = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: actor.kind === 'user' ? actor.userId : null,
        source: 'system',
        contentText: eventText,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: company ? 'relationship_create' : 'relationship_delete',
          metadata: {
            person_id: personId,
            previous_company_ids: previous.map((row) => row.id),
            company_id: company?.id ?? null,
          },
          snapshot: {
            person_id: personId,
            person_name: person.canonicalName,
            previous_companies: previous,
            company_id: company?.id ?? null,
            company_name: company?.canonicalName ?? null,
            actor_kind: actor.kind,
            actor_user_id: actor.userId,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = event?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: eventText,
    });

    await tx.insert(objectChanges).values({
      teamId: scope.teamId,
      entityId: personId,
      actorUserId: actor.userId,
      actorKind: actor.kind,
      status: 'applied',
      field: 'primaryCompanyId',
      previousValue: previous.length === 1 ? previous[0]?.id : previous.map((row) => row.id),
      newValue: company?.id ?? null,
      sourceEventId: null,
    });

    for (const old of existing) {
      const oldEndpoints = canonicalRelationshipEndpoints(personId, old.companyId, 'related');
      await emitRelationshipDirectWriteOutput({
        qualificationAnchorId: personId,
        db: tx,
        teamId: scope.teamId,
        userId: scope.userId,
        relationshipId: old.id,
        fromEntityId: oldEndpoints.fromEntityId,
        toEntityId: oldEndpoints.toEntityId,
        relationshipKind: 'related',
        actor,
        sourceEventId,
        operation: 'unlink',
        systemEventKind: 'relationship_delete',
      });
    }
    if (created && company && endpoints) {
      await emitRelationshipDirectWriteOutput({
        qualificationAnchorId: personId,
        db: tx,
        teamId: scope.teamId,
        userId: scope.userId,
        relationshipId: created.id,
        fromEntityId: endpoints.fromEntityId,
        toEntityId: endpoints.toEntityId,
        relationshipKind: 'related',
        actor,
        sourceEventId,
        operation: 'link',
        systemEventKind: 'relationship_create',
      });
    }

    return {
      changed: true,
      company: company
        ? {
            personId,
            companyId: company.id,
            companyName: company.canonicalName,
            archivedAt: company.archivedAt,
          }
        : null,
      touchedIds: [
        personId,
        ...existing.map((row) => row.companyId),
        ...(company ? [company.id] : []),
      ],
    };
  });

  const runPostCommitEffects = () => {
    const effectsDb = scope.postCommitDb ?? db;
    for (const objectId of new Set(result.touchedIds)) {
      void fireAndForgetObjectSummaryRefresh(effectsDb, scope, objectId, {
        teamId: scope.teamId,
        objectId,
        personId,
        op: 'setPersonCompany',
      });
    }
  };
  const postCommitEffects = options?.postCommitEffects ?? scope.postCommitEffects;
  if (postCommitEffects) postCommitEffects.push(runPostCommitEffects);
  else runPostCommitEffects();
  return { changed: result.changed, company: result.company, touchedIds: result.touchedIds };
}

export async function removeRelationship(
  db: Db,
  scope: TeamScopeCore,
  relationshipId: string,
  actor: UpdateActor = { kind: 'user', userId: null },
  expectedCurrent?: { fromEntityId: string; toEntityId: string; kind: string },
): Promise<{ removed: boolean; touchedIds: string[] }> {
  if (expectedCurrent) {
    await scope.requireMembership();
    const effects: (() => void | Promise<void>)[] = [];
    const result = await db.transaction(async (tx) => {
      const endpoints = await tx
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, scope.teamId),
            inArray(entities.id, [expectedCurrent.fromEntityId, expectedCurrent.toEntityId]),
            isNull(entities.mergedIntoId),
          ),
        )
        .orderBy(
          sql`CASE WHEN ${entities.type} = 'project' THEN 0 WHEN ${entities.type} = 'task' THEN 1 WHEN ${entities.type} = 'company' THEN 2 WHEN ${entities.type} = 'person' THEN 3 ELSE 4 END`,
          asc(entities.id),
        )
        .for('update');
      if (endpoints.length !== 2) throw new Error('Objects not found');
      const [rel] = await tx
        .select()
        .from(entityRelationships)
        .where(
          and(
            eq(entityRelationships.id, relationshipId),
            eq(entityRelationships.teamId, scope.teamId),
          ),
        )
        .for('update');
      if (
        rel?.fromEntityId !== expectedCurrent.fromEntityId ||
        rel.toEntityId !== expectedCurrent.toEntityId ||
        rel.kind !== expectedCurrent.kind
      )
        throw new StaleWorkspaceStateError();
      return removeRelationship(
        tx as unknown as Db,
        { ...scope, postCommitEffects: effects, postCommitDb: scope.postCommitDb ?? db },
        relationshipId,
        actor,
      );
    });
    if (scope.postCommitEffects) scope.postCommitEffects.push(...effects);
    else for (const effect of effects) await effect();
    return result;
  }
  await scope.requireMembership();
  if (!UUID_RE.test(relationshipId)) return { removed: false, touchedIds: [] };

  // Person↔company employment is exclusive. Clearing the primary Company edge
  // must go through setPersonCompany(null); surgical deletes are only for
  // legacy secondary employment links that bypassed the Company field.
  const preview = await db
    .select({
      id: entityRelationships.id,
      kind: entityRelationships.kind,
      fromEntityId: entityRelationships.fromEntityId,
      toEntityId: entityRelationships.toEntityId,
      fromType: entities.type,
    })
    .from(entityRelationships)
    .innerJoin(
      entities,
      and(
        eq(entities.teamId, entityRelationships.teamId),
        eq(entities.id, entityRelationships.fromEntityId),
      ),
    )
    .where(
      and(eq(entityRelationships.id, relationshipId), eq(entityRelationships.teamId, scope.teamId)),
    )
    .limit(1);
  const previewRel = preview[0];
  if (previewRel?.kind === 'related') {
    const [toRow] = await db
      .select({ type: entities.type })
      .from(entities)
      .where(and(eq(entities.teamId, scope.teamId), eq(entities.id, previewRel.toEntityId)))
      .limit(1);
    const fromType = previewRel.fromType;
    const toType = toRow?.type ?? null;
    const isPersonCompany =
      (fromType === 'person' && toType === 'company') ||
      (fromType === 'company' && toType === 'person');
    if (isPersonCompany) {
      const personId = fromType === 'person' ? previewRel.fromEntityId : previewRel.toEntityId;
      const companyId = fromType === 'company' ? previewRel.fromEntityId : previewRel.toEntityId;
      const [primary] = await listPrimaryCompaniesForPeople(db, scope, [personId]);
      if (primary?.companyId === companyId) {
        const cleared = await setPersonCompany(db, scope, personId, null, actor);
        return { removed: true, touchedIds: cleared.touchedIds };
      }
    }
  }

  const result = await db.transaction(async (tx) => {
    // Capture endpoints + kind before delete so the audit row has full
    // context. SELECT FOR UPDATE pins the row against a concurrent delete
    // (which would otherwise turn this into a no-op silently).
    const existing = await tx
      .select()
      .from(entityRelationships)
      .where(
        and(
          eq(entityRelationships.id, relationshipId),
          eq(entityRelationships.teamId, scope.teamId),
        ),
      )
      .for('update')
      .limit(1);
    const rel = existing[0];
    if (!rel) return null;

    if (rel.kind === 'child' || rel.kind === 'parent') {
      const endpoints = await tx
        .select({ id: entities.id, type: entities.type })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, scope.teamId),
            inArray(entities.id, [rel.fromEntityId, rel.toEntityId]),
          ),
        );
      const from = endpoints.find((row) => row.id === rel.fromEntityId);
      const to = endpoints.find((row) => row.id === rel.toEntityId);
      const isTaskProjectHierarchy =
        (rel.kind === 'child' && from?.type === 'task' && to?.type === 'project') ||
        (rel.kind === 'parent' && from?.type === 'project' && to?.type === 'task');
      if (isTaskProjectHierarchy) {
        throw new Error('Use the task Project field to manage a primary project');
      }
    }

    await tx.delete(entityRelationships).where(eq(entityRelationships.id, relationshipId));

    const rawEventId = randomUUID();
    const eventText = `Removed link (${rel.kind})`;
    const ev = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: actor.userId,
        source: 'system',
        contentText: eventText,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'relationship_delete',
          metadata: {
            relationship_id: rel.id,
            from_entity_id: rel.fromEntityId,
            to_entity_id: rel.toEntityId,
            relationship_kind: rel.kind,
          },
          snapshot: {
            relationship_id: rel.id,
            from_entity_id: rel.fromEntityId,
            to_entity_id: rel.toEntityId,
            relationship_kind: rel.kind,
            actor_kind: actor.kind,
            actor_user_id: actor.userId ?? null,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = ev[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: eventText,
    });

    await tx.insert(objectChanges).values([
      {
        teamId: scope.teamId,
        entityId: rel.fromEntityId,
        actorUserId: actor.userId,
        actorKind: actor.kind,
        status: 'applied',
        field: '__relationship_delete__',
        previousValue: { relationship_id: rel.id, to: rel.toEntityId, kind: rel.kind },
        newValue: null,
        sourceEventId: null,
      },
      {
        teamId: scope.teamId,
        entityId: rel.toEntityId,
        actorUserId: actor.userId,
        actorKind: actor.kind,
        status: 'applied',
        field: '__relationship_delete__',
        previousValue: { relationship_id: rel.id, from: rel.fromEntityId, kind: rel.kind },
        newValue: null,
        sourceEventId: null,
      },
    ]);
    await emitRelationshipDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      relationshipId: rel.id,
      fromEntityId: rel.fromEntityId,
      toEntityId: rel.toEntityId,
      relationshipKind: rel.kind,
      actor,
      sourceEventId,
      operation: 'unlink',
      systemEventKind: 'relationship_delete',
    });
    return { fromEntityId: rel.fromEntityId, toEntityId: rel.toEntityId };
  });
  if (!result) return { removed: false, touchedIds: [] };
  const touchedIds = [result.fromEntityId, result.toEntityId];
  runOrDeferPostCommit(scope, () => {
    for (const objectId of touchedIds) {
      void fireAndForgetObjectSummaryRefresh(scope.postCommitDb ?? db, scope, objectId, {
        teamId: scope.teamId,
        objectId,
        relationshipId,
        op: 'removeRelationship',
      });
    }
  });
  return { removed: true, touchedIds };
}

/** Notes are mutable; every CRUD writes raw_events + object_changes for audit. */
export async function createNote(
  db: Db,
  scope: TeamScopeCore,
  input: {
    entityId: string;
    body: string;
    authorUserId: string | null;
    metadata?: Record<string, unknown>;
    actor?: UpdateActor;
  },
): Promise<{ id: string }> {
  await scope.requireMembership();
  if (!UUID_RE.test(input.entityId)) throw new Error('Invalid entity id');
  const body = input.body.trim();
  if (!body) throw new Error('Note body cannot be empty');

  const result = await db.transaction(async (tx) => {
    // Verify entity belongs to team before writing the note.
    const ent = await tx
      .select({
        id: entities.id,
        canonicalName: entities.canonicalName,
        type: entities.type,
        archivedAt: entities.archivedAt,
        metadata: entities.metadata,
      })
      .from(entities)
      .where(
        and(
          eq(entities.id, input.entityId),
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .for('update')
      .limit(1);
    if (!ent[0]) throw new ObjectNotFoundError();
    if (
      ent[0].archivedAt !== null &&
      typeof recordFromUnknown(ent[0].metadata).agent_suggestion_project_for_item_id === 'string'
    ) {
      throw new Error('Archived suggested projects cannot receive new notes');
    }

    const noteRows = await tx
      .insert(objectNotes)
      .values({
        teamId: scope.teamId,
        entityId: input.entityId,
        authorUserId: input.authorUserId,
        body,
      })
      .returning({ id: objectNotes.id });
    const noteId = noteRows[0]?.id;
    if (!noteId) throw new Error('Failed to insert note');

    const rawEventId = randomUUID();
    const eventText = `Note on ${ent[0].type} "${ent[0].canonicalName}": ${body}`;
    const ev = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: input.authorUserId,
        source: 'system',
        contentText: eventText,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'object_note_create',
          metadata: {
            ...(input.metadata ?? {}),
            entity_id: input.entityId,
            note_id: noteId,
          },
          snapshot: {
            entity_id: input.entityId,
            note_id: noteId,
            body,
            actor_kind: input.actor?.kind ?? 'user',
            actor_user_id: input.actor ? (input.actor.userId ?? null) : input.authorUserId,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = ev[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: eventText,
    });
    await tx.insert(objectChanges).values({
      teamId: scope.teamId,
      entityId: input.entityId,
      actorUserId: input.actor ? (input.actor.userId ?? null) : input.authorUserId,
      actorKind: input.actor?.kind ?? 'user',
      status: 'applied',
      field: '__note_create__',
      previousValue: null,
      newValue: { note_id: noteId, body },
      sourceEventId: null,
    });
    await emitNoteDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId: input.entityId,
      noteId,
      actor: {
        kind: input.actor?.kind ?? 'user',
        userId: input.actor ? (input.actor.userId ?? null) : input.authorUserId,
      },
      sourceEventId,
      operation: 'create',
      systemEventKind: 'object_note_create',
      body,
    });

    const mentionResult = await persistObjectNoteMentions(tx, {
      teamId: scope.teamId,
      noteId,
      entityId: input.entityId,
      objectName: ent[0].canonicalName,
      body,
      authorUserId: input.authorUserId,
      actorKind: input.actor?.kind ?? 'user',
    });

    return {
      id: noteId,
      pingAgent: mentionResult.pingAgent,
      actorName: mentionResult.actorName,
      objectName: ent[0].canonicalName,
      objectType: ent[0].type,
    };
  });

  runOrDeferPostCommit(scope, () => {
    const effectsDb = scope.postCommitDb ?? db;
    fireAndForgetEmbed(() => embedQueue.enqueueObjectNoteEmbedJob(scope.teamId, result.id), {
      teamId: scope.teamId,
      noteId: result.id,
      op: 'createNote',
    });
    void fireAndForgetObjectSummaryRefresh(effectsDb, scope, input.entityId, {
      teamId: scope.teamId,
      objectId: input.entityId,
      noteId: result.id,
      op: 'createNote',
    });
    if (result.pingAgent && input.authorUserId) {
      void pingObjectDiscussionAgent({
        db: effectsDb,
        teamId: scope.teamId,
        userId: input.authorUserId,
        userName: result.actorName,
        entityId: input.entityId,
        objectName: result.objectName,
        objectType: result.objectType,
        noteId: result.id,
        body,
      }).catch((err: unknown) => {
        embedLog.error(
          { err, teamId: scope.teamId, noteId: result.id, op: 'pingObjectDiscussionAgent' },
          'failed to ping object discussion agent',
        );
      });
    }
  });
  return { id: result.id };
}

export async function listIdentityFacets(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
): Promise<IdentityFacetRow[]> {
  await scope.requireMembership();
  if (!UUID_RE.test(entityId)) return [];
  const rows = await db
    .select({
      id: objectIdentityFacets.id,
      entityId: objectIdentityFacets.entityId,
      kind: objectIdentityFacets.kind,
      value: objectIdentityFacets.value,
      normalizedValue: objectIdentityFacets.normalizedValue,
      provider: objectIdentityFacets.provider,
      externalId: objectIdentityFacets.externalId,
      linkedUserId: objectIdentityFacets.linkedUserId,
    })
    .from(objectIdentityFacets)
    .where(
      and(
        eq(objectIdentityFacets.teamId, scope.teamId),
        eq(objectIdentityFacets.entityId, entityId),
        eq(objectIdentityFacets.status, 'approved'),
        isNull(objectIdentityFacets.archivedAt),
      ),
    )
    .orderBy(objectIdentityFacets.kind, objectIdentityFacets.value);
  return rows;
}

export async function listIdentityFacetsForUser(
  db: Db,
  scope: TeamScopeCore,
  linkedUserId: string,
): Promise<IdentityFacetRow[]> {
  await scope.requireMembership();
  if (!UUID_RE.test(linkedUserId)) return [];
  const rows = await db
    .select({
      id: objectIdentityFacets.id,
      entityId: objectIdentityFacets.entityId,
      kind: objectIdentityFacets.kind,
      value: objectIdentityFacets.value,
      normalizedValue: objectIdentityFacets.normalizedValue,
      provider: objectIdentityFacets.provider,
      externalId: objectIdentityFacets.externalId,
      linkedUserId: objectIdentityFacets.linkedUserId,
    })
    .from(objectIdentityFacets)
    .where(
      and(
        eq(objectIdentityFacets.teamId, scope.teamId),
        eq(objectIdentityFacets.linkedUserId, linkedUserId),
        eq(objectIdentityFacets.status, 'approved'),
        isNull(objectIdentityFacets.archivedAt),
      ),
    )
    .orderBy(objectIdentityFacets.kind, objectIdentityFacets.value);
  return rows;
}

export async function createIdentityFacet(
  db: Db,
  scope: TeamScopeCore,
  input: IdentityFacetInput,
): Promise<{ id: string }> {
  await scope.requireMembership();
  if (!UUID_RE.test(input.entityId)) throw new Error('Invalid entity id');
  const value = input.value.trim();
  if (!value) throw new Error('Identity facet value cannot be empty');
  const normalizedInput = input.normalizedValue?.trim();
  const normalizedValue =
    input.kind === 'email' ||
    input.kind === 'phone' ||
    normalizedInput === undefined ||
    normalizedInput === ''
      ? normalizeIdentityFacet(input.kind, value)
      : normalizedInput;
  if (!normalizedValue) throw new Error('Identity facet normalized value cannot be empty');
  validateIdentityFacetValue(input.kind, normalizedValue);
  if (input.linkedUserId) await scope.requireTeamMember(input.linkedUserId);

  const result = await db.transaction(async (tx) => {
    const ent = await tx
      .select({ id: entities.id, type: entities.type, canonicalName: entities.canonicalName })
      .from(entities)
      .where(
        and(
          eq(entities.id, input.entityId),
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .for('update')
      .limit(1);
    if (!ent[0]) throw new ObjectNotFoundError();
    if (!objectSupportsIdentityFacets(ent[0].type)) {
      throw new Error('Identity facets can only be added to people and companies');
    }

    const duplicateConditions = [
      and(
        eq(objectIdentityFacets.kind, input.kind),
        eq(objectIdentityFacets.normalizedValue, normalizedValue),
      ),
    ];
    if (input.externalId) {
      duplicateConditions.push(
        and(
          eq(objectIdentityFacets.kind, input.kind),
          eq(objectIdentityFacets.externalId, input.externalId),
          input.provider
            ? eq(objectIdentityFacets.provider, input.provider)
            : isNull(objectIdentityFacets.provider),
        ),
      );
    }
    if (input.kind === 'timeline_user' && input.linkedUserId) {
      duplicateConditions.push(
        and(
          eq(objectIdentityFacets.kind, 'timeline_user'),
          eq(objectIdentityFacets.linkedUserId, input.linkedUserId),
        ),
      );
    }

    const existing = await tx
      .select({
        id: objectIdentityFacets.id,
        entityId: objectIdentityFacets.entityId,
        value: objectIdentityFacets.value,
        normalizedValue: objectIdentityFacets.normalizedValue,
        provider: objectIdentityFacets.provider,
        externalId: objectIdentityFacets.externalId,
        linkedUserId: objectIdentityFacets.linkedUserId,
        metadata: objectIdentityFacets.metadata,
      })
      .from(objectIdentityFacets)
      .where(
        and(
          eq(objectIdentityFacets.teamId, scope.teamId),
          eq(objectIdentityFacets.status, 'approved'),
          or(...duplicateConditions),
        ),
      )
      .limit(1);
    if (existing[0]) {
      if (existing[0].entityId !== input.entityId) {
        throw new Error('Identity facet already belongs to another object');
      }
      const mergedMetadata = {
        ...((existing[0].metadata && typeof existing[0].metadata === 'object'
          ? existing[0].metadata
          : {}) as Record<string, unknown>),
        ...(input.metadata ?? {}),
      };
      await tx
        .update(objectIdentityFacets)
        .set({
          value,
          normalizedValue,
          provider: input.provider !== undefined ? input.provider : existing[0].provider,
          externalId: input.externalId !== undefined ? input.externalId : existing[0].externalId,
          linkedUserId:
            input.linkedUserId !== undefined ? input.linkedUserId : existing[0].linkedUserId,
          source: input.source ?? (input.actor.kind === 'agent' ? 'agent_approved' : 'manual'),
          metadata: mergedMetadata,
          updatedAt: new Date(),
        })
        .where(eq(objectIdentityFacets.id, existing[0].id));
      const summary = `Updated ${input.kind} identity for ${ent[0].canonicalName}: ${value}`;
      const rawEventId = randomUUID();
      const ev = await tx
        .insert(rawEvents)
        .values({
          id: rawEventId,
          teamId: scope.teamId,
          authorUserId: input.actor.userId ?? null,
          source: 'system',
          contentText: summary,
          occurredAt: new Date(),
          visibility: 'team',
          sourceMetadata: systemDirectWriteSourceMetadata({
            rawEventId,
            kind: 'identity_facet_update',
            metadata: {
              entity_id: input.entityId,
              identity_facet_id: existing[0].id,
              identity_facet_kind: input.kind,
            },
            snapshot: {
              entity_id: input.entityId,
              identity_facet_id: existing[0].id,
              identity_facet_kind: input.kind,
              value,
              normalized_value: normalizedValue,
              provider: input.provider !== undefined ? input.provider : existing[0].provider,
              external_id:
                input.externalId !== undefined ? input.externalId : existing[0].externalId,
              linked_user_id:
                input.linkedUserId !== undefined ? input.linkedUserId : existing[0].linkedUserId,
              previous: {
                value: existing[0].value,
                normalized_value: existing[0].normalizedValue,
                provider: existing[0].provider,
                external_id: existing[0].externalId,
                linked_user_id: existing[0].linkedUserId,
              },
              actor_kind: input.actor.kind,
              actor_user_id: input.actor.userId ?? null,
            },
          }),
        })
        .returning({ id: rawEvents.id });
      const sourceEventId = ev[0]?.id ?? null;
      await normalizeSystemRawEventEvidence({
        db: tx,
        teamId: scope.teamId,
        rawEventId: sourceEventId,
      });
      await reconcileObjectAuditLinks(tx, {
        teamId: scope.teamId,
        rawEventId: sourceEventId,
        text: summary,
      });
      await tx.insert(objectChanges).values({
        teamId: scope.teamId,
        entityId: input.entityId,
        actorUserId: input.actor.userId ?? null,
        actorKind: input.actor.kind,
        status: 'applied',
        field: '__identity_facet_update__',
        previousValue: { id: existing[0].id },
        newValue: {
          id: existing[0].id,
          kind: input.kind,
          value,
          normalizedValue,
          provider: input.provider !== undefined ? input.provider : existing[0].provider,
          externalId: input.externalId !== undefined ? input.externalId : existing[0].externalId,
          linkedUserId:
            input.linkedUserId !== undefined ? input.linkedUserId : existing[0].linkedUserId,
        },
        sourceEventId: null,
      });
      await emitIdentityFacetDirectWriteOutput({
        db: tx,
        teamId: scope.teamId,
        userId: scope.userId,
        entityId: input.entityId,
        identityFacetId: existing[0].id,
        identityFacetKind: input.kind,
        actor: input.actor,
        sourceEventId,
        operation: 'update',
        systemEventKind: 'identity_facet_update',
        value,
        normalizedValue,
        provider: input.provider !== undefined ? input.provider : existing[0].provider,
        externalId: input.externalId !== undefined ? input.externalId : existing[0].externalId,
        linkedUserId:
          input.linkedUserId !== undefined ? input.linkedUserId : existing[0].linkedUserId,
        previous: {
          value: existing[0].value,
          normalizedValue: existing[0].normalizedValue,
          provider: existing[0].provider,
          externalId: existing[0].externalId,
          linkedUserId: existing[0].linkedUserId,
        },
      });
      return { id: existing[0].id };
    }

    const inserted = await tx
      .insert(objectIdentityFacets)
      .values({
        teamId: scope.teamId,
        entityId: input.entityId,
        kind: input.kind,
        value,
        normalizedValue,
        provider: input.provider ?? null,
        externalId: input.externalId ?? null,
        linkedUserId: input.linkedUserId ?? null,
        source: input.source ?? (input.actor.kind === 'agent' ? 'agent_approved' : 'manual'),
        metadata: input.metadata ?? {},
        createdByUserId: input.actor.userId ?? null,
      })
      .returning({ id: objectIdentityFacets.id });
    const row = inserted[0];
    if (!row) throw new Error('Failed to create identity facet');

    const summary = `Added ${input.kind} identity for ${ent[0].canonicalName}: ${value}`;
    const rawEventId = randomUUID();
    const ev = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: input.actor.userId ?? null,
        source: 'system',
        contentText: summary,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'identity_facet_create',
          metadata: {
            entity_id: input.entityId,
            identity_facet_id: row.id,
            identity_facet_kind: input.kind,
          },
          snapshot: {
            entity_id: input.entityId,
            identity_facet_id: row.id,
            identity_facet_kind: input.kind,
            value,
            normalized_value: normalizedValue,
            provider: input.provider ?? null,
            external_id: input.externalId ?? null,
            linked_user_id: input.linkedUserId ?? null,
            actor_kind: input.actor.kind,
            actor_user_id: input.actor.userId ?? null,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = ev[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: summary,
    });

    await tx.insert(objectChanges).values({
      teamId: scope.teamId,
      entityId: input.entityId,
      actorUserId: input.actor.userId ?? null,
      actorKind: input.actor.kind,
      status: 'applied',
      field: '__identity_facet_create__',
      previousValue: null,
      newValue: {
        id: row.id,
        kind: input.kind,
        value,
        normalizedValue,
        provider: input.provider ?? null,
        externalId: input.externalId ?? null,
        linkedUserId: input.linkedUserId ?? null,
      },
      sourceEventId: null,
    });
    await emitIdentityFacetDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId: input.entityId,
      identityFacetId: row.id,
      identityFacetKind: input.kind,
      actor: input.actor,
      sourceEventId,
      operation: 'create',
      systemEventKind: 'identity_facet_create',
      value,
      normalizedValue,
      provider: input.provider ?? null,
      externalId: input.externalId ?? null,
      linkedUserId: input.linkedUserId ?? null,
    });

    return row;
  });

  runOrDeferPostCommit(scope, () => {
    const effectsDb = scope.postCommitDb ?? db;
    fireAndForgetEmbed(() => embedQueue.enqueueObjectEmbedJob(scope.teamId, input.entityId), {
      teamId: scope.teamId,
      entityId: input.entityId,
      op: 'createIdentityFacet',
    });
    void fireAndForgetObjectSummaryRefresh(effectsDb, scope, input.entityId, {
      teamId: scope.teamId,
      objectId: input.entityId,
      identityFacetId: result.id,
      op: 'createIdentityFacet',
    });
  });
  return result;
}

export async function archiveIdentityFacet(
  db: Db,
  scope: TeamScopeCore,
  facetId: string,
  actor: UpdateActor,
): Promise<boolean> {
  await scope.requireMembership();
  if (!UUID_RE.test(facetId)) return false;

  const archivedEntityId = await db.transaction(async (tx) => {
    const [facet] = await tx
      .select({
        id: objectIdentityFacets.id,
        entityId: objectIdentityFacets.entityId,
        kind: objectIdentityFacets.kind,
        value: objectIdentityFacets.value,
        normalizedValue: objectIdentityFacets.normalizedValue,
        provider: objectIdentityFacets.provider,
        externalId: objectIdentityFacets.externalId,
        linkedUserId: objectIdentityFacets.linkedUserId,
        status: objectIdentityFacets.status,
      })
      .from(objectIdentityFacets)
      .innerJoin(
        entities,
        and(
          eq(entities.teamId, objectIdentityFacets.teamId),
          eq(entities.id, objectIdentityFacets.entityId),
          isNull(entities.mergedIntoId),
        ),
      )
      .where(
        and(
          eq(objectIdentityFacets.teamId, scope.teamId),
          eq(objectIdentityFacets.id, facetId),
          eq(objectIdentityFacets.status, 'approved'),
          isNull(objectIdentityFacets.archivedAt),
        ),
      )
      .for('update')
      .limit(1);
    if (!facet) return null;

    const [person] = await tx
      .select({ canonicalName: entities.canonicalName })
      .from(entities)
      .where(and(eq(entities.teamId, scope.teamId), eq(entities.id, facet.entityId)))
      .limit(1);

    await tx
      .update(objectIdentityFacets)
      .set({
        status: 'archived',
        archivedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(objectIdentityFacets.id, facet.id));

    const summary = `Archived ${facet.kind} identity for ${person?.canonicalName ?? 'person'}: ${facet.value}`;
    const rawEventId = randomUUID();
    const [event] = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: actor.kind === 'user' ? actor.userId : null,
        source: 'system',
        contentText: summary,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'identity_facet_update',
          metadata: {
            entity_id: facet.entityId,
            identity_facet_id: facet.id,
            identity_facet_kind: facet.kind,
          },
          snapshot: {
            entity_id: facet.entityId,
            identity_facet_id: facet.id,
            identity_facet_kind: facet.kind,
            value: facet.value,
            normalized_value: facet.normalizedValue,
            archived: true,
            actor_kind: actor.kind,
            actor_user_id: actor.userId,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = event?.id ?? null;

    await tx.insert(objectChanges).values({
      teamId: scope.teamId,
      entityId: facet.entityId,
      actorUserId: actor.userId,
      actorKind: actor.kind,
      status: 'applied',
      field: '__identity_facet_update__',
      previousValue: {
        kind: facet.kind,
        value: facet.value,
        normalizedValue: facet.normalizedValue,
      },
      newValue: {
        kind: facet.kind,
        value: facet.value,
        normalizedValue: facet.normalizedValue,
        archived: true,
      },
      sourceEventId: null,
    });

    await emitIdentityFacetDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId: facet.entityId,
      identityFacetId: facet.id,
      identityFacetKind: facet.kind,
      actor,
      sourceEventId,
      operation: 'update',
      systemEventKind: 'identity_facet_update',
      value: facet.value,
      normalizedValue: facet.normalizedValue,
      provider: facet.provider,
      externalId: facet.externalId,
      linkedUserId: facet.linkedUserId,
      previous: {
        value: facet.value,
        normalizedValue: facet.normalizedValue,
        provider: facet.provider,
        externalId: facet.externalId,
        linkedUserId: facet.linkedUserId,
      },
    });

    return facet.entityId;
  });

  if (archivedEntityId) {
    runOrDeferPostCommit(scope, () => {
      const effectsDb = scope.postCommitDb ?? db;
      void fireAndForgetObjectSummaryRefresh(effectsDb, scope, archivedEntityId, {
        teamId: scope.teamId,
        identityFacetId: facetId,
        op: 'archiveIdentityFacet',
      });
    });
  }
  return archivedEntityId !== null;
}

export async function updateNote(
  db: Db,
  scope: TeamScopeCore,
  input: {
    expectedCurrent?: { entityId: string; body: string; updatedAt: string };
    noteId: string;
    body: string;
    actorUserId: string | null;
    actor?: { kind: ActorKind; userId?: string | null };
    metadata?: Record<string, unknown>;
  },
): Promise<boolean> {
  await scope.requireMembership();
  if (!UUID_RE.test(input.noteId)) return false;
  const body = input.body.trim();
  if (!body) throw new Error('Note body cannot be empty');
  const actor = input.actor ?? { kind: 'user' as const, userId: input.actorUserId };

  const updated = await db.transaction(async (tx) => {
    // Authors-only edit. The UI hides the Edit button when authorUserId
    // doesn't match the viewer, but the action is also reachable by direct
    // POST — without this guard, any team member could rewrite anyone
    // else's notes. Returning false (not throw) so a hostile actor can't
    // probe note-id existence by error class.
    const conditions = [
      eq(objectNotes.id, input.noteId),
      eq(objectNotes.teamId, scope.teamId),
      isNull(objectNotes.deletedAt),
    ];
    if (actor.kind === 'user' || input.expectedCurrent) {
      if (!input.actorUserId) return null;
      conditions.push(eq(objectNotes.authorUserId, input.actorUserId));
    }

    const existing = await tx
      .select()
      .from(objectNotes)
      .where(and(...conditions))
      .for('update')
      .limit(1);
    const note = existing[0];
    if (!note) return null;
    if (
      input.expectedCurrent &&
      (note.entityId !== input.expectedCurrent.entityId ||
        note.body !== input.expectedCurrent.body ||
        note.updatedAt.toISOString() !== input.expectedCurrent.updatedAt)
    )
      throw new StaleWorkspaceStateError();
    if (note.body === body) return { changed: false, entityId: note.entityId };

    await tx
      .update(objectNotes)
      .set({ body, updatedAt: new Date() })
      .where(eq(objectNotes.id, input.noteId));

    const rawEventId = randomUUID();
    const ev = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: input.actorUserId,
        source: 'system',
        contentText: `Note edited: ${body}`,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'object_note_update',
          metadata: {
            ...(input.metadata ?? {}),
            entity_id: note.entityId,
            note_id: note.id,
          },
          snapshot: {
            entity_id: note.entityId,
            note_id: note.id,
            body,
            previous_body: note.body,
            actor_kind: actor.kind,
            actor_user_id: actor.userId ?? null,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = ev[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: `Note edited: ${body}`,
    });
    await tx.insert(objectChanges).values({
      teamId: scope.teamId,
      entityId: note.entityId,
      actorUserId: actor.userId ?? null,
      actorKind: actor.kind,
      status: 'applied',
      field: '__note_update__',
      previousValue: { note_id: note.id, body: note.body },
      newValue: { note_id: note.id, body },
      sourceEventId: null,
    });
    await emitNoteDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId: note.entityId,
      noteId: note.id,
      actor,
      sourceEventId,
      operation: 'update',
      systemEventKind: 'object_note_update',
      body,
      previousBody: note.body,
    });
    const previousMentionRows = await tx
      .select({ mentionedUserId: objectNoteMentions.mentionedUserId })
      .from(objectNoteMentions)
      .where(
        and(
          eq(objectNoteMentions.teamId, scope.teamId),
          eq(objectNoteMentions.noteId, note.id),
          eq(objectNoteMentions.kind, 'user'),
        ),
      );
    const objectRows = await tx
      .select({ canonicalName: entities.canonicalName, type: entities.type })
      .from(entities)
      .where(and(eq(entities.id, note.entityId), eq(entities.teamId, scope.teamId)))
      .limit(1);
    const mentionResult = await persistObjectNoteMentions(tx, {
      teamId: scope.teamId,
      noteId: note.id,
      entityId: note.entityId,
      objectName: objectRows[0]?.canonicalName ?? 'object',
      body,
      authorUserId: actor.userId ?? input.actorUserId,
      actorKind: actor.kind,
      previousMentionedUserIds: previousMentionRows.flatMap((row) =>
        row.mentionedUserId ? [row.mentionedUserId] : [],
      ),
    });
    return {
      changed: true,
      entityId: note.entityId,
      pingAgent: mentionResult.pingAgent,
      actorName: mentionResult.actorName,
      objectName: objectRows[0]?.canonicalName ?? 'object',
      objectType: objectRows[0]?.type ?? 'other',
    };
  });

  if (updated?.changed) {
    runOrDeferPostCommit(scope, () => {
      const effectsDb = scope.postCommitDb ?? db;
      fireAndForgetEmbed(() => embedQueue.enqueueObjectNoteEmbedJob(scope.teamId, input.noteId), {
        teamId: scope.teamId,
        noteId: input.noteId,
        op: 'updateNote',
      });
      void fireAndForgetObjectSummaryRefresh(effectsDb, scope, updated.entityId, {
        teamId: scope.teamId,
        objectId: updated.entityId,
        noteId: input.noteId,
        op: 'updateNote',
      });
      if (updated.pingAgent && (actor.userId ?? input.actorUserId)) {
        const userId = actor.userId ?? input.actorUserId;
        if (userId) {
          void pingObjectDiscussionAgent({
            db: effectsDb,
            teamId: scope.teamId,
            userId,
            userName: updated.actorName,
            entityId: updated.entityId,
            objectName: updated.objectName,
            objectType: updated.objectType,
            noteId: input.noteId,
            body,
          }).catch((err: unknown) => {
            embedLog.error(
              { err, teamId: scope.teamId, noteId: input.noteId, op: 'pingObjectDiscussionAgent' },
              'failed to ping object discussion agent',
            );
          });
        }
      }
    });
  }
  return Boolean(updated);
}

export async function deleteNote(
  db: Db,
  scope: TeamScopeCore,
  input: {
    noteId: string;
    actorUserId: string;
    actor?: UpdateActor;
    expectedCurrent?: { entityId: string; body: string; updatedAt: string };
  },
): Promise<boolean> {
  await scope.requireMembership();
  if (!UUID_RE.test(input.noteId)) return false;

  const result = await db.transaction(async (tx) => {
    // Authors-only delete. Same threat model as updateNote — UI hides the
    // button for non-authors, but the action is reachable by direct POST.
    const existing = await tx
      .select()
      .from(objectNotes)
      .where(
        and(
          eq(objectNotes.id, input.noteId),
          eq(objectNotes.teamId, scope.teamId),
          eq(objectNotes.authorUserId, input.actorUserId),
          isNull(objectNotes.deletedAt),
        ),
      )
      .for('update')
      .limit(1);
    const note = existing[0];
    if (!note) return null;
    if (
      input.expectedCurrent &&
      (note.entityId !== input.expectedCurrent.entityId ||
        note.body !== input.expectedCurrent.body ||
        note.updatedAt.toISOString() !== input.expectedCurrent.updatedAt)
    )
      throw new StaleWorkspaceStateError();

    await tx
      .update(objectNotes)
      .set({ deletedAt: new Date() })
      .where(eq(objectNotes.id, input.noteId));

    const rawEventId = randomUUID();
    const ev = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: input.actorUserId,
        source: 'system',
        contentText: `Note deleted`,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'object_note_delete',
          metadata: {
            entity_id: note.entityId,
            note_id: note.id,
          },
          snapshot: {
            entity_id: note.entityId,
            note_id: note.id,
            previous_body: note.body,
            actor_kind: input.actor?.kind ?? 'user',
            actor_user_id: input.actorUserId,
          },
        }),
      })
      .returning({ id: rawEvents.id });
    const sourceEventId = ev[0]?.id ?? null;
    await normalizeSystemRawEventEvidence({
      db: tx,
      teamId: scope.teamId,
      rawEventId: sourceEventId,
    });
    await reconcileObjectAuditLinks(tx, {
      teamId: scope.teamId,
      rawEventId: sourceEventId,
      text: 'Note deleted',
    });
    await tx.insert(objectChanges).values({
      teamId: scope.teamId,
      entityId: note.entityId,
      actorUserId: input.actorUserId,
      actorKind: input.actor?.kind ?? 'user',
      status: 'applied',
      field: '__note_delete__',
      previousValue: { note_id: note.id, body: note.body },
      newValue: null,
      sourceEventId: null,
    });
    await emitNoteDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId: note.entityId,
      noteId: note.id,
      actor: input.actor ?? { kind: 'user', userId: input.actorUserId },
      sourceEventId,
      operation: 'archive_or_cancel',
      systemEventKind: 'object_note_delete',
      previousBody: note.body,
    });
    return { entityId: note.entityId };
  });
  if (!result) return false;
  void fireAndForgetObjectSummaryRefresh(db, scope, result.entityId, {
    teamId: scope.teamId,
    objectId: result.entityId,
    noteId: input.noteId,
    op: 'deleteNote',
  });
  return true;
}

export async function markVisited(db: Db, scope: TeamScopeCore, entityId: string): Promise<void> {
  await scope.requireMembership();
  if (!UUID_RE.test(entityId)) return;
  await db
    .insert(objectViews)
    .values({
      teamId: scope.teamId,
      userId: scope.userId,
      entityId,
      lastVisitedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [objectViews.teamId, objectViews.userId, objectViews.entityId],
      set: { lastVisitedAt: new Date() },
    });
}

// ---------- Notifications ----------

// ---------- Chat sessions ----------

// ---------- Object changes (queries + agent suggestions + review) ----------

export interface ObjectChangeRow {
  id: string;
  entityId: string;
  entityName: string;
  entityType: ObjectType;
  field: string;
  actorKind: ActorKind;
  actorUserId: string | null;
  previousValue: unknown;
  newValue: unknown;
  status: 'applied' | 'suggested' | 'rejected';
  note: string | null;
  changedAt: Date;
}

export async function listObjectChanges(
  db: Db,
  scope: TeamScopeCore,
  filter: {
    entityId?: string;
    status?: 'applied' | 'suggested' | 'rejected';
    since?: Date;
    limit?: number;
  } = {},
): Promise<ObjectChangeRow[]> {
  await scope.requireMembership();
  const conds = [eq(objectChanges.teamId, scope.teamId)];
  if (filter.entityId && UUID_RE.test(filter.entityId)) {
    conds.push(eq(objectChanges.entityId, filter.entityId));
  }
  if (filter.status) conds.push(eq(objectChanges.status, filter.status));
  if (filter.since) conds.push(gte(objectChanges.changedAt, filter.since));
  const rows = await db
    .select({
      id: objectChanges.id,
      entityId: objectChanges.entityId,
      entityName: entities.canonicalName,
      entityType: entities.type,
      field: objectChanges.field,
      actorKind: objectChanges.actorKind,
      actorUserId: objectChanges.actorUserId,
      previousValue: objectChanges.previousValue,
      newValue: objectChanges.newValue,
      status: objectChanges.status,
      note: objectChanges.note,
      changedAt: objectChanges.changedAt,
    })
    .from(objectChanges)
    .innerJoin(entities, eq(objectChanges.entityId, entities.id))
    .where(and(...conds))
    .orderBy(desc(objectChanges.changedAt))
    .limit(Math.min(Math.max(filter.limit ?? 50, 1), 200));
  return rows;
}

export interface ProposeObjectChangeInput {
  entityId: string;
  field: 'status' | 'stage' | 'priority' | 'ownerUserId' | 'assigneeUserId' | 'dueAt';
  newValue: unknown;
  note?: string | null;
  actorUserId?: string | null;
}

/**
 * Validate (field, value) against the same shape `updateObject` enforces
 * when the suggestion is later accepted. Without this check, an LLM
 * could call `propose_object_change({field:'priority', newValue:'banana'})`
 * and the row sits in `object_changes` until a human clicks Accept —
 * at which point `acceptObjectChange` would try `new Date('banana')`
 * (Invalid Date) or write a string into a smallint column (22P02),
 * surfacing as a generic 500 from the accept button with no hint that
 * the suggestion was malformed. Reject at propose time so the agent
 * gets immediate feedback and the inbox never shows un-acceptable rows.
 *
 * Returns the normalized value so the stored jsonb matches what
 * `updateObject` will eventually write (e.g., null instead of empty
 * string for nullable fields, ISO datetime instead of Date object).
 */
export function normalizeObjectPatchValue(
  field: ProposeObjectChangeInput['field'],
  newValue: unknown,
): unknown {
  switch (field) {
    case 'status': {
      if (typeof newValue !== 'string') throw new Error('status must be a string');
      const trimmed = newValue.trim();
      if (!trimmed || trimmed.length > 40) throw new Error('status: 1-40 chars');
      return trimmed;
    }
    case 'stage': {
      if (newValue === null) return null;
      if (typeof newValue !== 'string') throw new Error('stage must be a string or null');
      const trimmed = newValue.trim();
      if (trimmed.length > 40) throw new Error('stage: max 40 chars');
      return trimmed === '' ? null : trimmed;
    }
    case 'priority': {
      if (newValue === null) return null;
      if (typeof newValue !== 'number' || !Number.isInteger(newValue)) {
        throw new Error('priority must be an integer 1-4 or null');
      }
      if (newValue < 1 || newValue > 4) throw new Error('priority: 1-4');
      return newValue;
    }
    case 'ownerUserId':
    case 'assigneeUserId': {
      if (newValue === null) return null;
      if (typeof newValue !== 'string' || !UUID_RE.test(newValue)) {
        throw new Error(`${field} must be a UUID or null`);
      }
      return newValue;
    }
    case 'dueAt': {
      if (newValue === null) return null;
      if (typeof newValue !== 'string') throw new Error('dueAt must be ISO datetime or null');
      const d = new Date(newValue);
      if (Number.isNaN(d.getTime())) throw new Error('dueAt: invalid date');
      return d.toISOString();
    }
  }
}

/**
 * Write a `suggested` row to object_changes without mutating the entity.
 * Used by the agent's `propose_object_change` tool. A human reviews via the
 * suggestion UI on the object page; `acceptObjectChange` applies it.
 */
export async function proposeObjectChange(
  db: Db,
  scope: TeamScopeCore,
  input: ProposeObjectChangeInput,
): Promise<{ id: string }> {
  await scope.requireMembership();
  if (!UUID_RE.test(input.entityId)) throw new Error('Invalid entity id');

  // Validate value shape against the target field BEFORE writing. See
  // `normalizeProposedValue` doc for why this matters — without it, the
  // failure surfaces at human-accept time as a confusing 500.
  const normalized = normalizeObjectPatchValue(input.field, input.newValue);

  // If the proposed value is a user reference, verify team membership so
  // the agent can't seed a foreign user that later gets pushed through
  // updateObject and leaks via notification fan-out.
  if (
    (input.field === 'ownerUserId' || input.field === 'assigneeUserId') &&
    typeof normalized === 'string'
  ) {
    await scope.requireTeamMember(normalized);
  }

  const result = await db.transaction(async (tx) => {
    const entRows = await tx
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.id, input.entityId),
          eq(entities.teamId, scope.teamId),
          isNull(entities.mergedIntoId),
        ),
      )
      .limit(1);
    const ent = entRows[0];
    if (!ent) throw new ObjectNotFoundError();

    const previousValue = (ent as Record<string, unknown>)[input.field] ?? null;

    const inserted = await tx
      .insert(objectChanges)
      .values({
        teamId: scope.teamId,
        entityId: input.entityId,
        actorUserId: input.actorUserId ?? null,
        actorKind: 'agent',
        status: 'suggested',
        field: input.field,
        previousValue,
        newValue: normalized,
        note: input.note ?? null,
      })
      .returning({ id: objectChanges.id });
    const changeId = inserted[0]?.id;
    if (!changeId) throw new Error('Failed to record suggestion');

    // Fan out to owner + assignee. Mirrors the recipient set in
    // updateObject so assignees don't silently miss agent suggestions on
    // objects they don't own. Dedup via Set: when owner == assignee they
    // get one row, not two.
    const recipients = new Set<string>();
    if (ent.ownerUserId) recipients.add(ent.ownerUserId);
    if (ent.assigneeUserId) recipients.add(ent.assigneeUserId);
    if (recipients.size > 0) {
      const summary = `Agent suggests ${input.field} → ${JSON.stringify(input.newValue)} on ${ent.canonicalName}`;
      await tx.insert(notifications).values(
        Array.from(recipients).map((uid) => ({
          teamId: scope.teamId,
          userId: uid,
          kind: 'agent_suggestion' as const,
          entityId: input.entityId,
          objectChangeId: changeId,
          summary,
          payload: {
            entity_id: input.entityId,
            field: input.field,
            new_value: input.newValue,
          },
        })),
      );
    }

    return { id: changeId };
  });

  fireAndForgetEmbed(() => embedQueue.enqueueObjectChangeEmbedJob(scope.teamId, result.id), {
    teamId: scope.teamId,
    changeId: result.id,
    op: 'proposeObjectChange',
  });
  return result;
}

/**
 * Accept a suggested change: apply it to the entity via `updateObject` so the
 * full audit/notification path runs, then flip the suggestion row's status to
 * `applied`. Returns false if the suggestion isn't in `suggested` state.
 */
export async function acceptObjectChange(
  db: Db,
  scope: TeamScopeCore,
  changeId: string,
  actor: UpdateActor,
): Promise<boolean> {
  await scope.requireMembership();
  if (!UUID_RE.test(changeId)) return false;

  const rows = await db
    .select()
    .from(objectChanges)
    .where(
      and(
        eq(objectChanges.id, changeId),
        eq(objectChanges.teamId, scope.teamId),
        eq(objectChanges.status, 'suggested'),
      ),
    )
    .limit(1);
  const change = rows[0];
  if (!change) return false;

  // Build a patch object keyed by the suggestion's field. Two cases:
  //
  // 1. Legacy `__create__` suggestions. New object creation approvals are
  //    represented by reconciliation outputs and suggestion projection rows,
  //    but older rows may still point at an entity with `status='suggested'`.
  //    Accepting flips it to a working status so the object leaves the
  //    "needs review" state. We pick the default by type so a suggested task
  //    lands in 'todo' and other types land in 'open'.
  //
  // 2. A field-scoped suggestion (`status`/`stage`/...) from
  //    `proposeObjectChange`. Restrict to the exact set the proposer
  //    accepts so the agent can't sneak a canonicalName/aliases/metadata
  //    rewrite through a hand-crafted row, and other structural markers
  //    (`__relationship_create__`, `__note_update__`, ...) can never be
  //    auto-applied.
  const proposable: readonly (keyof ObjectPatch)[] = [
    'status',
    'stage',
    'priority',
    'ownerUserId',
    'assigneeUserId',
    'dueAt',
  ];
  const isCreate = change.field === '__create__';
  if (!isCreate && !(proposable as readonly string[]).includes(change.field)) return false;

  const patch: ObjectPatch = {};
  if (isCreate) {
    // Read the entity's current type so we pick the right default
    // working status. Cheap one-row lookup keyed by id+team — the
    // updateObject call below will re-fetch with FOR UPDATE.
    const entRows = await db
      .select({ type: entities.type })
      .from(entities)
      .where(and(eq(entities.id, change.entityId), eq(entities.teamId, scope.teamId)))
      .limit(1);
    const entType = entRows[0]?.type;
    if (!entType) return false;
    patch.status = entType === 'task' || entType === 'follow_up' ? 'todo' : 'open';
  } else {
    const value = change.newValue;
    // `dueAt` round-trips through JSON as a string — rehydrate so the
    // diff in updateObject doesn't compare Date to string and write a
    // phantom change.
    if (change.field === 'dueAt') {
      patch.dueAt = value === null ? null : new Date(value as string);
    } else {
      (patch as Record<string, unknown>)[change.field] = value;
    }
  }

  // Claim the suggestion FIRST with an atomic CAS on status='suggested',
  // before mutating the entity. This is the only synchronization point
  // between accept and reject — `Db` doesn't expose `PgTransaction` so we
  // can't wrap updateObject in an outer transaction, and a post-mutation
  // flip would race with a concurrent reject (the user wanted to reject,
  // but the entity already got the suggested value applied — irreversible).
  // Claim-then-apply means a concurrent reject loses cleanly (0 rows), and
  // a failed updateObject can revert the claim so the user can retry.
  const claimed = await db
    .update(objectChanges)
    .set({ status: 'applied' })
    .where(and(eq(objectChanges.id, changeId), eq(objectChanges.status, 'suggested')))
    .returning({ id: objectChanges.id });
  if (claimed.length === 0) return false;

  try {
    await updateObject(db, scope, change.entityId, patch, actor);
  } catch (err) {
    // Restore the suggestion to `suggested` so the user can retry or
    // reject. Only restore if it's still our `applied` claim — a manual
    // status change in the meantime should win.
    await db
      .update(objectChanges)
      .set({ status: 'suggested' })
      .where(and(eq(objectChanges.id, changeId), eq(objectChanges.status, 'applied')));
    throw err;
  }
  return true;
}

export async function rejectObjectChange(
  db: Db,
  scope: TeamScopeCore,
  changeId: string,
): Promise<boolean> {
  await scope.requireMembership();
  if (!UUID_RE.test(changeId)) return false;
  const result = await db
    .update(objectChanges)
    .set({ status: 'rejected' })
    .where(
      and(
        eq(objectChanges.id, changeId),
        eq(objectChanges.teamId, scope.teamId),
        eq(objectChanges.status, 'suggested'),
      ),
    )
    .returning({ id: objectChanges.id });
  return result.length > 0;
}

export function createObjectScope(db: Db, scope: TeamScopeCore) {
  return {
    ...createChatTurnScope(db, scope),
    listObjects: (filter?: ObjectListFilter) => listObjects(db, scope, filter),
    listObjectsLinkedToIntegration: (input: { provider: string; ids: string[] }) =>
      listObjectsLinkedToIntegration(db, scope, input),
    countObjects: (filter?: ObjectCountFilter) => countObjects(db, scope, filter),
    getTaskCategoryFilterRefreshState: (
      filter: ObjectCountFilter,
      categoryKeys: readonly TaskCategoryFilterKey[],
      baselineToken?: string,
    ) => getTaskCategoryFilterRefreshState(db, scope, filter, categoryKeys, baselineToken),
    searchObjects: (filter: ObjectSearchFilter) => searchObjects(db, scope, filter),
    searchObjectsBySummary: (
      input: Pick<
        ObjectSearchFilter,
        'query' | 'archived' | 'limit' | 'updatedAfter' | 'updatedBefore'
      >,
    ) => searchObjectsBySummary(db, scope, input),
    getObject: (idOrName: string) => getObject(db, scope, idOrName),
    getObjectRecord: (idOrName: string) => getObjectRecord(db, scope, idOrName),
    getObjectWithProposals: (id: string) => getObjectWithProposals(db, scope, id),
    findActiveObjectsByNameOrAlias: (type: 'person' | 'project', name: string) =>
      findActiveObjectsByNameOrAlias(db, scope, type, name, true),
    findActiveProjectsByNameOrAlias: (name: string) =>
      findActiveProjectsByNameOrAlias(db, scope, name),
    getObjectSummary: (entityId: string) => getObjectSummary(db, scope, entityId),
    listReadyObjectSummaries: (entityIds: string[]) =>
      listReadyObjectSummaries(db, scope, entityIds),
    enqueueObjectSummaryRefresh: (
      entityId: string,
      opts?: Parameters<typeof enqueueObjectSummaryRefresh>[3],
    ) => enqueueObjectSummaryRefresh(db, scope, entityId, opts),
    getObjectNotePreview: (noteId: string) => getObjectNotePreview(db, scope, noteId),
    getMergedObjectTarget: (entityId: string) => getMergedObjectTarget(db, scope, entityId),
    getObjectMergePreview: (entityIds: string[], survivorId?: string) =>
      getObjectMergePreview(db, scope, entityIds, survivorId),
    getObjectSectionPage: (
      entityId: string,
      section: ObjectSection,
      args?: { limit?: number; cursor?: string | null },
    ) => getObjectSectionPage(db, scope, entityId, section, args),
    createObject: (input: CreateObjectInput) => createObject(db, scope, input),
    updateObject: (
      entityId: string,
      patch: ObjectPatch,
      actor: UpdateActor,
      options?: Parameters<typeof updateObject>[5],
    ) => updateObject(db, scope, entityId, patch, actor, options),
    archiveObject: (entityId: string, actor: UpdateActor) =>
      archiveObject(db, scope, entityId, actor),
    archiveSuggestedProjectIfUnused: (
      entityId: string,
      suggestionItemId: string,
      actor: UpdateActor,
      options?: Parameters<typeof archiveSuggestedProjectIfUnused>[5],
    ) => archiveSuggestedProjectIfUnused(db, scope, entityId, suggestionItemId, actor, options),
    archiveSuggestionCreatedObjectIfUnadopted: (
      suggestionItemId: string,
      actor: UpdateActor,
      options?: Parameters<typeof archiveSuggestionCreatedObjectIfUnadopted>[4],
    ) => archiveSuggestionCreatedObjectIfUnadopted(db, scope, suggestionItemId, actor, options),
    unarchiveObject: (entityId: string, actor: UpdateActor, expectedUpdatedAt?: string) =>
      unarchiveObject(db, scope, entityId, actor, expectedUpdatedAt),
    mergeObjects: (input: Parameters<typeof mergeObjects>[2]) => mergeObjects(db, scope, input),
    listPrimaryProjectsForTasks: (taskIds: string[]) =>
      listPrimaryProjectsForTasks(db, scope, taskIds),
    withCompletionTimes: (rows: ObjectRow[]) => withCompletionTimes(db, scope, rows),
    auditTaskPrimaryProjectEdges: () => auditTaskPrimaryProjectEdges(db, scope),
    setTaskProject: (
      taskId: string,
      projectId: string | null,
      actor: UpdateActor,
      options?: Parameters<typeof setTaskProject>[5],
    ) => setTaskProject(db, scope, taskId, projectId, actor, options),
    listPrimaryCompaniesForPeople: (personIds: string[]) =>
      listPrimaryCompaniesForPeople(db, scope, personIds),
    setPersonCompany: (
      personId: string,
      companyId: string | null,
      actor: UpdateActor,
      options?: Parameters<typeof setPersonCompany>[5],
    ) => setPersonCompany(db, scope, personId, companyId, actor, options),
    getTaskCategoryClassificationInput: (taskId: string) =>
      getTaskCategoryClassificationInput(db, scope, taskId),
    refreshTaskCategoryClassificationRequest: (taskId: string, expectedInputHash: string) =>
      refreshTaskCategoryClassificationRequest(db, scope, taskId, expectedInputHash),
    setTaskCategory: (taskId: string, category: TaskCategory, actor: UpdateActor) =>
      setTaskCategory(db, scope, taskId, category, actor),
    undoTaskCategoryChange: (taskId: string, changeId: string, actor: UpdateActor) =>
      undoTaskCategoryChange(db, scope, taskId, changeId, actor),
    resetTaskCategoryToAutomatic: (taskId: string, actor: UpdateActor) =>
      resetTaskCategoryToAutomatic(db, scope, taskId, actor),
    retryTaskCategory: (taskId: string, actor: UpdateActor) =>
      retryTaskCategory(db, scope, taskId, actor),
    enqueueTaskCategoryBackfill: (taskId: string) => enqueueTaskCategoryBackfill(db, scope, taskId),
    applyTaskCategoryClassification: (
      input: Parameters<typeof applyTaskCategoryClassification>[2],
    ) => applyTaskCategoryClassification(db, scope, input),
    invalidateTaskCategoriesForProject: (
      input: Parameters<typeof invalidateTaskCategoriesForProject>[2],
    ) => invalidateTaskCategoriesForProject(db, scope, input),
    failTaskCategoryClassification: (input: Parameters<typeof failTaskCategoryClassification>[2]) =>
      failTaskCategoryClassification(db, scope, input),
    addRelationship: (input: Parameters<typeof addRelationship>[2]) =>
      addRelationship(db, scope, input),
    createIdentityFacet: (input: IdentityFacetInput) => createIdentityFacet(db, scope, input),
    archiveIdentityFacet: (facetId: string, actor: UpdateActor) =>
      archiveIdentityFacet(db, scope, facetId, actor),
    listIdentityFacets: (entityId: string) => listIdentityFacets(db, scope, entityId),
    listIdentityFacetsForUser: (linkedUserId: string) =>
      listIdentityFacetsForUser(db, scope, linkedUserId),
    removeRelationship: (
      id: string,
      actor: UpdateActor,
      expectedCurrent?: Parameters<typeof removeRelationship>[4],
    ) => removeRelationship(db, scope, id, actor, expectedCurrent),
    createNote: (input: Parameters<typeof createNote>[2]) => createNote(db, scope, input),
    updateNote: (input: Parameters<typeof updateNote>[2]) => updateNote(db, scope, input),
    deleteNote: (input: Parameters<typeof deleteNote>[2]) => deleteNote(db, scope, input),
    markVisited: (entityId: string) => markVisited(db, scope, entityId),
    listNotifications: (filter?: Parameters<typeof listNotifications>[2]) =>
      listNotifications(db, scope, filter),
    notificationCount: (filter?: Parameters<typeof notificationCount>[2]) =>
      notificationCount(db, scope, filter),
    unreadNotificationCount: () => unreadNotificationCount(db, scope),
    markNotificationRead: (id: string) => markNotificationRead(db, scope, id),
    markAllNotificationsRead: () => markAllNotificationsRead(db, scope),
    hasCompletedChatAnswer: () => hasCompletedChatAnswer(db, scope),
    listChatSessions: (filter?: Parameters<typeof listChatSessions>[2]) =>
      listChatSessions(db, scope, filter),
    createChatSession: (input?: Parameters<typeof createChatSession>[2]) =>
      createChatSession(db, scope, input),
    chatSessionExists: (sessionId: string) => chatSessionExists(db, scope, sessionId),
    chatSessionTitleStatus: (sessionId: string) => chatSessionTitleStatus(db, scope, sessionId),
    getChatSession: (sessionId: string) => getChatSession(db, scope, sessionId),
    appendChatMessages: (sessionId: string, messages: AppendChatMessageInput[]) =>
      appendChatMessages(db, scope, sessionId, messages),
    setChatSessionTitle: (
      sessionId: string,
      title: string,
      options?: Parameters<typeof setChatSessionTitle>[4],
    ) => setChatSessionTitle(db, scope, sessionId, title, options),
    setUniqueChatSessionTitle: (
      sessionId: string,
      title: string,
      options?: Parameters<typeof setUniqueChatSessionTitle>[4],
    ) => setUniqueChatSessionTitle(db, scope, sessionId, title, options),
    linkChatSessionToObject: (sessionId: string, entityId: string | null) =>
      linkChatSessionToObject(db, scope, sessionId, entityId),
    mergeChatSessionContextTrail: (sessionId: string, incoming: ChatContextRef[]) =>
      mergeChatSessionContextTrail(db, scope, sessionId, incoming),
    archiveChatSession: (sessionId: string) => archiveChatSession(db, scope, sessionId),
    listObjectChanges: (filter?: Parameters<typeof listObjectChanges>[2]) =>
      listObjectChanges(db, scope, filter),
    proposeObjectChange: (input: ProposeObjectChangeInput) => proposeObjectChange(db, scope, input),
    acceptObjectChange: (changeId: string, actor: UpdateActor) =>
      acceptObjectChange(db, scope, changeId, actor),
    rejectObjectChange: (changeId: string) => rejectObjectChange(db, scope, changeId),
  };
}

export type ObjectScope = ReturnType<typeof createObjectScope>;
