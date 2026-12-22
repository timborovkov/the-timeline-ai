import {
  type agentSuggestionItems,
  boardItems,
  boards as boardsTable,
  calendarEvents,
  entities,
  rawEvents,
} from '@timeline/db';
import { and, asc, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import {
  calendarEventMutationLockKey,
  calendarEventMutationTargetId,
  type CalendarRecurrenceEditMode,
} from '#src/calendar/locking.js';
import { UUID_RE } from '#src/identifiers.js';
import { recordFromUnknown } from '#src/objects/row.js';
import type { DbOrTx, SuggestionContext } from '#src/suggestions/context.js';
import { boardItemUpdatePayload, boardMembershipPayload } from '#src/suggestions/kinds/board.js';
import { objectRelationshipPayload } from '#src/suggestions/kinds/memory.js';
import { objectMergePayload } from '#src/suggestions/kinds/object.js';
import {
  acceptedRelationshipEndpoint,
  findRelationshipEndpointsByName,
} from '#src/suggestions/relationship-endpoints.js';

export async function lockCalendarAcceptanceTargets(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  evidenceRawEventIds: string[],
): Promise<void> {
  if (ctx.acceptance.kind !== 'transaction') return;

  const targetIsCalendar =
    item.targetKind === 'calendar_event' && item.targetId !== null && UUID_RE.test(item.targetId);
  const targetHasDueDateMirrors =
    item.operation !== 'create' &&
    (item.targetKind === 'object' || item.targetKind === 'task') &&
    item.targetId !== null &&
    UUID_RE.test(item.targetId);
  const calendarEventIds = new Set<string>();
  if (targetIsCalendar && item.targetId) calendarEventIds.add(item.targetId);

  if (targetHasDueDateMirrors && item.targetId) {
    const dueDateMirrors = await ctx.db
      .select({ id: calendarEvents.id })
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.teamId, ctx.teamId),
          sql`${calendarEvents.metadata} ->> 'kind' = 'due_date'`,
          sql`${calendarEvents.metadata} ->> 'source' IN ('object', 'board_item')`,
          sql`${calendarEvents.metadata} ->> 'entity_id' = ${item.targetId}`,
        ),
      );
    for (const mirror of dueDateMirrors) calendarEventIds.add(mirror.id);
  }

  if (evidenceRawEventIds.length > 0) {
    const calendarEvidence = await ctx.db
      .select({ sourceMetadata: rawEvents.sourceMetadata })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, ctx.teamId),
          eq(rawEvents.source, 'calendar'),
          inArray(rawEvents.id, evidenceRawEventIds),
        ),
      );
    for (const evidence of calendarEvidence) {
      const calendarEventId = recordFromUnknown(evidence.sourceMetadata).calendar_event_id;
      if (typeof calendarEventId === 'string' && UUID_RE.test(calendarEventId)) {
        calendarEventIds.add(calendarEventId);
      }
    }
  }

  if (calendarEventIds.size === 0) return;
  const calendarRows = await ctx.db
    .select({ id: calendarEvents.id, recurringParentId: calendarEvents.recurringParentId })
    .from(calendarEvents)
    .where(
      and(eq(calendarEvents.teamId, ctx.teamId), inArray(calendarEvents.id, [...calendarEventIds])),
    );
  const calendarRowsById = new Map(calendarRows.map((row) => [row.id, row]));
  const mutationTargetIds = new Set<string>();

  if (targetIsCalendar && item.targetId) {
    const target = calendarRowsById.get(item.targetId);
    const requestedMode = recordFromUnknown(item.proposedPayload).recurrenceEditMode;
    const recurrenceEditMode: CalendarRecurrenceEditMode | undefined =
      requestedMode === 'single' ||
      requestedMode === 'series' ||
      requestedMode === 'this_and_future'
        ? requestedMode
        : undefined;
    mutationTargetIds.add(
      calendarEventMutationTargetId(
        item.targetId,
        target?.recurringParentId ?? null,
        recurrenceEditMode,
      ),
    );
  }

  for (const calendarEventId of calendarEventIds) {
    const row = calendarRowsById.get(calendarEventId);
    mutationTargetIds.add(calendarEventId);
    if (row?.recurringParentId) mutationTargetIds.add(row.recurringParentId);
  }

  const mutationLockKeys = [...mutationTargetIds]
    .map((targetId) => calendarEventMutationLockKey(ctx.teamId, targetId))
    .sort();
  for (const mutationLockKey of mutationLockKeys) {
    await ctx.db.execute(
      sql`SELECT pg_advisory_xact_lock(hashtextextended(${mutationLockKey}, 0))`,
    );
  }
}

export async function lockAcceptanceProject(
  ctx: SuggestionContext,
  projectId: unknown,
  client: DbOrTx = ctx.db,
): Promise<void> {
  if (typeof projectId !== 'string' || !UUID_RE.test(projectId)) return;
  // Project mutations and relationship creation lock project before linked tasks.
  await client
    .select({ id: entities.id })
    .from(entities)
    .where(
      and(
        eq(entities.id, projectId),
        eq(entities.teamId, ctx.teamId),
        eq(entities.type, 'project'),
      ),
    )
    .for('update');
}

export function lockRelationshipEntities(ctx: SuggestionContext, ids: string[]) {
  return ctx.db
    .select({ id: entities.id, type: entities.type, name: entities.canonicalName })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, ctx.teamId),
        inArray(entities.id, ids),
        isNull(entities.archivedAt),
        isNull(entities.mergedIntoId),
      ),
    )
    .orderBy(
      sql`CASE WHEN ${entities.type} = 'project' THEN 0 WHEN ${entities.type} = 'task' THEN 1 WHEN ${entities.type} = 'company' THEN 2 WHEN ${entities.type} = 'person' THEN 3 ELSE 4 END`,
      asc(entities.id),
    )
    .for('update');
}

export async function lockAcceptanceMutationTarget(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<void> {
  if (ctx.acceptance.kind !== 'transaction') return;

  if (item.targetKind === 'object' || item.targetKind === 'task') {
    const payload = recordFromUnknown(item.proposedPayload);
    await lockAcceptanceProject(ctx, payload.parentObjectId);
    if (
      !ctx.recordMaintenanceWorker &&
      item.operation === 'create' &&
      (item.targetKind === 'task' || payload.type === 'task') &&
      typeof payload.createProjectName === 'string'
    ) {
      const name = payload.createProjectName.trim().toLowerCase();
      await ctx.db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.teamId, ctx.teamId),
            eq(entities.type, 'project'),
            isNull(entities.mergedIntoId),
            or(
              sql`lower(${entities.canonicalName}) = ${name}`,
              sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${entities.aliases}) AS alias(value)
                  WHERE lower(alias.value) = ${name})`,
            ),
          ),
        )
        .orderBy(asc(entities.id))
        .for('update');
    }
  }

  if (item.targetKind === 'object_relationship' && !ctx.recordMaintenanceWorker) {
    const parsed = objectRelationshipPayload.safeParse(item.proposedPayload);
    if (!parsed.success) return;
    const { fromEntityId, fromRef, fromName, toEntityId, toRef, toName } = parsed.data;
    const existingEndpoint = async (id?: string, ref?: string, name?: string) => {
      if (id || ref) return acceptedRelationshipEndpoint(ctx, item.suggestionId, id, ref);
      if (!name) return undefined;
      const rows = await findRelationshipEndpointsByName(ctx, name.trim().toLowerCase());
      return rows.length === 1 ? rows[0]?.id : undefined;
    };
    const ends = [
      await existingEndpoint(fromEntityId, fromRef, fromName),
      await existingEndpoint(toEntityId, toRef, toName),
    ].filter((id): id is string => Boolean(id));
    if (ends.length) await lockRelationshipEntities(ctx, ends);
    return;
  }

  if (
    item.operation !== 'create' &&
    (item.targetKind === 'object' || item.targetKind === 'task') &&
    item.targetId &&
    UUID_RE.test(item.targetId)
  ) {
    await ctx.db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, item.targetId), eq(entities.teamId, ctx.teamId)))
      .for('update');
    return;
  }

  if (item.targetKind === 'object_merge') {
    const parsed = objectMergePayload.safeParse(item.proposedPayload);
    if (!parsed.success) return;
    await ctx.db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.teamId, ctx.teamId), inArray(entities.id, parsed.data.objectIds)))
      .orderBy(asc(entities.id))
      .for('update');
    return;
  }

  if (item.targetKind === 'board_membership') {
    // Settings lock board before lanes/items; manual edits lock items first.
    // A busy target must abort this approval for retry rather than form a lock cycle.
    const parsed = boardMembershipPayload.safeParse(item.proposedPayload);
    if (!parsed.success) return;
    if (item.operation === 'archive_or_cancel' && parsed.data.boardItemId) {
      await ctx.db
        .select({ id: boardItems.id })
        .from(boardItems)
        .where(and(eq(boardItems.id, parsed.data.boardItemId), eq(boardItems.teamId, ctx.teamId)))
        .for('update', { noWait: true });
    }
    await ctx.db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, parsed.data.entityId), eq(entities.teamId, ctx.teamId)))
      .for('update', { noWait: true });
    await ctx.db
      .select({ id: boardsTable.id })
      .from(boardsTable)
      .where(and(eq(boardsTable.id, parsed.data.boardId), eq(boardsTable.teamId, ctx.teamId)))
      .for('update', { noWait: true });
    return;
  }

  if (item.targetKind === 'board_item_update') {
    const parsed = boardItemUpdatePayload.safeParse(item.proposedPayload);
    if (!parsed.success) return;
    const [target] = await ctx.db
      .select({ id: boardItems.id, boardId: boardItems.boardId })
      .from(boardItems)
      .where(and(eq(boardItems.id, parsed.data.boardItemId), eq(boardItems.teamId, ctx.teamId)))
      .for('update');
    if (!target) return;
    await ctx.db
      .select({ id: boardsTable.id })
      .from(boardsTable)
      .where(and(eq(boardsTable.id, target.boardId), eq(boardsTable.teamId, ctx.teamId)))
      .for('update');
  }
}
