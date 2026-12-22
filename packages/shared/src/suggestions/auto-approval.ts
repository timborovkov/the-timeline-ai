import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  type agentSuggestions,
  entities,
  entityRelationships,
  objectChanges,
  rawEvents,
  teamMembers,
  teams,
  users,
} from '@timeline/db';
import { and, asc, eq, gt, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import {
  verifyCompletedGithubTaskCreate,
  verifyNativeTrackerCompletion,
} from '#src/integrations/github-task-proposals.js';
import { readRecordFieldProvenance } from '#src/objects/index.js';
import { recordFromUnknown } from '#src/objects/row.js';
import { MAINTAINED_RECORD_FIELDS, maintainedRecordFields } from '#src/objects/types.js';
import { acceptedLocalRefSibling, acceptedProjectSibling } from '#src/suggestions/apply/results.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { stableStringify, suggestionDedupeKey } from '#src/suggestions/dedupe-key.js';
import { itemEvidenceRawEventIds } from '#src/suggestions/evidence.js';
import {
  explicitArchiveInstruction,
  explicitArchiveRetraction,
} from '#src/suggestions/hub-context.js';
import { identitiesConflict, identityMatchReason } from '#src/suggestions/identity-resolution.js';
import { objectRelationshipPayload } from '#src/suggestions/kinds/memory.js';
import {
  objectCreatePayload,
  objectMergePayload,
  objectUpdatePayload,
} from '#src/suggestions/kinds/object.js';
import { lockAcceptanceMutationTarget, lockRelationshipEntities } from '#src/suggestions/locks.js';
import { objectTypeForTarget } from '#src/suggestions/payload-refs.js';
import {
  acceptedRelationshipEndpoint,
  uniqueActiveObjectByName,
} from '#src/suggestions/relationship-endpoints.js';
import { getPlannedDateEvidence, getTaskFieldEvidence } from '#src/suggestions/task-evidence.js';
import { type AutomaticApproval, groundedRelationshipSchema } from '#src/suggestions/types.js';
import { rawEventIsActive } from '#src/visibility.js';

function exactMergeTrackerKey(row: typeof entities.$inferSelect) {
  const metadata = recordFromUnknown(row.metadata);
  const candidate = metadata.url ?? metadata.external_url;
  if (typeof candidate !== 'string') return null;
  try {
    const url = new URL(candidate);
    if (url.protocol !== 'https:' || url.port || url.username || url.password) return null;
    if (
      url.hostname === 'github.com' &&
      (!metadata.integration_provider || metadata.integration_provider === 'github')
    ) {
      const item = /^\/([\w.-]+)\/([\w.-]+)\/(issues|pull)\/([1-9]\d*)\/?$/i.exec(url.pathname);
      return item ? `github:${item.slice(1).join('/').toLowerCase()}` : null;
    }
    if (
      url.hostname === 'linear.app' &&
      (!metadata.integration_provider || metadata.integration_provider === 'linear')
    ) {
      const item = /^\/([\w-]+)\/issue\/([a-z][a-z\d]+-[1-9]\d*)(?:\/[\w-]+)?\/?$/i.exec(
        url.pathname,
      );
      return item ? `linear:${item.slice(1).join('/').toLowerCase()}` : null;
    }
  } catch {
    return null;
  }
  return null;
}

async function approvedRelationship(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
): Promise<AutomaticApproval['relationship']> {
  const proof = groundedRelationshipSchema.safeParse(
    recordFromUnknown(item.metadata).relationship_evidence,
  );
  const parsed = objectRelationshipPayload.safeParse(payload);
  if (
    !proof.success ||
    !parsed.success ||
    stableStringify(proof.data.payload) !== stableStringify(payload) ||
    (parsed.data.kind !== 'related' && parsed.data.kind !== 'child')
  )
    return undefined;

  const fromEntityId = await acceptedRelationshipEndpoint(
    ctx,
    item.suggestionId,
    parsed.data.fromEntityId,
    parsed.data.fromRef,
  );
  const toEntityId = await acceptedRelationshipEndpoint(
    ctx,
    item.suggestionId,
    parsed.data.toEntityId,
    parsed.data.toRef,
  );
  if (!fromEntityId || !toEntityId || fromEntityId === toEntityId) return undefined;
  const endpoints = await lockRelationshipEntities(ctx, [fromEntityId, toEntityId]);
  const from = endpoints.find(({ id }) => id === fromEntityId);
  const to = endpoints.find(({ id }) => id === toEntityId);
  if (
    !from ||
    !to ||
    from.name.toLowerCase() !== proof.data.fromName.toLowerCase() ||
    to.name.toLowerCase() !== proof.data.toName.toLowerCase() ||
    (await uniqueActiveObjectByName(ctx, from.name))?.id !== from.id ||
    (await uniqueActiveObjectByName(ctx, to.name))?.id !== to.id
  )
    return undefined;

  const replacesMembership =
    (from.type === 'person' && to.type === 'company') ||
    (from.type === 'company' && to.type === 'person') ||
    (parsed.data.kind === 'child' && from.type === 'task' && to.type === 'project');
  if (replacesMembership) {
    // These setters replace an existing exclusive relationship. Leave replacements for review.
    const member = from.type === 'company' ? to : from;
    const destination = member === from ? to : from;
    const prior = await ctx.db
      .select({ id: entityRelationships.id })
      .from(entityRelationships)
      .innerJoin(
        entities,
        and(
          eq(entities.teamId, ctx.teamId),
          eq(entities.type, destination.type),
          isNull(entities.mergedIntoId),
          sql`${entities.id} = CASE WHEN ${entityRelationships.fromEntityId} = ${member.id}::uuid
            THEN ${entityRelationships.toEntityId} ELSE ${entityRelationships.fromEntityId} END`,
        ),
      )
      .where(
        and(
          eq(entityRelationships.teamId, ctx.teamId),
          eq(entityRelationships.kind, parsed.data.kind),
          or(
            eq(entityRelationships.fromEntityId, member.id),
            eq(entityRelationships.toEntityId, member.id),
          ),
          ne(entities.id, destination.id),
        ),
      )
      .limit(1);
    if (prior.length) return undefined;
  }
  return { fromEntityId, toEntityId, kind: parsed.data.kind };
}

export async function automaticApprovalRevision(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  suggestion: typeof agentSuggestions.$inferSelect,
): Promise<AutomaticApproval | null> {
  const metadata = recordFromUnknown(suggestion.metadata);
  const native =
    metadata.kind === 'github_task_proposal' &&
    item.targetKind === 'task' &&
    item.operation === 'update' &&
    item.targetId !== null;
  const nativeCreate =
    metadata.kind === 'github_completed_task' &&
    suggestion.dedupeKey ===
      suggestionDedupeKey({
        kind: 'github_completed_task',
        externalId: metadata.github_external_id,
      }) &&
    suggestion.confidence === 'high' &&
    item.targetKind === 'task' &&
    item.operation === 'create' &&
    item.targetId === null;
  const relationship = item.targetKind === 'object_relationship' && item.operation === 'create';
  const merge = item.targetKind === 'object_merge' && item.operation === 'merge';
  const auditedConversation = String(metadata.suggestion_model_version).includes(
    '-communication-completeness-v',
  );
  if (
    suggestion.source !== 'background' ||
    suggestion.visibility !== 'team' ||
    suggestion.confidence === 'low' ||
    Object.hasOwn(metadata, 'unverified_grounding') ||
    Object.hasOwn(recordFromUnknown(item.metadata), 'proposal_edited_by_user_id') ||
    (merge
      ? metadata.cleanup_kind !== 'merge' && !auditedConversation
      : !native &&
        !nativeCreate &&
        (!auditedConversation ||
          (!relationship && item.targetKind !== 'task' && item.targetKind !== 'object')))
  )
    return null;
  const [workspace] = await ctx.db
    .select({ policy: teams.recordMaintenance })
    .from(teams)
    .where(eq(teams.id, ctx.teamId))
    .limit(1)
    .for('share');
  if (!workspace) return null;

  const payload = recordFromUnknown(item.proposedPayload);
  if (
    item.operation === 'create' &&
    payload.createProjectName !== undefined &&
    (item.targetKind !== 'task' ||
      payload.parentObjectId !== undefined ||
      typeof payload.createProjectName !== 'string' ||
      !(await acceptedProjectSibling(ctx, item.suggestionId, payload.createProjectName)))
  )
    return null;
  // Automatic acceptance must not accept the replacement decision on this
  // item's behalf; that sibling qualifies (or waits for review) on its own.
  if (
    item.operation === 'update' &&
    typeof payload.supersededByRef === 'string' &&
    !(await acceptedLocalRefSibling(ctx, item.suggestionId, payload.supersededByRef))
  )
    return null;
  const resolvedRelationship = relationship
    ? await approvedRelationship(ctx, item, payload)
    : undefined;
  if (relationship && !resolvedRelationship) return null;
  await lockAcceptanceMutationTarget(ctx, item);
  const sources = await ctx.db
    .select({
      id: rawEvents.id,
      source: rawEvents.source,
      visibility: rawEvents.visibility,
      metadata: rawEvents.sourceMetadata,
      authorUserId: rawEvents.authorUserId,
      occurredAt: rawEvents.occurredAt,
      text: rawEvents.contentText,
    })
    .from(agentSuggestionEvidence)
    .innerJoin(
      rawEvents,
      and(eq(rawEvents.id, agentSuggestionEvidence.rawEventId), eq(rawEvents.teamId, ctx.teamId)),
    )
    .where(
      and(
        eq(agentSuggestionEvidence.teamId, ctx.teamId),
        eq(agentSuggestionEvidence.suggestionId, suggestion.id),
        rawEventIsActive(),
      ),
    )
    .orderBy(asc(rawEvents.id))
    .for('update', { of: rawEvents });
  const expectedEvidence = await ctx.db
    .select({ id: agentSuggestionEvidence.id })
    .from(agentSuggestionEvidence)
    .where(
      and(
        eq(agentSuggestionEvidence.teamId, ctx.teamId),
        eq(agentSuggestionEvidence.suggestionId, suggestion.id),
      ),
    );
  const requiredSources = itemEvidenceRawEventIds(item.metadata);
  // The bundle keeps its whole evidence pack. Every row must still be team-visible, but
  // only the rows this item cites have to be sources that may authorize a change.
  const authorizing =
    native || nativeCreate || !requiredSources.length
      ? sources
      : sources.filter((source) => requiredSources.includes(source.id));
  if (
    !sources.length ||
    sources.length !== expectedEvidence.length ||
    sources.some((source) => source.visibility !== 'team') ||
    authorizing.some(
      (source) =>
        !(native || nativeCreate
          ? source.source === 'integration'
          : ['slack', 'telegram', 'email', 'meeting'].includes(source.source)) ||
        recordFromUnknown(source.metadata).signal_class === 'pulse',
    )
  )
    return null;
  if (requiredSources.some((id) => !sources.some((source) => source.id === id))) return null;
  if (!requiredSources.length) {
    const siblings = await ctx.db
      .select({ id: agentSuggestionItems.id })
      .from(agentSuggestionItems)
      .where(
        and(
          eq(agentSuggestionItems.teamId, ctx.teamId),
          eq(agentSuggestionItems.suggestionId, suggestion.id),
        ),
      )
      .limit(2);
    if (siblings.length !== 1 || sources.length !== 1) return null;
  }

  const revision = workspace.policy.revision;
  if (resolvedRelationship) {
    const proof = groundedRelationshipSchema.parse(
      recordFromUnknown(item.metadata).relationship_evidence,
    );
    if (proof.rawEventIds.some((id) => !requiredSources.includes(id))) return null;
    const proofSources = sources.filter((source) => proof.rawEventIds.includes(source.id));
    const assertedAt = new Date(
      Math.min(...proofSources.map((source) => source.occurredAt.getTime())),
    );
    const { fromEntityId, toEntityId, kind } = resolvedRelationship;
    const [laterRemoval] = await ctx.db
      .select({ id: objectChanges.id })
      .from(objectChanges)
      .where(
        and(
          eq(objectChanges.teamId, ctx.teamId),
          eq(objectChanges.status, 'applied'),
          gt(objectChanges.changedAt, assertedAt),
          or(
            and(
              eq(objectChanges.field, '__relationship_delete__'),
              sql`${objectChanges.previousValue}->>'kind' = ${kind}`,
              or(
                and(
                  eq(objectChanges.entityId, fromEntityId),
                  sql`COALESCE(${objectChanges.previousValue}->>'to', ${objectChanges.previousValue}->>'from') = ${toEntityId}`,
                ),
                and(
                  eq(objectChanges.entityId, toEntityId),
                  sql`COALESCE(${objectChanges.previousValue}->>'to', ${objectChanges.previousValue}->>'from') = ${fromEntityId}`,
                ),
              ),
            ),
            and(
              inArray(objectChanges.entityId, [fromEntityId, toEntityId]),
              inArray(objectChanges.field, ['primaryProjectId', 'primaryCompanyId']),
              sql`COALESCE(${objectChanges.newValue}, 'null'::jsonb) = 'null'::jsonb`,
            ),
          ),
        ),
      )
      .limit(1);
    if (laterRemoval) return null;
    return { revision, relationship: resolvedRelationship };
  }
  if (nativeCreate) {
    const [source] = sources;
    if (!source || sources.length !== 1 || !requiredSources.includes(source.id)) return null;
    if (
      !(await verifyCompletedGithubTaskCreate(
        ctx.db,
        ctx.teamId,
        { objects: ctx.systemObjects() },
        source,
        payload,
        metadata.github_external_id,
      ))
    )
      return null;
    return { revision, nativeStatus: { rawEventId: source.id, assertedAt: source.occurredAt } };
  }
  if (native) {
    const cited = sources.filter((source) => requiredSources.includes(source.id));
    const source = cited.length === 1 ? cited[0] : undefined;
    if (
      !source ||
      !item.targetId ||
      !(await verifyNativeTrackerCompletion(ctx.db, ctx.teamId, item.targetId, source, payload))
    )
      return null;
    const [task] = await ctx.db
      .select({ status: entities.status, revisions: entities.recordFieldRevisions })
      .from(entities)
      .where(and(eq(entities.teamId, ctx.teamId), eq(entities.id, item.targetId)))
      .limit(1);
    if (!task) return null;
    const { status: latest } = await readRecordFieldProvenance(
      ctx.db,
      ctx.teamId,
      item.targetId,
      task.revisions,
    );
    if (
      latest?.rawEventId === source.id ||
      (latest?.assertedAt && Date.parse(latest.assertedAt) >= source.occurredAt.getTime())
    )
      return null;
    if (
      workspace.policy.reviewManualValues &&
      latest?.rawEventId === null &&
      task.status !== payload.status
    )
      return null;
    return { revision, nativeStatus: { rawEventId: source.id, assertedAt: source.occurredAt } };
  }

  async function hasActiveSlackAuthor(since: Date, matches: (text: string) => boolean) {
    const authors = sources.flatMap((source) =>
      source.source === 'slack' &&
      source.authorUserId &&
      source.occurredAt >= since &&
      source.text &&
      matches(source.text)
        ? [source.authorUserId]
        : [],
    );
    if (authors.length === 0) return false;
    const [author] = await ctx.db
      .select({ id: teamMembers.userId })
      .from(teamMembers)
      .innerJoin(users, and(eq(users.id, teamMembers.userId), isNull(users.suspendedAt)))
      .where(
        and(
          eq(teamMembers.teamId, ctx.teamId),
          isNull(teamMembers.removedAt),
          inArray(teamMembers.userId, authors),
        ),
      )
      .limit(1)
      .for('share');
    return Boolean(author);
  }
  if (merge) {
    if (!workspace.policy.approveMerges || suggestion.confidence !== 'high') return null;
    const payload = objectMergePayload.safeParse(item.proposedPayload);
    if (
      !payload.success ||
      new Set(payload.data.objectIds).size !== 2 ||
      !payload.data.objectIds.includes(payload.data.survivorId) ||
      item.targetId !== payload.data.survivorId
    )
      return null;
    const candidates = await ctx.db
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.teamId, ctx.teamId),
          inArray(entities.id, payload.data.objectIds),
          isNull(entities.mergedIntoId),
          isNull(entities.archivedAt),
        ),
      )
      .orderBy(asc(entities.id))
      .for('update');
    const [left, right] = candidates;
    if (!left || left.type !== right?.type || ['task', 'follow_up'].includes(left.type))
      return null;
    if (identityMatchReason(left, right) !== 'provider_identity') {
      const key = exactMergeTrackerKey(left);
      const leftMetadata = recordFromUnknown(left.metadata);
      const rightMetadata = recordFromUnknown(right.metadata);
      if (
        !key ||
        key !== exactMergeTrackerKey(right) ||
        (!leftMetadata.integration_external_id && !rightMetadata.integration_external_id) ||
        (leftMetadata.integration_external_id && rightMetadata.integration_external_id) ||
        identitiesConflict(left, right)
      )
        return null;
    }
    const survivor = left.id === payload.data.survivorId ? left : right;
    const duplicate = survivor.id === left.id ? right : left;
    if (
      (await uniqueActiveObjectByName(ctx, survivor.canonicalName))?.id !== survivor.id ||
      (await uniqueActiveObjectByName(ctx, duplicate.canonicalName))?.id !== duplicate.id
    )
      return null;
    const instruction =
      `merge ${duplicate.canonicalName} into ${survivor.canonicalName}`.toLowerCase();
    const since = new Date(Math.max(left.updatedAt.getTime(), right.updatedAt.getTime()));
    if (
      !(await hasActiveSlackAuthor(since, (text) => {
        const command = text.trim().replace(/[.!]$/, '').toLowerCase();
        return command === instruction || command === `please ${instruction}`;
      }))
    )
      return null;
    return { revision };
  }
  if (item.operation === 'create') {
    const type = item.targetKind === 'task' ? 'task' : payload.type;
    if (typeof type !== 'string' || !maintainedRecordFields(type).length) return null;
    if (payload.metadata !== undefined) return null;
    const proposed = objectCreatePayload.safeParse(payload);
    if (!proposed.success) return null;
    const allowed = [
      'type',
      'canonicalName',
      'localRef',
      'aliases',
      ...maintainedRecordFields(type),
    ];
    if (type === 'task') {
      if (
        proposed.data.taskCategoryMode === 'manual' ||
        (typeof proposed.data.ownerUserId === 'string' && requiredSources.length === 0) ||
        (proposed.data.parentObjectId &&
          (await objectTypeForTarget(ctx, proposed.data.parentObjectId)) !== 'project')
      )
        return null;
      allowed.push(
        'plannedDate',
        'parentObjectId',
        'projectName',
        'createProjectName',
        'taskCategory',
        'taskCategoryConfidence',
        'taskCategoryModel',
        'taskCategoryMode',
        'taskCategoryInputHash',
        'taskCategoryTaxonomyVersion',
        'ownerUserId',
        'priority',
      );
      const date = proposed.data.plannedDate;
      if (date !== undefined && !(await getPlannedDateEvidence(ctx, item, date, false)))
        return null;
    }
    if (Object.keys(payload).some((field) => !allowed.includes(field))) return null;
    const defaultStatus =
      type === 'task' || type === 'follow_up' ? 'todo' : type === 'project' ? 'planning' : 'open';
    const claims = await getTaskFieldEvidence(ctx, item, proposed.data, false);
    if (
      type === 'task' &&
      typeof proposed.data.priority === 'number' &&
      !(proposed.data.priority === 2 && proposed.data.dueAt && claims.dueAt)
    )
      return null;
    if (
      MAINTAINED_RECORD_FIELDS.some(
        (field) =>
          field !== 'canonicalName' &&
          proposed.data[field] !== undefined &&
          !(field === 'status' && proposed.data.status === defaultStatus) &&
          !claims[field],
      )
    )
      return null;
  } else if (item.operation === 'update') {
    const fields = Object.keys(payload);
    // The replacement pointer is not a record field; applyItem checks it
    // against an active decision, and the status claim still needs evidence.
    const replacementFields =
      payload.status === 'superseded' ? ['supersededById', 'supersededByRef'] : [];
    if (
      !item.targetId ||
      !fields.length ||
      fields.some(
        (field) =>
          !['plannedDate', ...MAINTAINED_RECORD_FIELDS, ...replacementFields].includes(field),
      )
    )
      return null;
    const parsed = objectUpdatePayload.safeParse(payload);
    if (!parsed.success) return null;
    const date = parsed.data.plannedDate;
    if (date !== undefined && !(await getPlannedDateEvidence(ctx, item, date, false))) return null;
    const claims = await getTaskFieldEvidence(ctx, item, parsed.data, false);
    const [target] = await ctx.db
      .select({
        type: entities.type,
        plannedDate: entities.plannedDate,
        revisionAt: entities.plannedDateRevisionAt,
        evidenceId: entities.plannedDateEvidenceId,
        revisions: entities.recordFieldRevisions,
        canonicalName: entities.canonicalName,
        assigneeUserId: entities.assigneeUserId,
        dueAt: entities.dueAt,
        status: entities.status,
        stage: entities.stage,
      })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, ctx.teamId),
          eq(entities.id, item.targetId),
          isNull(entities.archivedAt),
          isNull(entities.mergedIntoId),
        ),
      )
      .limit(1)
      .for('update');
    if (!target) return null;
    if (
      MAINTAINED_RECORD_FIELDS.some(
        (field) =>
          fields.includes(field) &&
          !claims[field] &&
          !(field === 'canonicalName' && parsed.data.canonicalName === target.canonicalName),
      )
    )
      return null;
    if (
      payload.status === 'cancelled' &&
      sources.some(
        (source) => source.text && explicitArchiveInstruction(source.text, target.canonicalName),
      )
    )
      return null;
    const supported = maintainedRecordFields(target.type);
    if (
      fields.some(
        (field) =>
          !supported.some((entry) => entry === field) &&
          !(field === 'plannedDate' && target.type === 'task') &&
          !(target.type === 'decision' && replacementFields.includes(field)),
      )
    )
      return null;
    if (workspace.policy.reviewManualValues) {
      if (
        date !== undefined &&
        date !== target.plannedDate &&
        target.revisionAt &&
        !target.evidenceId
      )
        return null;
      const revisions = await readRecordFieldProvenance(
        ctx.db,
        ctx.teamId,
        item.targetId,
        target.revisions,
      );
      if (
        MAINTAINED_RECORD_FIELDS.some((field) => {
          const current = target[field];
          const value = current instanceof Date ? current.toISOString() : current;
          return (
            claims[field] && revisions[field]?.rawEventId === null && parsed.data[field] !== value
          );
        })
      )
        return null;
    }
  } else if (item.operation === 'archive_or_cancel') {
    if (
      !workspace.policy.approveRemovals ||
      suggestion.confidence !== 'high' ||
      !item.targetId ||
      Object.keys(payload).some((field) => field !== 'status')
    )
      return null;
  } else {
    return null;
  }

  if (item.operation === 'archive_or_cancel') {
    const targetId = item.targetId;
    if (!targetId) return null;
    const [target] = await ctx.db
      .select({ name: entities.canonicalName, updatedAt: entities.updatedAt })
      .from(entities)
      .where(
        and(
          eq(entities.teamId, ctx.teamId),
          eq(entities.id, targetId),
          isNull(entities.mergedIntoId),
          isNull(entities.archivedAt),
        ),
      )
      .limit(1)
      .for('update');
    if (!target) return null;
    if (
      !(await hasActiveSlackAuthor(target.updatedAt, (text) =>
        explicitArchiveInstruction(text, target.name),
      ))
    )
      return null;
    if (
      sources.some(
        (source) =>
          source.text &&
          source.occurredAt >= target.updatedAt &&
          explicitArchiveRetraction(source.text, target.name),
      )
    )
      return null;
    if ((await uniqueActiveObjectByName(ctx, target.name))?.id !== item.targetId) return null;
  }
  return { revision };
}
