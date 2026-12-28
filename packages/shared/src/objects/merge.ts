import { randomUUID } from 'node:crypto';

import {
  boardImportLinks,
  boardImportRules,
  boardItemChanges,
  boardItems,
  boards,
  calendarEventEntities,
  chatSessions,
  entities,
  entityRelationships,
  factEntities,
  handoffSnapshots,
  facts as factsTable,
  notifications,
  objectChanges,
  objectIdentityFacets,
  objectNoteMentions,
  objectNotes,
  objectViews,
  rawEvents,
  userPins,
  type Db,
} from '@timeline/db';
import { and, asc, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';

import { transferObjectClusters } from '#src/artifacts/cluster-store.js';
import {
  dispatchDueDateCalendarEffects,
  mergeDueDateCalendarSyncResults,
  syncBoardItemDueDateCalendarEvent,
  tombstoneObjectDueDateCalendarEventsForEntities,
  type DueDateCalendarSyncResult,
} from '#src/calendar/due-dates.js';
import { UUID_RE } from '#src/identifiers.js';
import { lockBoardImports } from '#src/integrations/import-sources.js';
import { remapIntegrationSelectionObjectLinks } from '#src/integrations/selection-links.js';
import { toObjectRow } from '#src/objects/row.js';
import { fireAndForgetObjectSummaryRefresh } from '#src/objects/summaries.js';
import type { ObjectRow, ObjectType, UpdateActor } from '#src/objects/types.js';
import {
  embedLog,
  systemDirectWriteSourceMetadata,
  reconcileObjectAuditLinks,
  fireAndForgetEmbed,
  runOrDeferPostCommit,
  normalizeSystemRawEventEvidence,
  emitObjectDirectWriteOutput,
  canonicalRelationshipEndpoints,
} from '#src/objects/write-support.js';
import { deleteSourcePoints } from '#src/qdrant/source-points.js';
import * as embedQueue from '#src/queue/queues.js';
import {
  invalidateLinkedTaskCategoriesForProject,
  enqueueProjectTaskCategoryInvalidation,
} from '#src/task-categories/state.js';
import type { TeamScopeCore } from '#src/team-scope-core.js';
import { rawEventVisibleToUser } from '#src/visibility.js';

const MERGE_COMPATIBLE_TYPES: readonly ObjectType[] = [
  'person',
  'company',
  'project',
  'topic',
  'deal',
  'vendor',
  'incident',
  'document',
  'decision',
  'hiring_loop',
  'other',
];

function canMergeTypes(rows: Pick<ObjectRow, 'type'>[]): boolean {
  if (rows.some((row) => row.type === 'task' || row.type === 'follow_up')) return false;
  if (rows.some((row) => !MERGE_COMPATIBLE_TYPES.includes(row.type))) return false;
  const types = new Set(rows.map((row) => row.type));
  if (types.size <= 1) return true;
  return types.size === 2 && types.has('company') && types.has('vendor');
}

function mergeAliases(survivor: ObjectRow, losers: ObjectRow[]): string[] {
  const seen = new Set<string>();
  const aliases: string[] = [];
  const push = (value: string) => {
    const trimmed = value.trim();
    if (!trimmed) return;
    const key = trimmed.toLowerCase();
    if (key === survivor.canonicalName.toLowerCase() || seen.has(key)) return;
    seen.add(key);
    aliases.push(trimmed);
  };
  for (const alias of survivor.aliases) push(alias);
  for (const loser of losers) {
    push(loser.canonicalName);
    for (const alias of loser.aliases) push(alias);
  }
  return aliases;
}

export interface ObjectMergePreview {
  objects: ObjectRow[];
  survivorId: string;
  aliasesToAdd: string[];
  factSamplesByObjectId: Record<
    string,
    {
      id: string;
      statement: string;
      confidence: number;
      rawEventId: string;
      extractedAt: Date;
    }[]
  >;
  counts: {
    facts: number;
    notes: number;
    relationships: number;
    openTasks: number;
  };
  countsBySurvivorId: Record<string, ObjectMergePreview['counts']>;
}

async function deleteMergedObjectEmbeddingPoints(teamId: string, entityId: string): Promise<void> {
  try {
    await deleteSourcePoints(teamId, [
      { scope: 'object', sourceId: entityId },
      { scope: 'entity', sourceId: entityId },
    ]);
  } catch (err) {
    embedLog.error({ err, teamId, entityId }, 'failed to delete merged object embed points');
  }
}

export async function getMergedObjectTarget(
  db: Db,
  scope: TeamScopeCore,
  entityId: string,
): Promise<{ id: string; canonicalName: string } | null> {
  await scope.requireMembership();
  if (!UUID_RE.test(entityId)) return null;
  const seen = new Set<string>();
  let currentId = entityId;
  let foundMerge = false;

  for (;;) {
    if (seen.has(currentId)) return null;
    seen.add(currentId);

    const rows = await db
      .select({
        id: entities.id,
        canonicalName: entities.canonicalName,
        mergedIntoId: entities.mergedIntoId,
      })
      .from(entities)
      .where(and(eq(entities.id, currentId), eq(entities.teamId, scope.teamId)))
      .limit(1);
    const row = rows[0];
    if (!row) return null;
    if (!row.mergedIntoId) {
      return foundMerge ? { id: row.id, canonicalName: row.canonicalName } : null;
    }

    foundMerge = true;
    currentId = row.mergedIntoId;
  }
}

async function resolveCurrentObjectIds(
  db: Db,
  scope: TeamScopeCore,
  entityIds: string[],
): Promise<string[]> {
  const resolved: string[] = [];
  for (const entityId of entityIds) {
    if (!UUID_RE.test(entityId)) continue;
    const target = await getMergedObjectTarget(db, scope, entityId);
    const currentId = target?.id ?? entityId;
    if (!resolved.includes(currentId)) resolved.push(currentId);
  }
  return resolved;
}

export async function getObjectMergePreview(
  db: Db,
  scope: TeamScopeCore,
  entityIds: string[],
  survivorId?: string,
): Promise<ObjectMergePreview> {
  await scope.requireMembership();
  const ids = await resolveCurrentObjectIds(db, scope, entityIds);
  const resolvedSurvivorId = survivorId
    ? ((await getMergedObjectTarget(db, scope, survivorId))?.id ?? survivorId)
    : undefined;
  if (ids.length < 2) throw new Error('Select at least two objects to merge');
  if (ids.length > 10) throw new Error('Merge at most 10 objects at once');

  const rows = await db
    .select()
    .from(entities)
    .where(
      and(
        eq(entities.teamId, scope.teamId),
        inArray(entities.id, ids),
        isNull(entities.mergedIntoId),
      ),
    );
  if (rows.length !== ids.length) throw new Error('One or more objects no longer exists');
  const objects = rows
    .map(toObjectRow)
    .sort((a, b) => a.canonicalName.localeCompare(b.canonicalName));
  if (!canMergeTypes(objects)) {
    throw new Error('Only same-type objects can be merged, except company/vendor cleanup');
  }

  const survivor = objects.find((row) => row.id === resolvedSurvivorId) ?? objects[0];
  if (!survivor) throw new Error('Survivor object not found');
  const losers = objects.filter((row) => row.id !== survivor.id);

  async function getFactSamples(
    objectIds: string[],
  ): Promise<ObjectMergePreview['factSamplesByObjectId']> {
    const rankedFacts = db
      .select({
        entityId: factEntities.entityId,
        id: factsTable.id,
        statement: factsTable.statement,
        confidence: factsTable.confidence,
        rawEventId: factsTable.rawEventId,
        extractedAt: factsTable.extractedAt,
        rank: sql<number>`row_number() over (partition by ${factEntities.entityId} order by ${factsTable.extractedAt} desc, ${factsTable.id} desc)`.as(
          'fact_sample_rank',
        ),
      })
      .from(factEntities)
      .innerJoin(factsTable, eq(factsTable.id, factEntities.factId))
      .innerJoin(rawEvents, eq(rawEvents.id, factsTable.rawEventId))
      .where(
        and(
          inArray(factEntities.entityId, objectIds),
          eq(factsTable.teamId, scope.teamId),
          eq(rawEvents.teamId, scope.teamId),
          rawEventVisibleToUser(scope.userId),
        ),
      )
      .as('ranked_object_facts');

    const rows = await db
      .select({
        entityId: rankedFacts.entityId,
        id: rankedFacts.id,
        statement: rankedFacts.statement,
        confidence: rankedFacts.confidence,
        rawEventId: rankedFacts.rawEventId,
        extractedAt: rankedFacts.extractedAt,
      })
      .from(rankedFacts)
      .where(sql`${rankedFacts.rank} <= 6`)
      .orderBy(rankedFacts.entityId, rankedFacts.rank);

    const samplesByObjectId: ObjectMergePreview['factSamplesByObjectId'] = Object.fromEntries(
      objectIds.map((id) => [id, []]),
    );
    for (const row of rows) {
      samplesByObjectId[row.entityId]?.push({
        id: row.id,
        statement: row.statement,
        confidence: row.confidence,
        rawEventId: row.rawEventId,
        extractedAt: row.extractedAt,
      });
    }
    return samplesByObjectId;
  }

  async function countMergeImpact(mergeIds: string[]): Promise<ObjectMergePreview['counts']> {
    const [factCountRows, noteCountRows, relCountRows, taskCountRows] = await Promise.all([
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(factEntities)
        .where(inArray(factEntities.entityId, mergeIds)),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(objectNotes)
        .where(
          and(
            eq(objectNotes.teamId, scope.teamId),
            inArray(objectNotes.entityId, mergeIds),
            isNull(objectNotes.deletedAt),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(entityRelationships)
        .where(
          and(
            eq(entityRelationships.teamId, scope.teamId),
            or(
              inArray(entityRelationships.fromEntityId, mergeIds),
              inArray(entityRelationships.toEntityId, mergeIds),
            ),
          ),
        ),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(entityRelationships)
        .innerJoin(entities, eq(entities.id, entityRelationships.fromEntityId))
        .where(
          and(
            eq(entityRelationships.teamId, scope.teamId),
            inArray(entityRelationships.toEntityId, mergeIds),
            eq(entityRelationships.kind, 'child'),
            eq(entities.teamId, scope.teamId),
            eq(entities.type, 'task'),
            isNull(entities.archivedAt),
            isNull(entities.mergedIntoId),
            ne(entities.status, 'done'),
            ne(entities.status, 'cancelled'),
          ),
        ),
    ]);
    return {
      facts: factCountRows[0]?.count ?? 0,
      notes: noteCountRows[0]?.count ?? 0,
      relationships: relCountRows[0]?.count ?? 0,
      openTasks: taskCountRows[0]?.count ?? 0,
    };
  }

  const mergeCounts = await countMergeImpact(ids);
  const countEntries = objects.map((object) => [object.id, mergeCounts] as const);
  const countsBySurvivorId = Object.fromEntries(countEntries);
  const counts = countsBySurvivorId[survivor.id] ?? {
    facts: 0,
    notes: 0,
    relationships: 0,
    openTasks: 0,
  };
  const factSamplesByObjectId = await getFactSamples(ids);

  return {
    objects,
    survivorId: survivor.id,
    aliasesToAdd: mergeAliases(survivor, losers).filter(
      (alias) =>
        !survivor.aliases.some((existing) => existing.toLowerCase() === alias.toLowerCase()),
    ),
    factSamplesByObjectId,
    counts,
    countsBySurvivorId,
  };
}

export async function mergeObjects(
  db: Db,
  scope: TeamScopeCore,
  input: { survivorId: string; mergedIds: string[]; actor: UpdateActor },
): Promise<{ survivor: ObjectRow; mergedIds: string[] }> {
  await scope.requireMembership();
  const requestedMergedIds = Array.from(new Set(input.mergedIds)).filter(
    (id) => id !== input.survivorId,
  );
  const ids = [input.survivorId, ...requestedMergedIds];
  if (!ids.every((id) => UUID_RE.test(id))) throw new Error('Invalid entity id');
  if (ids.length < 2) throw new Error('Select at least two objects to merge');
  if (ids.length > 10) throw new Error('Merge at most 10 objects at once');

  const result = await db.transaction(async (tx) => {
    await lockBoardImports(tx, scope.teamId);
    const rows = await tx
      .select()
      .from(entities)
      .where(and(eq(entities.teamId, scope.teamId), inArray(entities.id, ids)))
      .orderBy(asc(entities.id))
      .for('update');
    if (rows.length !== ids.length) throw new Error('One or more objects no longer exists');
    if (rows.some((row) => row.mergedIntoId))
      throw new Error('Merged objects cannot be merged again');

    const objects = rows.map(toObjectRow);
    if (!canMergeTypes(objects)) {
      throw new Error('Only same-type objects can be merged, except company/vendor cleanup');
    }
    const survivor = objects.find((row) => row.id === input.survivorId);
    if (!survivor) throw new Error('Survivor object not found');
    const objectsById = new Map(objects.map((row) => [row.id, row]));
    const losers = requestedMergedIds
      .map((id) => objectsById.get(id))
      .filter((row): row is ObjectRow => row !== undefined);
    const loserIds = losers.map((row) => row.id);
    const nextAliases = mergeAliases(survivor, losers);

    const syncLinks = await tx
      .select({
        entityId: boardImportLinks.entityId,
        itemId: boardImportLinks.itemId,
        state: boardImportLinks.state,
        field: boardImportLinks.field,
      })
      .from(boardImportLinks)
      .where(
        and(
          eq(boardImportLinks.teamId, scope.teamId),
          inArray(boardImportLinks.entityId, ids),
          inArray(boardImportLinks.state, ['active', 'paused']),
        ),
      );
    if (syncLinks.some((link) => objectsById.get(link.entityId)?.type !== survivor.type)) {
      throw new Error(
        'Choose a survivor of the synced object’s type or stop syncing before merging.',
      );
    }
    const ownedLanes = new Set(
      syncLinks.flatMap((link) =>
        link.state === 'active' && link.field === 'lane' && link.itemId ? [link.itemId] : [],
      ),
    );

    const relationships = await tx
      .select()
      .from(entityRelationships)
      .where(
        and(
          eq(entityRelationships.teamId, scope.teamId),
          or(
            inArray(entityRelationships.fromEntityId, loserIds),
            inArray(entityRelationships.toEntityId, loserIds),
          ),
        ),
      );
    for (const rel of relationships) {
      const rawNextFrom = loserIds.includes(rel.fromEntityId) ? survivor.id : rel.fromEntityId;
      const rawNextTo = loserIds.includes(rel.toEntityId) ? survivor.id : rel.toEntityId;
      const { fromEntityId: nextFrom, toEntityId: nextTo } = canonicalRelationshipEndpoints(
        rawNextFrom,
        rawNextTo,
        rel.kind,
      );
      if (nextFrom === nextTo) {
        await tx.delete(entityRelationships).where(eq(entityRelationships.id, rel.id));
        continue;
      }
      const existing = await tx
        .select({ id: entityRelationships.id })
        .from(entityRelationships)
        .where(
          and(
            eq(entityRelationships.teamId, scope.teamId),
            eq(entityRelationships.fromEntityId, nextFrom),
            eq(entityRelationships.toEntityId, nextTo),
            eq(entityRelationships.kind, rel.kind),
            ne(entityRelationships.id, rel.id),
          ),
        )
        .limit(1);
      if (existing[0]) {
        await tx.delete(entityRelationships).where(eq(entityRelationships.id, rel.id));
      } else {
        await tx
          .update(entityRelationships)
          .set({ fromEntityId: nextFrom, toEntityId: nextTo })
          .where(eq(entityRelationships.id, rel.id));
      }
    }

    // Two merged objects can share a fact, so copy with conflicts ignored before deleting.
    await tx.execute(sql`
      INSERT INTO ${factEntities} (fact_id, entity_id, role)
      SELECT fact_id, ${survivor.id}::uuid, role
      FROM ${factEntities}
      WHERE ${inArray(factEntities.entityId, loserIds)}
      ON CONFLICT DO NOTHING
    `);
    await tx.delete(factEntities).where(inArray(factEntities.entityId, loserIds));

    await tx
      .update(objectNotes)
      .set({ entityId: survivor.id })
      .where(and(eq(objectNotes.teamId, scope.teamId), inArray(objectNotes.entityId, loserIds)));
    await tx
      .update(objectNoteMentions)
      .set({ entityId: survivor.id })
      .where(
        and(
          eq(objectNoteMentions.teamId, scope.teamId),
          inArray(objectNoteMentions.entityId, loserIds),
        ),
      );
    await tx
      .update(objectChanges)
      .set({ entityId: survivor.id })
      .where(
        and(eq(objectChanges.teamId, scope.teamId), inArray(objectChanges.entityId, loserIds)),
      );
    await tx
      .update(notifications)
      .set({ entityId: survivor.id })
      .where(
        and(eq(notifications.teamId, scope.teamId), inArray(notifications.entityId, loserIds)),
      );
    await tx
      .update(chatSessions)
      .set({ pinnedEntityId: survivor.id })
      .where(
        and(eq(chatSessions.teamId, scope.teamId), inArray(chatSessions.pinnedEntityId, loserIds)),
      );
    await tx.execute(sql`
      INSERT INTO ${userPins} ("team_id", "user_id", "target_kind", "target_key", "sort_key", "created_at", "updated_at")
      SELECT
        "team_id",
        "user_id",
        'object',
        ${survivor.id},
        MIN("sort_key"),
        MIN("created_at"),
        MIN("updated_at")
      FROM ${userPins}
      WHERE "team_id" = ${scope.teamId}
        AND "target_kind" = 'object'
        AND "target_key" IN (${sql.join(
          loserIds.map((id) => sql`${id}`),
          sql`, `,
        )})
      GROUP BY "team_id", "user_id"
      ON CONFLICT ("team_id", "user_id", "target_kind", "target_key") DO UPDATE
      SET
        "sort_key" = LEAST(${userPins}."sort_key", EXCLUDED."sort_key"),
        "created_at" = LEAST(${userPins}."created_at", EXCLUDED."created_at"),
        "updated_at" = LEAST(${userPins}."updated_at", EXCLUDED."updated_at")
    `);
    await tx
      .delete(userPins)
      .where(
        and(
          eq(userPins.teamId, scope.teamId),
          eq(userPins.targetKind, 'object'),
          inArray(userPins.targetKey, loserIds),
        ),
      );
    await tx.execute(sql`
      INSERT INTO ${calendarEventEntities}
        (calendar_event_id, entity_id, team_id, relationship_type, created_at)
      SELECT calendar_event_id, ${survivor.id}::uuid, team_id, relationship_type, created_at
      FROM ${calendarEventEntities}
      WHERE team_id = ${scope.teamId}
        AND ${inArray(calendarEventEntities.entityId, loserIds)}
      ORDER BY created_at
      ON CONFLICT DO NOTHING
    `);
    await tx
      .delete(calendarEventEntities)
      .where(
        and(
          eq(calendarEventEntities.teamId, scope.teamId),
          inArray(calendarEventEntities.entityId, loserIds),
        ),
      );
    await transferObjectClusters(tx, {
      teamId: scope.teamId,
      fromObjectIds: loserIds,
      toObjectId: survivor.id,
    });

    const now = new Date();
    const dueDateCalendarSyncResults: DueDateCalendarSyncResult[] = [];
    const loserBoardItems = await tx
      .select({ item: boardItems, board: boards })
      .from(boardItems)
      .innerJoin(boards, eq(boardItems.boardId, boards.id))
      .where(and(eq(boardItems.teamId, scope.teamId), inArray(boardItems.entityId, loserIds)));
    for (const { item, board } of loserBoardItems) {
      if (item.archivedAt) {
        const updatedItem = { ...item, entityId: survivor.id, updatedAt: now };
        await tx
          .update(boardItems)
          .set({ entityId: updatedItem.entityId, updatedAt: updatedItem.updatedAt })
          .where(and(eq(boardItems.id, item.id), eq(boardItems.teamId, scope.teamId)));
        dueDateCalendarSyncResults.push(
          await syncBoardItemDueDateCalendarEvent(tx, updatedItem, survivor, board),
        );
        continue;
      }

      const duplicateActive = await tx
        .select({ id: boardItems.id })
        .from(boardItems)
        .where(
          and(
            eq(boardItems.teamId, scope.teamId),
            eq(boardItems.boardId, item.boardId),
            eq(boardItems.entityId, survivor.id),
            isNull(boardItems.archivedAt),
          ),
        )
        .limit(1);
      const keeper = duplicateActive[0];
      if (keeper) {
        if (ownedLanes.has(item.id)) {
          if (ownedLanes.has(keeper.id)) {
            throw new Error('Both cards have a synced lane. Stop syncing one before merging.');
          }
          await tx
            .update(boardItems)
            .set({ laneId: item.laneId, updatedAt: now })
            .where(and(eq(boardItems.teamId, scope.teamId), eq(boardItems.id, keeper.id)));
          ownedLanes.add(keeper.id);
        }
        await tx
          .update(boardImportLinks)
          .set({ itemId: keeper.id })
          .where(
            and(eq(boardImportLinks.teamId, scope.teamId), eq(boardImportLinks.itemId, item.id)),
          );
        const updatedItem = { ...item, entityId: survivor.id, archivedAt: now, updatedAt: now };
        await tx
          .update(boardItems)
          .set({
            entityId: updatedItem.entityId,
            archivedAt: updatedItem.archivedAt,
            updatedAt: updatedItem.updatedAt,
          })
          .where(and(eq(boardItems.id, item.id), eq(boardItems.teamId, scope.teamId)));
        dueDateCalendarSyncResults.push(
          await syncBoardItemDueDateCalendarEvent(tx, updatedItem, survivor, board),
        );
      } else {
        const updatedItem = { ...item, entityId: survivor.id, updatedAt: now };
        await tx
          .update(boardItems)
          .set({ entityId: updatedItem.entityId, updatedAt: updatedItem.updatedAt })
          .where(and(eq(boardItems.id, item.id), eq(boardItems.teamId, scope.teamId)));
        dueDateCalendarSyncResults.push(
          await syncBoardItemDueDateCalendarEvent(tx, updatedItem, survivor, board),
        );
      }
    }
    await tx
      .update(boardImportLinks)
      .set({ entityId: survivor.id })
      .where(
        and(
          eq(boardImportLinks.teamId, scope.teamId),
          inArray(boardImportLinks.entityId, loserIds),
        ),
      );
    if (survivor.type === 'project') {
      await tx
        .update(handoffSnapshots)
        .set({ projectId: survivor.id })
        .where(
          and(
            eq(handoffSnapshots.teamId, scope.teamId),
            inArray(handoffSnapshots.projectId, loserIds),
          ),
        );
      await tx
        .update(boardImportRules)
        .set({ projectId: survivor.id })
        .where(
          and(
            eq(boardImportRules.teamId, scope.teamId),
            inArray(boardImportRules.projectId, loserIds),
          ),
        );
    }
    await tx
      .update(boardItemChanges)
      .set({ entityId: survivor.id })
      .where(
        and(
          eq(boardItemChanges.teamId, scope.teamId),
          inArray(boardItemChanges.entityId, loserIds),
        ),
      );

    const views = await tx
      .select()
      .from(objectViews)
      .where(and(eq(objectViews.teamId, scope.teamId), inArray(objectViews.entityId, loserIds)));
    for (const view of views) {
      const existing = await tx
        .select()
        .from(objectViews)
        .where(
          and(
            eq(objectViews.teamId, scope.teamId),
            eq(objectViews.userId, view.userId),
            eq(objectViews.entityId, survivor.id),
          ),
        )
        .limit(1);
      if (existing[0]) {
        const lastVisitedAt =
          existing[0].lastVisitedAt.getTime() > view.lastVisitedAt.getTime()
            ? existing[0].lastVisitedAt
            : view.lastVisitedAt;
        await tx
          .update(objectViews)
          .set({ lastVisitedAt })
          .where(
            and(
              eq(objectViews.teamId, scope.teamId),
              eq(objectViews.userId, view.userId),
              eq(objectViews.entityId, survivor.id),
            ),
          );
        await tx
          .delete(objectViews)
          .where(
            and(
              eq(objectViews.teamId, scope.teamId),
              eq(objectViews.userId, view.userId),
              eq(objectViews.entityId, view.entityId),
            ),
          );
      } else {
        await tx
          .update(objectViews)
          .set({ entityId: survivor.id })
          .where(
            and(
              eq(objectViews.teamId, scope.teamId),
              eq(objectViews.userId, view.userId),
              eq(objectViews.entityId, view.entityId),
            ),
          );
      }
    }

    const facets = await tx
      .select()
      .from(objectIdentityFacets)
      .where(
        and(
          eq(objectIdentityFacets.teamId, scope.teamId),
          inArray(objectIdentityFacets.entityId, loserIds),
        ),
      );
    for (const facet of facets) {
      const duplicateConditions = [
        and(
          eq(objectIdentityFacets.status, 'approved'),
          eq(objectIdentityFacets.kind, facet.kind),
          eq(objectIdentityFacets.normalizedValue, facet.normalizedValue),
        ),
      ];
      if (facet.externalId) {
        duplicateConditions.push(
          and(
            eq(objectIdentityFacets.status, 'approved'),
            eq(objectIdentityFacets.kind, facet.kind),
            facet.provider
              ? eq(objectIdentityFacets.provider, facet.provider)
              : isNull(objectIdentityFacets.provider),
            eq(objectIdentityFacets.externalId, facet.externalId),
          ),
        );
      }
      if (facet.kind === 'timeline_user' && facet.linkedUserId) {
        duplicateConditions.push(
          and(
            eq(objectIdentityFacets.status, 'approved'),
            eq(objectIdentityFacets.kind, 'timeline_user'),
            eq(objectIdentityFacets.linkedUserId, facet.linkedUserId),
          ),
        );
      }
      const duplicate = await tx
        .select({ id: objectIdentityFacets.id })
        .from(objectIdentityFacets)
        .where(
          and(
            eq(objectIdentityFacets.teamId, scope.teamId),
            eq(objectIdentityFacets.entityId, survivor.id),
            or(...duplicateConditions),
          ),
        )
        .limit(1);
      if (duplicate[0]) {
        await tx
          .update(objectIdentityFacets)
          .set({ status: 'archived', archivedAt: new Date(), updatedAt: new Date() })
          .where(eq(objectIdentityFacets.id, facet.id));
      } else {
        await tx
          .update(objectIdentityFacets)
          .set({ entityId: survivor.id, updatedAt: new Date() })
          .where(eq(objectIdentityFacets.id, facet.id));
      }
    }

    const rawEventId = randomUUID();
    const eventText = `Merged ${losers.map((row) => row.canonicalName).join(', ')} into ${survivor.canonicalName}`;
    const eventInsert = await tx
      .insert(rawEvents)
      .values({
        id: rawEventId,
        teamId: scope.teamId,
        authorUserId: input.actor.kind === 'user' ? input.actor.userId : null,
        source: 'system',
        contentText: eventText,
        occurredAt: new Date(),
        visibility: 'team',
        sourceMetadata: systemDirectWriteSourceMetadata({
          rawEventId,
          kind: 'object_merge',
          metadata: {
            entity_id: survivor.id,
            merged_entity_ids: loserIds,
            actor_kind: input.actor.kind,
          },
          snapshot: {
            entity_id: survivor.id,
            object_type: survivor.type,
            canonical_name: survivor.canonicalName,
            merged_entity_ids: loserIds,
            merged_objects: losers.map((loser) => ({
              id: loser.id,
              canonicalName: loser.canonicalName,
              type: loser.type,
            })),
            aliases: nextAliases,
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

    await remapIntegrationSelectionObjectLinks(tx as unknown as Db, {
      teamId: scope.teamId,
      fromObjectIds: loserIds,
      toObjectId: survivor.id,
    });

    await tx
      .update(entities)
      .set({ aliases: nextAliases, updatedAt: new Date() })
      .where(eq(entities.id, survivor.id));
    await tx
      .update(entities)
      .set({ mergedIntoId: survivor.id, updatedAt: new Date() })
      .where(and(eq(entities.teamId, scope.teamId), inArray(entities.id, loserIds)));
    dueDateCalendarSyncResults.push(
      await tombstoneObjectDueDateCalendarEventsForEntities(tx, {
        teamId: scope.teamId,
        entityIds: loserIds,
      }),
    );

    await tx.insert(objectChanges).values([
      {
        teamId: scope.teamId,
        entityId: survivor.id,
        actorUserId: input.actor.userId,
        actorKind: input.actor.kind,
        status: 'applied',
        field: '__merge__',
        previousValue: null,
        newValue: {
          survivor_id: survivor.id,
          merged_entity_ids: loserIds,
          aliases: nextAliases,
        },
        sourceEventId: null,
      },
      ...losers.map((loser) => ({
        teamId: scope.teamId,
        entityId: survivor.id,
        actorUserId: input.actor.userId,
        actorKind: input.actor.kind,
        status: 'applied' as const,
        field: '__merged_from__',
        previousValue: { id: loser.id, canonicalName: loser.canonicalName, type: loser.type },
        newValue: { mergedIntoId: survivor.id },
        sourceEventId: null,
      })),
    ]);
    await emitObjectDirectWriteOutput({
      db: tx,
      teamId: scope.teamId,
      userId: scope.userId,
      entityId: survivor.id,
      objectType: survivor.type,
      canonicalName: survivor.canonicalName,
      actor: input.actor,
      sourceEventId,
      operation: 'merge',
      systemEventKind: 'object_merge',
      merge: {
        mergedEntityIds: loserIds,
        mergedObjects: losers.map((loser) => ({
          id: loser.id,
          canonicalName: loser.canonicalName,
          type: loser.type,
        })),
        aliases: nextAliases,
      },
    });

    const linkedTaskCategoryInvalidation =
      survivor.type === 'project'
        ? await invalidateLinkedTaskCategoriesForProject(tx, scope.teamId, survivor)
        : { jobs: [], fanout: null };

    const updatedRows = await tx
      .select()
      .from(entities)
      .where(eq(entities.id, survivor.id))
      .limit(1);
    const updated = updatedRows[0];
    if (!updated) throw new Error('Merge failed');
    return {
      survivor: toObjectRow(updated),
      mergedIds: loserIds,
      dueDateCalendarSync: mergeDueDateCalendarSyncResults(dueDateCalendarSyncResults),
      linkedTaskCategoryJobs: linkedTaskCategoryInvalidation.jobs,
      linkedTaskCategoryFanout: linkedTaskCategoryInvalidation.fanout,
    };
  });

  runOrDeferPostCommit(scope, () => {
    fireAndForgetEmbed(
      () => dispatchDueDateCalendarEffects({ teamId: scope.teamId }, result.dueDateCalendarSync),
      { teamId: scope.teamId, op: 'mergeObjectsDueDateCalendar' },
    );
    fireAndForgetEmbed(() => embedQueue.enqueueObjectEmbedJob(scope.teamId, result.survivor.id), {
      teamId: scope.teamId,
      objectId: result.survivor.id,
      op: 'mergeObjects',
    });
    fireAndForgetEmbed(() => embedQueue.enqueueEntityEmbedJob(scope.teamId, result.survivor.id), {
      teamId: scope.teamId,
      entityId: result.survivor.id,
      op: 'mergeObjects',
    });
    void fireAndForgetObjectSummaryRefresh(scope.postCommitDb ?? db, scope, result.survivor.id, {
      teamId: scope.teamId,
      objectId: result.survivor.id,
      op: 'mergeObjects',
    });
    for (const mergedId of result.mergedIds) {
      fireAndForgetEmbed(() => deleteMergedObjectEmbeddingPoints(scope.teamId, mergedId), {
        teamId: scope.teamId,
        entityId: mergedId,
        op: 'mergeObjects:deleteMergedEmbeddings',
      });
    }
    enqueueProjectTaskCategoryInvalidation(
      scope.teamId,
      { jobs: result.linkedTaskCategoryJobs, fanout: result.linkedTaskCategoryFanout },
      'mergeObjects',
    );
  });
  return result;
}
