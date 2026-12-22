import {
  agentSuggestionItems,
  agentSuggestions,
  type Db,
  entities,
  entityRelationships,
} from '@timeline/db';
import { documentProposalEvidenceIsCurrent } from '@timeline/shared/documents';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { recordFromUnknown } from '#src/workers/suggestions/common.js';
import type { SuggestionBundleOutput } from '#src/workers/suggestions/schemas.js';

export function relatedRelationshipKey(leftId: string, rightId: string): string {
  const [fromEntityId, toEntityId] = [leftId, rightId].sort();
  return `entity:${fromEntityId}:entity:${toEntityId}:related`;
}

export function createdPersonRelationshipKey(personName: string, objectId: string): string | null {
  const name = keyText(personName);
  if (!name) return null;
  const [first, second] = [`create:person:${name}`, `entity:${objectId}`].sort();
  return `${first}:${second}:related`;
}

export function relationshipPayload(
  leftId: string,
  rightId: string,
): {
  fromEntityId: string;
  toEntityId: string;
  kind: 'related';
} {
  return leftId <= rightId
    ? { fromEntityId: leftId, toEntityId: rightId, kind: 'related' }
    : { fromEntityId: rightId, toEntityId: leftId, kind: 'related' };
}

interface RelationshipKeyItem {
  targetId?: string | null | undefined;
  resultId?: string | null;
  targetKind: string;
  operation: string;
  title: string;
  proposedPayload: Record<string, unknown>;
}

export function keyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0
    ? value.trim().toLowerCase().replace(/\s+/g, ' ')
    : null;
}

export function endpointKeyForItem(item: RelationshipKeyItem): string | null {
  if (typeof item.targetId === 'string') return `entity:${item.targetId}`;
  if (typeof item.resultId === 'string') return `entity:${item.resultId}`;
  const type =
    keyText(item.proposedPayload.type) ?? (item.targetKind === 'task' ? 'task' : item.targetKind);
  const name = keyText(item.proposedPayload.canonicalName) ?? keyText(item.title);
  return name ? `create:${type}:${name}` : null;
}

function localRefResolverForItems(
  items: readonly RelationshipKeyItem[],
): (ref: string) => string | null {
  const refs = new Map<string, string>();
  for (const item of items) {
    if (
      item.operation !== 'create' ||
      (item.targetKind !== 'object' && item.targetKind !== 'task')
    ) {
      continue;
    }
    const ref = keyText(item.proposedPayload.localRef);
    const key = endpointKeyForItem(item);
    if (ref && key) refs.set(ref, key);
  }
  return (ref) => refs.get(ref.trim().toLowerCase()) ?? null;
}

function relationshipEndpointKey(
  payload: Record<string, unknown>,
  side: 'from' | 'to',
  resolveRef: (ref: string) => string | null,
  resolveName: (name: string) => string | null,
): string | null {
  const idKey = `${side}EntityId`;
  const refKey = `${side}Ref`;
  const nameKey = `${side}Name`;
  if (typeof payload[idKey] === 'string') return `entity:${payload[idKey]}`;
  if (typeof payload[refKey] === 'string') return resolveRef(payload[refKey]);
  return typeof payload[nameKey] === 'string' ? resolveName(payload[nameKey]) : null;
}

function relationshipKeyFromPayload(
  payload: Record<string, unknown>,
  resolveRef: (ref: string) => string | null = () => null,
  resolveName: (name: string) => string | null = () => null,
): string | null {
  if (payload.kind !== 'related') return null;
  const from = relationshipEndpointKey(payload, 'from', resolveRef, resolveName);
  const to = relationshipEndpointKey(payload, 'to', resolveRef, resolveName);
  if (!from || !to) return null;
  const [first, second] = [from, to].sort();
  return `${first}:${second}:related`;
}

export interface RelationshipDedupeContext {
  keys: Set<string>;
  resolveName: (name: string) => string | null;
}

export function filterExistingRelationshipItems(
  bundle: SuggestionBundleOutput,
  relationshipDedupe: RelationshipDedupeContext,
): SuggestionBundleOutput {
  const resolveRef = localRefResolverForItems(bundle.items);
  const items = bundle.items.filter((item) => {
    if (item.targetKind !== 'object_relationship') return true;
    const key = relationshipKeyFromPayload(
      item.proposedPayload,
      resolveRef,
      relationshipDedupe.resolveName,
    );
    return !key || !relationshipDedupe.keys.has(key);
  });
  return { ...bundle, items };
}

export async function relationshipDedupeContextForTeam(
  db: Db,
  teamId: string,
  includePendingMerges = false,
): Promise<RelationshipDedupeContext> {
  const keys = new Set<string>();
  const objectNameRows = await db
    .select({ id: entities.id, canonicalName: entities.canonicalName, aliases: entities.aliases })
    .from(entities)
    .where(
      and(eq(entities.teamId, teamId), isNull(entities.mergedIntoId), isNull(entities.archivedAt)),
    );
  const nameRefs = new Map<string, Set<string>>();
  for (const row of objectNameRows) {
    for (const key of [
      keyText(row.canonicalName),
      ...(Array.isArray(row.aliases) ? row.aliases.map((aliasValue) => keyText(aliasValue)) : []),
    ]) {
      if (!key) continue;
      const ids = nameRefs.get(key) ?? new Set<string>();
      ids.add(row.id);
      nameRefs.set(key, ids);
    }
  }
  const resolveName = (name: string): string | null => {
    const key = keyText(name);
    if (!key) return null;
    const ids = nameRefs.get(key);
    if (ids?.size !== 1) return null;
    const [id] = ids;
    return id ? `entity:${id}` : null;
  };

  const acceptedRows = await db
    .select({
      fromEntityId: entityRelationships.fromEntityId,
      toEntityId: entityRelationships.toEntityId,
      kind: entityRelationships.kind,
    })
    .from(entityRelationships)
    .where(and(eq(entityRelationships.teamId, teamId), eq(entityRelationships.kind, 'related')));
  for (const row of acceptedRows) {
    const [fromEntityId, toEntityId] = [row.fromEntityId, row.toEntityId].sort();
    keys.add(`entity:${fromEntityId}:entity:${toEntityId}:${row.kind}`);
  }

  const pendingRows = await db
    .select({
      suggestionId: agentSuggestionItems.suggestionId,
      visibility: agentSuggestions.visibility,
      status: agentSuggestionItems.status,
      operation: agentSuggestionItems.operation,
      targetKind: agentSuggestionItems.targetKind,
      targetId: agentSuggestionItems.targetId,
      resultId: agentSuggestionItems.resultId,
      title: agentSuggestionItems.title,
      payload: agentSuggestionItems.proposedPayload,
    })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, teamId),
        eq(agentSuggestions.teamId, teamId),
        documentProposalEvidenceIsCurrent(teamId, agentSuggestions.metadata),
        inArray(agentSuggestionItems.status, ['pending', 'failed', 'accepted', 'rejected']),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved', 'rejected']),
      ),
    );

  const rowsBySuggestionId = new Map<string, RelationshipKeyItem[]>();
  for (const row of pendingRows) {
    const payload =
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {};
    const items = rowsBySuggestionId.get(row.suggestionId) ?? [];
    items.push({
      targetId: row.targetId,
      resultId: row.resultId,
      targetKind: row.targetKind,
      operation: row.operation,
      title: row.title,
      proposedPayload: payload,
    });
    rowsBySuggestionId.set(row.suggestionId, items);
  }

  for (const row of pendingRows) {
    if (
      includePendingMerges &&
      row.visibility === 'team' &&
      row.targetKind === 'object_merge' &&
      row.status === 'pending'
    ) {
      const ids = recordFromUnknown(row.payload).objectIds;
      if (
        Array.isArray(ids) &&
        ids.length === 2 &&
        typeof ids[0] === 'string' &&
        typeof ids[1] === 'string'
      )
        keys.add(relatedRelationshipKey(ids[0], ids[1]));
    }
    if (
      row.targetKind !== 'object_relationship' ||
      (row.status !== 'pending' && row.status !== 'failed' && row.status !== 'rejected')
    ) {
      continue;
    }
    const payload =
      row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? (row.payload as Record<string, unknown>)
        : {};
    const key = relationshipKeyFromPayload(
      payload,
      localRefResolverForItems(rowsBySuggestionId.get(row.suggestionId) ?? []),
      resolveName,
    );
    if (key) keys.add(key);
  }
  return { keys, resolveName };
}
