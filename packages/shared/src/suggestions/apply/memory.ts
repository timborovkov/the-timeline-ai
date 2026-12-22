import { agentSuggestionItems, entities } from '@timeline/db';
import type { RelationshipKind } from '@timeline/db/contracts/object-kinds';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';

import type { IdentityFacetInput, ObjectType } from '#src/objects/index.js';
import {
  acceptedResultFromSibling,
  existingResultForItem,
  resolveLocalRef,
} from '#src/suggestions/apply/results.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { parseProposalPayload } from '#src/suggestions/kinds/index.js';
import {
  type objectNotePayload,
  objectRelationshipPayload,
} from '#src/suggestions/kinds/memory.js';
import { objectCreatePayload } from '#src/suggestions/kinds/object.js';
import { normalizeLifecyclePayload } from '#src/suggestions/lifecycle-payload.js';
import { findRelationshipEndpointsByName } from '#src/suggestions/relationship-endpoints.js';
import type { AutomaticApproval } from '#src/suggestions/types.js';

async function resolveObjectNoteEntityId(
  ctx: SuggestionContext,
  payload: z.infer<typeof objectNotePayload>,
  item?: typeof agentSuggestionItems.$inferSelect,
): Promise<string> {
  if (payload.entityId) return payload.entityId;
  if (item?.targetId) return item.targetId;
  if (!payload.entityName) throw new Error('Object note target object is required');

  if (item) {
    const siblingId = await resolveObjectNoteSiblingCreate(ctx, payload, item);
    if (siblingId) return siblingId;
  }

  const conds = [
    eq(entities.teamId, ctx.teamId),
    isNull(entities.mergedIntoId),
    isNull(entities.archivedAt),
    sql`lower(${entities.canonicalName}) = lower(${payload.entityName})`,
  ];
  if (payload.entityType) conds.push(eq(entities.type, payload.entityType as ObjectType));

  const rows = await ctx.db
    .select({ id: entities.id })
    .from(entities)
    .where(and(...conds))
    .limit(2);
  const row = rows[0];
  if (rows.length === 1 && row) return row.id;
  if (rows.length !== 1) {
    throw new Error('Object note target object was not uniquely matched');
  }
  throw new Error('Object note target object was not uniquely matched');
}

async function resolveObjectNoteSiblingCreate(
  ctx: SuggestionContext,
  payload: z.infer<typeof objectNotePayload>,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  if (!payload.entityName) return null;
  const rows = await ctx.db
    .select()
    .from(agentSuggestionItems)
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.suggestionId, item.suggestionId),
        eq(agentSuggestionItems.operation, 'create'),
        inArray(agentSuggestionItems.targetKind, ['object', 'task']),
      ),
    );
  const matches = rows.filter((candidate) => {
    const candidatePayload = objectCreatePayload.parse(normalizeLifecyclePayload(candidate));
    const canonicalName =
      candidatePayload.canonicalName !== undefined && candidatePayload.canonicalName.length > 0
        ? candidatePayload.canonicalName
        : candidate.title;
    if (canonicalName.toLowerCase() !== payload.entityName?.toLowerCase()) return false;
    const candidateType =
      candidate.targetKind === 'task' ? 'task' : (candidatePayload.type ?? 'other');
    return !payload.entityType || candidateType === payload.entityType;
  });
  if (matches.length === 0) return null;
  if (matches.length > 1) {
    throw new Error('Object note target sibling object was not uniquely matched');
  }

  const sibling = matches[0];
  if (!sibling) return null;
  const existing = sibling.resultId ?? (await existingResultForItem(ctx, sibling));
  if (existing) return existing;
  if (sibling.status === 'accepted') {
    throw new Error('Object note target sibling object has no accepted result');
  }
  if (sibling.status !== 'pending' && sibling.status !== 'failed') return null;

  const accepted = await ctx.acceptSiblingItem(sibling.id);
  if (!accepted) throw new Error('Object note target sibling object could not be accepted');
  const [resolved] = await ctx.db
    .select({ resultId: agentSuggestionItems.resultId })
    .from(agentSuggestionItems)
    .where(
      and(eq(agentSuggestionItems.teamId, ctx.teamId), eq(agentSuggestionItems.id, sibling.id)),
    )
    .limit(1);
  if (!resolved?.resultId) {
    throw new Error('Object note target sibling object has no accepted result');
  }
  return resolved.resultId;
}

async function resolveRelationshipPayload(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
): Promise<{
  fromEntityId: string;
  toEntityId: string;
  kind: RelationshipKind;
}> {
  const parsed = objectRelationshipPayload.parse(payload);
  return {
    fromEntityId:
      parsed.fromEntityId ??
      (parsed.fromRef
        ? await resolveLocalRef(ctx, item, parsed.fromRef)
        : await resolveRelationshipEndpointName(ctx, parsed.fromName ?? '', 'source', item)),
    toEntityId:
      parsed.toEntityId ??
      (parsed.toRef
        ? await resolveLocalRef(ctx, item, parsed.toRef)
        : await resolveRelationshipEndpointName(ctx, parsed.toName ?? '', 'target', item)),
    kind: parsed.kind,
  };
}

async function resolveRelationshipEndpointName(
  ctx: SuggestionContext,
  name: string,
  endpointLabel: 'source' | 'target',
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string> {
  const normalized = name.trim().toLowerCase();
  if (!normalized) throw new Error(`Relationship ${endpointLabel} endpoint object is required`);
  const rows = await findRelationshipEndpointsByName(ctx, normalized);
  const row = rows[0];
  if (rows.length === 1 && row) return row.id;
  if (rows.length > 1) {
    throw new Error(`Relationship ${endpointLabel} endpoint object was not uniquely matched`);
  }
  const siblingId = await resolveRelationshipEndpointSibling(ctx, normalized, item);
  if (siblingId) return siblingId;
  throw new Error(`Relationship ${endpointLabel} endpoint object was not uniquely matched`);
}

async function resolveRelationshipEndpointSibling(
  ctx: SuggestionContext,
  normalizedName: string,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  const rows = await ctx.db
    .select()
    .from(agentSuggestionItems)
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.suggestionId, item.suggestionId),
        eq(agentSuggestionItems.operation, 'create'),
        inArray(agentSuggestionItems.targetKind, ['object', 'task']),
      ),
    );
  const matches = rows.filter((candidate) => {
    if (candidate.id === item.id) return false;
    const payload = normalizeLifecyclePayload(candidate);
    const canonicalName =
      typeof payload.canonicalName === 'string' && payload.canonicalName.trim().length > 0
        ? payload.canonicalName
        : candidate.title;
    if (canonicalName.trim().toLowerCase() === normalizedName) return true;
    const aliases = Array.isArray(payload.aliases)
      ? payload.aliases.filter((alias): alias is string => typeof alias === 'string')
      : [];
    return aliases.some((alias) => alias.trim().toLowerCase() === normalizedName);
  });
  if (matches.length !== 1 || !matches[0]) return null;

  const sibling = matches[0];
  const existing = sibling.resultId ?? (await existingResultForItem(ctx, sibling));
  if (existing) return existing;
  if (sibling.status === 'accepted') {
    throw new Error('Relationship endpoint sibling object has no accepted result');
  }
  if (sibling.status !== 'pending' && sibling.status !== 'failed') return null;
  return acceptedResultFromSibling(ctx, sibling, {
    missingResult: 'Relationship endpoint sibling object has no accepted result',
    notAcceptable: 'Relationship endpoint sibling object is not actionable',
    acceptFailed: 'Relationship endpoint sibling object could not be accepted',
  });
}

export async function applyIdentityFacetItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const parsed = parseProposalPayload('identity_facet', item.operation, payload);
  const identityFacetInput: IdentityFacetInput = {
    entityId:
      parsed.entityId ??
      (parsed.entityRef ? await resolveLocalRef(ctx, item, parsed.entityRef) : null) ??
      (() => {
        throw new Error('Identity facet requires an accepted object');
      })(),
    kind: parsed.kind,
    value: parsed.value,
    provider: parsed.provider ?? null,
    externalId: parsed.externalId ?? null,
    linkedUserId: parsed.linkedUserId ?? null,
    source: 'agent_approved',
    metadata: {
      ...(parsed.metadata ?? {}),
      agent_suggestion_item_id: item.id,
    },
    actor: { kind: 'agent', userId: null },
  };
  const created = await ctx.objects.createIdentityFacet({
    ...identityFacetInput,
    ...(parsed.normalizedValue !== undefined ? { normalizedValue: parsed.normalizedValue } : {}),
  });
  return created.id;
}

export async function applyObjectNoteItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
): Promise<string | null> {
  const targetId = item.targetId;
  const parsed = parseProposalPayload('object_note', item.operation, payload);
  if (item.operation === 'create') {
    const entityId = await resolveObjectNoteEntityId(ctx, parsed, item);
    const created = await ctx.objects.createNote({
      entityId,
      body: parsed.body,
      authorUserId: null,
      metadata: {
        ...(parsed.metadata ?? {}),
        agent_suggestion_item_id: item.id,
        qna_note: parsed.body.startsWith('Q:'),
      },
      actor: { kind: 'agent', userId: null },
    });
    return created.id;
  }
  const noteId = targetId ?? parsed.noteId;
  if (!noteId) throw new Error('Object note update requires a note id');
  const updated = await ctx.objects.updateNote({
    noteId,
    body: parsed.body,
    actorUserId: null,
    actor: { kind: 'agent', userId: null },
    metadata: {
      ...(parsed.metadata ?? {}),
      agent_suggestion_item_id: item.id,
      qna_note: parsed.body.startsWith('Q:'),
    },
  });
  if (!updated) throw new Error('Object note update target not found');
  return noteId;
}

export async function applyObjectRelationshipItem(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: Record<string, unknown>,
  automatic: AutomaticApproval | null,
): Promise<string | null> {
  if (item.operation !== 'create') throw new Error('Object relationships only support create');
  const parsed = automatic?.relationship ?? (await resolveRelationshipPayload(ctx, item, payload));
  const endpoints = await ctx.db
    .select({ id: entities.id, type: entities.type })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        inArray(entities.id, [parsed.fromEntityId, parsed.toEntityId]),
        isNull(entities.mergedIntoId),
        isNull(entities.archivedAt),
      ),
    );
  const fromType = endpoints.find((row) => row.id === parsed.fromEntityId)?.type ?? null;
  const toType = endpoints.find((row) => row.id === parsed.toEntityId)?.type ?? null;
  const actor = { kind: 'agent' as const, userId: null };
  // Person↔company employment and task↔project ownership have exclusive setters;
  // route approvals through those so agent proposals don't hit the generic guard.
  if (
    parsed.kind === 'related' &&
    ((fromType === 'person' && toType === 'company') ||
      (fromType === 'company' && toType === 'person'))
  ) {
    const personId = fromType === 'person' ? parsed.fromEntityId : parsed.toEntityId;
    const companyId = fromType === 'company' ? parsed.fromEntityId : parsed.toEntityId;
    const result = await ctx.objects.setPersonCompany(personId, companyId, actor);
    return result.company ? personId : null;
  }
  const isTaskProjectHierarchy =
    (parsed.kind === 'child' && fromType === 'task' && toType === 'project') ||
    (parsed.kind === 'parent' && fromType === 'project' && toType === 'task');
  if (isTaskProjectHierarchy) {
    const taskId = fromType === 'task' ? parsed.fromEntityId : parsed.toEntityId;
    const projectId = fromType === 'project' ? parsed.fromEntityId : parsed.toEntityId;
    const result = await ctx.objects.setTaskProject(taskId, projectId, actor);
    return result.project ? taskId : null;
  }
  const created = await ctx.objects.addRelationship({
    fromEntityId: parsed.fromEntityId,
    toEntityId: parsed.toEntityId,
    kind: parsed.kind,
    actorUserId: null,
    actor,
    metadata: { agent_suggestion_item_id: item.id },
  });
  return created?.id ?? null;
}
