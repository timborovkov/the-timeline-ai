import {
  boardItems,
  boardLanes,
  boards as boardsTable,
  entities,
  teamMembers,
  users,
} from '@timeline/db';
import { and, eq, inArray, isNull } from 'drizzle-orm';

import { UUID_RE } from '#src/identifiers.js';
import type { ObjectType } from '#src/objects/index.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import {
  normalizeLifecyclePayload,
  normalizeSuggestionSourceEventPayload,
} from '#src/suggestions/lifecycle-payload.js';
import { coerceMemberIdFields } from '#src/suggestions/proposal-payload.js';
import type { SuggestionItemInput } from '#src/suggestions/types.js';

function memberRefKeys(value: string | null): string[] {
  if (!value) return [];
  const normalized = value.trim().toLowerCase();
  if (!normalized) return [];
  const keys = [normalized];
  if (normalized.includes('@')) keys.push(normalized.split('@')[0] ?? '');
  for (const token of normalized.split(/\s+/)) {
    if (token.length >= 2) keys.push(token);
  }
  return [...new Set(keys.filter(Boolean))];
}

export async function teamMemberDirectory(ctx: SuggestionContext): Promise<{
  labelsById: Map<string, string>;
  refs: Map<string, Set<string>>;
}> {
  ctx.teamMemberDirectoryPromise ??= (async () => {
    const rows = await ctx.db
      .select({ userId: teamMembers.userId, name: users.name, email: users.email })
      .from(teamMembers)
      .innerJoin(users, eq(users.id, teamMembers.userId))
      .where(and(eq(teamMembers.teamId, ctx.teamId), isNull(teamMembers.removedAt)));
    const refs = new Map<string, Set<string>>();
    const labelsById = new Map<string, string>();
    for (const row of rows) {
      const trimmedName = row.name?.trim();
      let label = row.email.trim();
      if (trimmedName) label = trimmedName;
      if (label) labelsById.set(row.userId, label);
      for (const key of [...memberRefKeys(row.name), ...memberRefKeys(row.email)]) {
        const userIds = refs.get(key) ?? new Set<string>();
        userIds.add(row.userId);
        refs.set(key, userIds);
      }
    }
    return { labelsById, refs };
  })();
  return ctx.teamMemberDirectoryPromise;
}

async function resolveTeamMemberRef(
  ctx: SuggestionContext,
  value: unknown,
): Promise<string | null> {
  if (typeof value !== 'string') return null;
  const ids = (await teamMemberDirectory(ctx)).refs.get(value.trim().toLowerCase());
  if (ids?.size !== 1) return null;
  return [...ids][0] ?? null;
}

async function teamMemberLabel(ctx: SuggestionContext, memberId: string): Promise<string | null> {
  return (await teamMemberDirectory(ctx)).labelsById.get(memberId) ?? null;
}

export async function resolvePayloadMemberRefs(
  ctx: SuggestionContext,
  payload: Record<string, unknown>,
  options: { includeLabels?: boolean; requireUnique?: boolean } = {},
): Promise<Record<string, unknown>> {
  const normalized = coerceMemberIdFields(payload);
  for (const [idKey, nameKey] of [
    ['ownerUserId', 'ownerName'],
    ['assigneeUserId', 'assigneeName'],
  ] as const) {
    if (typeof normalized[idKey] === 'string' && UUID_RE.test(normalized[idKey])) {
      if (options.includeLabels) {
        normalized[nameKey] =
          (await teamMemberLabel(ctx, normalized[idKey])) ?? 'Unavailable team member';
      } else {
        normalized[nameKey] = undefined;
      }
      continue;
    }
    if (normalized[idKey] !== undefined && normalized[idKey] !== null && normalized[idKey] !== '') {
      continue;
    }
    const resolved = await resolveTeamMemberRef(ctx, normalized[nameKey]);
    if (resolved) {
      normalized[idKey] = resolved;
      if (options.includeLabels) {
        normalized[nameKey] = (await teamMemberLabel(ctx, resolved)) ?? 'Unavailable team member';
      } else {
        normalized[nameKey] = undefined;
      }
    } else if (options.requireUnique && typeof normalized[nameKey] === 'string') {
      throw new Error(`${nameKey} was not uniquely matched to an active team member`);
    }
  }
  if (options.includeLabels && Array.isArray(normalized.visibilityUserIds)) {
    normalized.visibilityUserNames = await Promise.all(
      normalized.visibilityUserIds.map(async (memberId) =>
        typeof memberId === 'string' && UUID_RE.test(memberId)
          ? ((await teamMemberLabel(ctx, memberId)) ?? 'Unavailable team member')
          : 'Unavailable team member',
      ),
    );
  } else {
    delete normalized.visibilityUserNames;
  }
  return normalized;
}

async function boardLaneLabel(
  ctx: SuggestionContext,
  boardItemId: unknown,
  laneId: string,
): Promise<string | null> {
  if (typeof boardItemId !== 'string' || !UUID_RE.test(boardItemId)) return null;
  const item = await ctx.boards.getBoardItem(boardItemId);
  if (!item) return null;
  let labelsPromise = ctx.boardLaneLabelsByBoardId.get(item.boardId);
  if (!labelsPromise) {
    labelsPromise = ctx.boards
      .getBoard(item.boardId, { itemLimit: 0 })
      .then((board) => new Map(board?.lanes.map((lane) => [lane.id, lane.name]) ?? []));
    ctx.boardLaneLabelsByBoardId.set(item.boardId, labelsPromise);
  }
  return (await labelsPromise).get(laneId) ?? null;
}

interface BoardPayloadLabels {
  boardNamesById: ReadonlyMap<string, string>;
  entityNamesById: ReadonlyMap<string, string>;
  itemLaneNamesByRef: ReadonlyMap<string, string>;
  membershipLaneNamesByRef: ReadonlyMap<string, string>;
}

function boardLaneRefKey(boardItemId: string, laneId: string): string {
  return `${boardItemId}:${laneId}`;
}

function boardMembershipLaneRefKey(boardId: string, laneId: string): string {
  return `${boardId}:${laneId}`;
}

export async function boardPayloadLabelsForPayloads(
  ctx: SuggestionContext,
  payloads: readonly Record<string, unknown>[],
): Promise<BoardPayloadLabels> {
  const itemLaneRefs = payloads.flatMap((payload) => {
    if (
      payload.field !== 'laneId' ||
      typeof payload.boardItemId !== 'string' ||
      !UUID_RE.test(payload.boardItemId) ||
      typeof payload.newValue !== 'string' ||
      !UUID_RE.test(payload.newValue)
    ) {
      return [];
    }
    return [{ boardItemId: payload.boardItemId, laneId: payload.newValue }];
  });
  const membershipRefs = payloads.flatMap((payload) => {
    if (
      typeof payload.boardId !== 'string' ||
      !UUID_RE.test(payload.boardId) ||
      typeof payload.entityId !== 'string' ||
      !UUID_RE.test(payload.entityId)
    ) {
      return [];
    }
    return [
      {
        boardId: payload.boardId,
        entityId: payload.entityId,
        laneId:
          typeof payload.laneId === 'string' && UUID_RE.test(payload.laneId)
            ? payload.laneId
            : null,
      },
    ];
  });

  const itemIds = [...new Set(itemLaneRefs.map((ref) => ref.boardItemId))];
  const itemLaneIds = [...new Set(itemLaneRefs.map((ref) => ref.laneId))];
  const boardIds = [...new Set(membershipRefs.map((ref) => ref.boardId))];
  const entityIds = [...new Set(membershipRefs.map((ref) => ref.entityId))];
  const membershipLaneIds = [
    ...new Set(membershipRefs.flatMap((ref) => (ref.laneId === null ? [] : [ref.laneId]))),
  ];

  const [itemLaneRows, boardRows, entityRows, membershipLaneRows] = await Promise.all([
    itemIds.length > 0 && itemLaneIds.length > 0
      ? ctx.db
          .select({
            boardItemId: boardItems.id,
            laneId: boardLanes.id,
            laneName: boardLanes.name,
          })
          .from(boardItems)
          .innerJoin(
            boardLanes,
            and(
              eq(boardLanes.boardId, boardItems.boardId),
              eq(boardLanes.teamId, boardItems.teamId),
            ),
          )
          .where(
            and(
              eq(boardItems.teamId, ctx.teamId),
              eq(boardLanes.teamId, ctx.teamId),
              inArray(boardItems.id, itemIds),
              inArray(boardLanes.id, itemLaneIds),
              isNull(boardLanes.archivedAt),
            ),
          )
      : Promise.resolve([]),
    boardIds.length > 0
      ? ctx.db
          .select({ id: boardsTable.id, name: boardsTable.name })
          .from(boardsTable)
          .where(
            and(
              eq(boardsTable.teamId, ctx.teamId),
              inArray(boardsTable.id, boardIds),
              isNull(boardsTable.archivedAt),
            ),
          )
      : Promise.resolve([]),
    entityIds.length > 0
      ? ctx.db
          .select({ id: entities.id, name: entities.canonicalName })
          .from(entities)
          .where(
            and(
              eq(entities.teamId, ctx.teamId),
              inArray(entities.id, entityIds),
              isNull(entities.archivedAt),
              isNull(entities.mergedIntoId),
            ),
          )
      : Promise.resolve([]),
    boardIds.length > 0 && membershipLaneIds.length > 0
      ? ctx.db
          .select({
            boardId: boardLanes.boardId,
            laneId: boardLanes.id,
            laneName: boardLanes.name,
          })
          .from(boardLanes)
          .where(
            and(
              eq(boardLanes.teamId, ctx.teamId),
              inArray(boardLanes.boardId, boardIds),
              inArray(boardLanes.id, membershipLaneIds),
              isNull(boardLanes.archivedAt),
            ),
          )
      : Promise.resolve([]),
  ]);

  return {
    boardNamesById: new Map(boardRows.map((row) => [row.id, row.name])),
    entityNamesById: new Map(entityRows.map((row) => [row.id, row.name])),
    itemLaneNamesByRef: new Map(
      itemLaneRows.map((row) => [boardLaneRefKey(row.boardItemId, row.laneId), row.laneName]),
    ),
    membershipLaneNamesByRef: new Map(
      membershipLaneRows.map((row) => [
        boardMembershipLaneRefKey(row.boardId, row.laneId),
        row.laneName,
      ]),
    ),
  };
}

export async function approvalEntityNamesForPayloads(
  ctx: SuggestionContext,
  payloads: readonly Record<string, unknown>[],
): Promise<ReadonlyMap<string, string>> {
  const entityIds = [
    ...new Set(
      payloads.flatMap((payload) => {
        const directIds = ['parentObjectId', 'fromEntityId', 'toEntityId'].flatMap((key) =>
          typeof payload[key] === 'string' && UUID_RE.test(payload[key]) ? [payload[key]] : [],
        );
        const linkedIds = Array.isArray(payload.linkedEntityIds)
          ? payload.linkedEntityIds.filter(
              (value): value is string => typeof value === 'string' && UUID_RE.test(value),
            )
          : [];
        return [...directIds, ...linkedIds];
      }),
    ),
  ];
  if (entityIds.length === 0) return new Map();

  const rows = await ctx.db
    .select({ id: entities.id, name: entities.canonicalName })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        inArray(entities.id, entityIds),
        isNull(entities.mergedIntoId),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.name]));
}

export function resolveApprovalEntityLabels(
  payload: Record<string, unknown>,
  entityNamesById: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const normalized = { ...payload };
  delete normalized.fromDisplayName;
  delete normalized.toDisplayName;
  delete normalized.linkedEntityNames;
  for (const [idKey, nameKey] of [
    ['fromEntityId', 'fromDisplayName'],
    ['toEntityId', 'toDisplayName'],
  ] as const) {
    if (typeof normalized[idKey] === 'string' && UUID_RE.test(normalized[idKey])) {
      normalized[nameKey] = entityNamesById.get(normalized[idKey]) ?? 'Unavailable workspace item';
    }
  }
  if (Array.isArray(normalized.linkedEntityIds)) {
    normalized.linkedEntityNames = normalized.linkedEntityIds.map((entityId) =>
      typeof entityId === 'string' && UUID_RE.test(entityId)
        ? (entityNamesById.get(entityId) ?? 'Unavailable workspace item')
        : 'Unavailable workspace item',
    );
  }
  return normalized;
}

function stripApprovalEntityLabels(payload: Record<string, unknown>): Record<string, unknown> {
  const normalized = { ...payload };
  delete normalized.fromDisplayName;
  delete normalized.toDisplayName;
  delete normalized.linkedEntityNames;
  if (typeof normalized.parentObjectId === 'string' && UUID_RE.test(normalized.parentObjectId)) {
    delete normalized.parentName;
  }
  return normalized;
}

export function resolveParentObjectRef(
  payload: Record<string, unknown>,
  parentNamesById: ReadonlyMap<string, string>,
): Record<string, unknown> {
  const normalized = { ...payload };
  delete normalized.parentName;
  if (typeof normalized.parentObjectId === 'string' && UUID_RE.test(normalized.parentObjectId)) {
    normalized.parentName =
      parentNamesById.get(normalized.parentObjectId) ?? 'Unavailable workspace item';
  }
  return normalized;
}

export async function resolveBoardItemRefs(
  ctx: SuggestionContext,
  payload: Record<string, unknown>,
  options: {
    includeLabels?: boolean;
    requireUnique: boolean;
    labels?: BoardPayloadLabels;
  },
): Promise<Record<string, unknown>> {
  const normalized = { ...payload };
  if (
    typeof normalized.boardId === 'string' &&
    UUID_RE.test(normalized.boardId) &&
    typeof normalized.entityId === 'string' &&
    UUID_RE.test(normalized.entityId)
  ) {
    if (options.includeLabels && options.labels) {
      normalized.boardName =
        options.labels.boardNamesById.get(normalized.boardId) ?? 'Unavailable board';
      normalized.entityName =
        options.labels.entityNamesById.get(normalized.entityId) ?? 'Unavailable workspace item';
      normalized.laneName =
        typeof normalized.laneId === 'string' && UUID_RE.test(normalized.laneId)
          ? (options.labels.membershipLaneNamesByRef.get(
              boardMembershipLaneRefKey(normalized.boardId, normalized.laneId),
            ) ?? 'Unavailable lane')
          : 'No lane';
    } else {
      delete normalized.boardName;
      delete normalized.entityName;
      delete normalized.laneName;
    }
    return normalized;
  }
  if (
    normalized.field === 'laneId' &&
    typeof normalized.newValue === 'string' &&
    UUID_RE.test(normalized.newValue)
  ) {
    if (!options.includeLabels) {
      delete normalized.laneName;
      return normalized;
    }
    const label = options.labels
      ? typeof normalized.boardItemId === 'string'
        ? (options.labels.itemLaneNamesByRef.get(
            boardLaneRefKey(normalized.boardItemId, normalized.newValue),
          ) ?? null)
        : null
      : await boardLaneLabel(ctx, normalized.boardItemId, normalized.newValue);
    normalized.laneName = label ?? 'Unavailable lane';
    return normalized;
  }
  if (normalized.field !== 'responsibleUserId') return normalized;
  if (typeof normalized.newValue === 'string' && UUID_RE.test(normalized.newValue)) {
    if (options.includeLabels) {
      normalized.responsibleName =
        (await teamMemberLabel(ctx, normalized.newValue)) ?? 'Unavailable team member';
    } else {
      delete normalized.responsibleName;
    }
    return normalized;
  }
  if (
    (normalized.newValue === null ||
      normalized.newValue === undefined ||
      normalized.newValue === '') &&
    normalized.responsibleName === undefined
  ) {
    return normalized;
  }

  const ref =
    typeof normalized.responsibleName === 'string'
      ? normalized.responsibleName
      : typeof normalized.newValue === 'string'
        ? normalized.newValue
        : null;
  if (!ref) return normalized;
  const resolved = await resolveTeamMemberRef(ctx, ref);
  if (resolved) {
    normalized.newValue = resolved;
    if (options.includeLabels) {
      normalized.responsibleName =
        (await teamMemberLabel(ctx, resolved)) ?? 'Unavailable team member';
    } else {
      delete normalized.responsibleName;
    }
    return normalized;
  }
  if (options.requireUnique) {
    throw new Error('Responsible team member was not uniquely matched');
  }
  return normalized;
}

export async function normalizeSuggestionItemForStorage(
  ctx: SuggestionContext,
  item: SuggestionItemInput,
  objectTypeByTargetId: ReadonlyMap<string, ObjectType>,
): Promise<SuggestionItemInput> {
  const proposedPayload = normalizeSuggestionSourceEventPayload(
    stripApprovalEntityLabels(
      await resolveBoardItemRefs(
        ctx,
        await resolvePayloadMemberRefs(
          ctx,
          normalizeLifecyclePayload({
            operation: item.operation,
            targetKind: item.targetKind,
            title: item.title,
            proposedPayload: item.proposedPayload,
            objectType:
              item.targetKind === 'object' && item.operation !== 'create'
                ? (objectTypeByTargetId.get(item.targetId ?? '') ?? null)
                : null,
          }),
        ),
        { requireUnique: false },
      ),
    ),
  );
  return { ...item, proposedPayload };
}

export async function resolveCurrentObjectId(
  ctx: SuggestionContext,
  entityId: string,
): Promise<string | null> {
  if (!UUID_RE.test(entityId)) return null;
  const seen = new Set<string>();
  let currentId = entityId;
  for (;;) {
    if (seen.has(currentId)) return null;
    seen.add(currentId);
    const rows = await ctx.db
      .select({ id: entities.id, mergedIntoId: entities.mergedIntoId })
      .from(entities)
      .where(and(eq(entities.id, currentId), eq(entities.teamId, ctx.teamId)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    if (!row.mergedIntoId) return row.id;
    currentId = row.mergedIntoId;
  }
}

export async function resolveCurrentObjectIds(
  ctx: SuggestionContext,
  entityIds: string[],
): Promise<string[]> {
  const resolved: string[] = [];
  for (const entityId of entityIds) {
    const currentId = await resolveCurrentObjectId(ctx, entityId);
    if (currentId && !resolved.includes(currentId)) resolved.push(currentId);
  }
  return resolved;
}

export async function objectTypeForTarget(
  ctx: SuggestionContext,
  targetId: string | null,
): Promise<ObjectType | null> {
  if (!targetId) return null;
  const [row] = await ctx.db
    .select({ type: entities.type })
    .from(entities)
    .where(and(eq(entities.teamId, ctx.teamId), eq(entities.id, targetId)))
    .limit(1);
  return row?.type ?? null;
}

export async function objectTypesForItems(
  ctx: SuggestionContext,
  items: readonly SuggestionItemInput[],
): Promise<Map<string, ObjectType>> {
  const ids = [
    ...new Set(
      items
        .filter((item) => item.targetKind === 'object' && item.operation !== 'create')
        .map((item) => item.targetId)
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  if (ids.length === 0) return new Map();
  const rows = await ctx.db
    .select({ id: entities.id, type: entities.type })
    .from(entities)
    .where(and(eq(entities.teamId, ctx.teamId), inArray(entities.id, ids)));
  return new Map(rows.map((row) => [row.id, row.type]));
}
