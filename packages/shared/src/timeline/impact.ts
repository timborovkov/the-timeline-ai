import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  boardItems,
  calendarEvents,
  documents,
  documentVersions,
  reconciliationOutputs,
  type Db,
} from '@timeline/db';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';

import { calendarEventDetailsVisibleToUser } from '#src/calendar/visibility.js';
import { documentPresentation } from '#src/documents/presentation.js';
import { documentVisibleToUser } from '#src/documents/visibility.js';
import { UUID_RE } from '#src/identifiers.js';
import { recordFromUnknown } from '#src/objects/row.js';
import type { TimelineImpactItem, TimelineImpactKind } from '#src/timeline/types.js';
import {
  flooredVisibilityVisibleToUser,
  visibilityEnvelopeVisibleToUser,
} from '#src/visibility.js';

function metadataString(meta: Record<string, unknown>, key: string): string | null {
  const value = meta[key];
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number') return String(value);
  return null;
}

function sourceRefRawEventIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [
    ...new Set(
      value.flatMap((item) => {
        const ref = recordFromUnknown(item);
        const rawEventId = ref.rawEventId;
        return typeof rawEventId === 'string' && UUID_RE.test(rawEventId) ? [rawEventId] : [];
      }),
    ),
  ];
}

function directOutputImpactKind(targetKind: string, payload: Record<string, unknown>) {
  if (targetKind === 'board_membership' || targetKind === 'board_item_update') return 'board';
  const objectType = metadataString(payload, 'object_type');
  if (objectType === 'task' || objectType === 'follow_up') return 'task';
  return 'object';
}

function directOutputImpactHref(
  targetKind: string,
  targetId: string | null,
  payload: Record<string, unknown>,
): string {
  if (targetKind === 'board_membership' || targetKind === 'board_item_update') {
    const boardId = metadataString(payload, 'board_id');
    const boardItemId = metadataString(payload, 'board_item_id') ?? targetId;
    return boardId
      ? `/app/boards/${boardId}${boardItemId ? `?item=${boardItemId}` : ''}`
      : '/app/boards';
  }
  if (targetKind === 'object_note' || targetKind === 'identity_facet') {
    const entityId = metadataString(payload, 'entity_id');
    return entityId ? `/app/objects/${entityId}` : '/app/objects';
  }
  if (targetKind === 'object_relationship') {
    const entityId =
      metadataString(payload, 'from_entity_id') ?? metadataString(payload, 'to_entity_id');
    return entityId ? `/app/objects/${entityId}` : '/app/objects';
  }
  return targetId ? `/app/objects/${targetId}` : '/app/objects';
}

function pushTimelineImpact(
  map: Map<string, TimelineImpactItem[]>,
  rawEventId: string | null | undefined,
  item: Omit<TimelineImpactItem, 'sourceEventId'>,
) {
  if (!rawEventId) return;
  const existing = map.get(rawEventId) ?? [];
  const next: TimelineImpactItem = { ...item, sourceEventId: rawEventId };
  const key = `${next.kind}:${next.label}:${next.href ?? ''}:${next.status ?? ''}`;
  if (
    !existing.some(
      (candidate) =>
        `${candidate.kind}:${candidate.label}:${candidate.href ?? ''}:${candidate.status ?? ''}` ===
        key,
    )
  ) {
    existing.push(next);
  }
  map.set(rawEventId, existing);
}

function objectMergeSuggestionHref(itemId: string, proposedPayload: unknown): string | null {
  if (!UUID_RE.test(itemId)) return null;
  const payload =
    proposedPayload && typeof proposedPayload === 'object'
      ? (proposedPayload as { objectIds?: unknown; survivorId?: unknown })
      : null;
  const ids = Array.isArray(payload?.objectIds)
    ? payload.objectIds.filter((value): value is string => typeof value === 'string')
    : [];
  const objectIds = ids.filter((id) => UUID_RE.test(id));
  if (objectIds.length < 2) return null;
  const survivorId = typeof payload?.survivorId === 'string' ? payload.survivorId : null;
  const orderedIds =
    survivorId && UUID_RE.test(survivorId) && objectIds.includes(survivorId)
      ? [survivorId, ...objectIds.filter((id) => id !== survivorId)]
      : objectIds;
  return `/app/objects/merge?ids=${orderedIds.join(',')}&suggestionItemId=${itemId}`;
}

export async function listTimelineImpactItems(
  db: Db,
  scope: { teamId: string; userId: string },
  rawEventIds: string[],
): Promise<Record<string, TimelineImpactItem[]>> {
  const ids = [...new Set(rawEventIds.filter((id) => UUID_RE.test(id)))];
  if (ids.length === 0) return {};
  const { teamId, userId } = scope;

  const impact = new Map<string, TimelineImpactItem[]>();
  const suggestionVisibility = and(
    eq(agentSuggestions.teamId, teamId),
    visibilityEnvelopeVisibleToUser(agentSuggestions, userId),
  );
  const documentVisibility = documentVisibleToUser(userId);
  const calendarVisibility = calendarEventDetailsVisibleToUser(userId);
  const outputVisibility = flooredVisibilityVisibleToUser(reconciliationOutputs, userId);
  // Matches the `reconciliation_outputs_source_raw_event_ids_idx` GIN
  // expression exactly; the JSONPath stays inline so the planner can use it.
  // Lax JSONPath may over-match nested shapes; `sourceRefRawEventIds` below
  // keeps the exact per-ref semantics.
  const outputCitesRequestedRawEvent = sql`jsonb_path_query_array(${reconciliationOutputs.sourceRefs}, '$[*].rawEventId') ?| ARRAY[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::text[]`;

  const [suggestionRows, documentRows, calendarRows, outputRows] = await Promise.all([
    db
      .select({
        rawEventId: agentSuggestionEvidence.rawEventId,
        suggestionId: agentSuggestions.id,
        itemId: agentSuggestionItems.id,
        suggestionStatus: agentSuggestions.status,
        itemStatus: agentSuggestionItems.status,
        targetKind: agentSuggestionItems.targetKind,
        targetId: agentSuggestionItems.targetId,
        resultId: agentSuggestionItems.resultId,
        title: agentSuggestionItems.title,
        proposedPayload: agentSuggestionItems.proposedPayload,
        boardItemBoardId: boardItems.boardId,
      })
      .from(agentSuggestionEvidence)
      .innerJoin(agentSuggestions, eq(agentSuggestionEvidence.suggestionId, agentSuggestions.id))
      .innerJoin(agentSuggestionItems, eq(agentSuggestionItems.suggestionId, agentSuggestions.id))
      .leftJoin(
        boardItems,
        and(
          eq(boardItems.teamId, teamId),
          or(
            eq(boardItems.id, agentSuggestionItems.targetId),
            eq(boardItems.id, agentSuggestionItems.resultId),
          ),
        ),
      )
      .where(
        and(
          eq(agentSuggestionEvidence.teamId, teamId),
          inArray(agentSuggestionEvidence.rawEventId, ids),
          suggestionVisibility,
        ),
      ),
    db
      .select({
        rawEventId: documentVersions.sourceEventId,
        documentId: documents.id,
        documentName: documents.name,
        documentMetadata: documents.metadata,
        fileKind: documents.fileKind,
        contentType: documentVersions.contentType,
        status: documentVersions.processingStatus,
      })
      .from(documentVersions)
      .innerJoin(documents, eq(documentVersions.documentId, documents.id))
      .where(
        and(
          eq(documentVersions.teamId, teamId),
          inArray(documentVersions.sourceEventId, ids),
          isNull(documents.deletedAt),
          documentVisibility,
        ),
      ),
    db
      .select({
        id: calendarEvents.id,
        title: calendarEvents.title,
        startAt: calendarEvents.startAt,
        scheduledRawEventId: calendarEvents.scheduledRawEventId,
        startAtRawEventId: calendarEvents.startAtRawEventId,
      })
      .from(calendarEvents)
      .where(
        and(
          eq(calendarEvents.teamId, teamId),
          isNull(calendarEvents.deletedAt),
          or(
            inArray(calendarEvents.scheduledRawEventId, ids),
            inArray(calendarEvents.startAtRawEventId, ids),
          ),
          calendarVisibility,
        ),
      ),
    db
      .select({
        outputId: reconciliationOutputs.id,
        targetKind: reconciliationOutputs.targetKind,
        operation: reconciliationOutputs.operation,
        targetId: reconciliationOutputs.targetId,
        status: reconciliationOutputs.status,
        payload: reconciliationOutputs.payload,
        sourceRefs: reconciliationOutputs.sourceRefs,
      })
      .from(reconciliationOutputs)
      .where(
        and(
          eq(reconciliationOutputs.teamId, teamId),
          eq(reconciliationOutputs.outputKind, 'direct_write'),
          eq(reconciliationOutputs.status, 'applied'),
          outputVisibility,
          outputCitesRequestedRawEvent,
        ),
      ),
  ]);

  for (const row of suggestionRows) {
    const kind: TimelineImpactKind =
      row.targetKind === 'calendar_event'
        ? 'calendar'
        : row.targetKind === 'board_membership' || row.targetKind === 'board_item_update'
          ? 'board'
          : row.targetKind === 'identity_facet' ||
              row.targetKind === 'object_note' ||
              row.targetKind === 'object_relationship' ||
              row.targetKind === 'object_merge'
            ? 'object'
            : row.targetKind;
    const objectMemoryTarget =
      row.targetKind === 'identity_facet' ||
      row.targetKind === 'object_note' ||
      row.targetKind === 'object_relationship';
    const targetId = objectMemoryTarget
      ? (row.targetId ?? row.resultId)
      : (row.resultId ?? row.targetId);
    let href =
      kind === 'calendar'
        ? '/app/calendar'
        : targetId
          ? `/app/objects/${targetId}`
          : '/app/approvals';
    if (kind === 'board') {
      const payload =
        row.proposedPayload && typeof row.proposedPayload === 'object'
          ? (row.proposedPayload as Record<string, unknown>)
          : {};
      const boardId =
        row.boardItemBoardId ??
        (typeof payload.boardId === 'string' && payload.boardId.length > 0
          ? payload.boardId
          : null);
      const itemId = row.resultId ?? row.targetId;
      href = boardId
        ? `/app/boards/${boardId}${itemId ? `?item=${itemId}` : ''}`
        : '/app/approvals';
    }
    if (
      row.targetKind === 'object_merge' &&
      (row.itemStatus === 'pending' || row.itemStatus === 'failed')
    ) {
      href = objectMergeSuggestionHref(row.itemId, row.proposedPayload) ?? '/app/approvals';
    }
    pushTimelineImpact(impact, row.rawEventId, {
      kind,
      label: row.title,
      href,
      status: row.itemStatus === 'pending' ? 'pending' : row.suggestionStatus,
    });
    if (row.itemStatus === 'pending') {
      pushTimelineImpact(impact, row.rawEventId, {
        kind: 'approval',
        label: row.title,
        href: '/app/approvals',
        status: 'pending',
      });
    }
  }

  for (const row of documentRows) {
    pushTimelineImpact(impact, row.rawEventId, {
      kind: 'document',
      label: documentPresentation({
        name: row.documentName,
        contentType: row.contentType,
        metadata:
          typeof row.documentMetadata === 'object' && row.documentMetadata !== null
            ? (row.documentMetadata as Record<string, unknown>)
            : {},
        fileKind: row.fileKind,
      }).displayTitle,
      href: `/app/documents/${row.documentId}`,
      status: row.status,
    });
  }

  for (const row of calendarRows) {
    const date = row.startAt.toISOString().slice(0, 10);
    const href = `/app/calendar?date=${date}&view=day`;
    pushTimelineImpact(impact, row.scheduledRawEventId, {
      kind: 'calendar',
      label: row.title,
      href,
      status: 'scheduled',
    });
    pushTimelineImpact(impact, row.startAtRawEventId, {
      kind: 'calendar',
      label: row.title,
      href,
      status: 'event',
    });
  }

  for (const row of outputRows) {
    const payload = recordFromUnknown(row.payload);
    const label =
      metadataString(payload, 'canonical_name') ??
      metadataString(payload, 'title') ??
      metadataString(payload, 'system_event_kind') ??
      row.targetKind;
    const kind = directOutputImpactKind(row.targetKind, payload);
    const href = directOutputImpactHref(row.targetKind, row.targetId, payload);
    for (const rawEventId of sourceRefRawEventIds(row.sourceRefs)) {
      if (!ids.includes(rawEventId)) continue;
      pushTimelineImpact(impact, rawEventId, {
        kind,
        label,
        href,
        status: row.operation,
      });
    }
  }

  return Object.fromEntries(impact);
}
