import { BOARD_TEMPLATE_KINDS } from '@timeline/db/contracts/board-kinds';
import { z } from 'zod';

import { fenceExternalContent } from '#src/agent/external-content.js';
import type * as boards from '#src/boards/index.js';
import { artifactRefCitation } from '#src/citation.js';
import { UUID_RE } from '#src/identifiers.js';
import type { TeamScope } from '#src/team-scope.js';
import {
  buildTimelineMoments,
  timelineMomentLookupPlan,
  type TimelineMoment,
  type TimelineMomentEvent,
} from '#src/timeline-moments/index.js';
import {
  applyTimelineMomentPresentationCache,
  buildTimelineMomentPresentationCacheFingerprint,
  buildTimelineMomentPresentationCacheKey,
} from '#src/timeline-moments/presentation-contract.js';

// Read tools shared by the in-app agent and the MCP server. Both surfaces must
// return the same records with the same evidence fencing; surface-specific
// ranking and extra fields stay with each caller.

export interface SearchHitForMoment {
  ranking?: { rankingScore: number };
  eventId: string;
  factIds: string[];
  score: number;
  occurredAt: string;
  source: string;
  entityIds: string[];
  snippet: string;
}

function textMatches(value: string | null | undefined, query: string | undefined): boolean {
  if (!query) return true;
  return (value ?? '').toLowerCase().includes(query.toLowerCase());
}

function dateInRange(value: Date | null | undefined, from?: string, to?: string): boolean {
  if (!value) return !from && !to;
  if (from && value < new Date(from)) return false;
  if (to && value >= new Date(to)) return false;
  return true;
}

export function fenceTimelineMomentText(
  text: string | null | undefined,
  moment: TimelineMoment,
): string | null {
  return fenceExternalContent(text, {
    source: 'timeline_moment',
    eventId: moment.anchorId,
  });
}

export function timelineMomentEventFromScopeRow(row: {
  id: string;
  teamId?: string | undefined;
  source: TimelineMomentEvent['source'];
  authorUserId: string | null;
  contentText: string | null;
  contentAudioUrl: string | null;
  occurredAt: Date;
  createdAt?: Date | undefined;
  visibility?: string | undefined;
  visibilityUserIds?: string[] | null | undefined;
  visibilityOwnerUserId?: string | null | undefined;
  sourceMetadata: unknown;
}): TimelineMomentEvent {
  return {
    id: row.id,
    teamId: row.teamId,
    source: row.source,
    authorUserId: row.authorUserId,
    contentText: row.contentText,
    contentAudioUrl: row.contentAudioUrl,
    occurredAt: row.occurredAt,
    createdAt: row.createdAt,
    visibility: row.visibility,
    visibilityUserIds: row.visibilityUserIds,
    visibilityOwnerUserId: row.visibilityOwnerUserId,
    sourceMetadata: row.sourceMetadata,
  };
}

/** Add the remaining events of every moment a hit touches, so moments are never partial. */
export async function hydrateCompleteMomentEvents(
  scope: TeamScope,
  events: TimelineMomentEvent[],
): Promise<TimelineMomentEvent[]> {
  const eventsById = new Map(events.map((event) => [event.id, event]));
  const seedMoments = buildTimelineMoments(events, new Map(), { groupingMode: 'moments' });
  const seenMomentIds = new Set<string>();

  await Promise.all(
    seedMoments.map(async (moment) => {
      if (seenMomentIds.has(moment.id)) return;
      seenMomentIds.add(moment.id);
      const plan = timelineMomentLookupPlan(moment.id);
      if (!plan) return;
      const related = await scope.timeline.listEventsForMomentLookup(plan);
      for (const event of related) {
        eventsById.set(event.id, timelineMomentEventFromScopeRow(event));
      }
    }),
  );

  return [...eventsById.values()];
}

/** Build moments and apply cached presentation text, in build order. */
export async function buildPresentedTimelineMoments(
  scope: TeamScope,
  events: TimelineMomentEvent[],
): Promise<TimelineMoment[]> {
  const builtMoments = buildTimelineMoments(events, new Map(), { groupingMode: 'moments' });
  const cacheKeys = builtMoments.map((moment) =>
    buildTimelineMomentPresentationCacheKey({ teamId: scope.teamId, moment }),
  );
  const presentations = await scope.timeline.listMomentPresentations(cacheKeys);
  return builtMoments.map((moment, index) => {
    const cacheKey = cacheKeys[index];
    if (!cacheKey) return moment;
    return applyTimelineMomentPresentationCache(
      moment,
      presentations[buildTimelineMomentPresentationCacheFingerprint(cacheKey)],
      { teamId: scope.teamId },
    );
  });
}

/** Fields every surface returns for a timeline moment. */
export function serializeTimelineMomentBase(
  moment: TimelineMoment,
  hitByEventId: ReadonlyMap<string, SearchHitForMoment>,
) {
  const rawEvents = moment.rawEvents;
  return {
    moment_id: moment.id,
    legacy_moment_ids: moment.legacyIds ?? [],
    pin_target: { kind: 'timeline_moment' as const, key: moment.id },
    version: moment.version,
    anchor_id: moment.anchorId,
    kind: moment.kind,
    title: fenceTimelineMomentText(moment.title, moment),
    subtitle: fenceTimelineMomentText(moment.subtitle, moment),
    preview: fenceTimelineMomentText(moment.preview, moment),
    occurred_at:
      rawEvents[0]?.occurredAt instanceof Date
        ? rawEvents[0].occurredAt.toISOString()
        : (rawEvents[0]?.occurredAt ?? null),
    source_families: moment.grouping.sourceFamilies,
    evidence_count: rawEvents.length,
    raw_event_ids: rawEvents.map((event) => event.id),
    citations: rawEvents.map((event) =>
      artifactRefCitation({ kind: 'timeline_event', id: event.id }),
    ),
    score: Math.max(...rawEvents.map((event) => hitByEventId.get(event.id)?.score ?? 0)),
  };
}

/**
 * Evidence fields every surface returns. `fenceSnippet` carries the surface's
 * rule for absent text (MCP always returns a fenced string).
 */
export function serializeTimelineMomentEvidenceBase(
  event: TimelineMomentEvent,
  hitByEventId: ReadonlyMap<string, SearchHitForMoment>,
  fenceSnippet: (text: string | null, attrs: { source: string; eventId: string }) => string,
) {
  return {
    event_id: event.id,
    citation: artifactRefCitation({ kind: 'timeline_event', id: event.id }),
    source: event.source,
    occurred_at:
      event.occurredAt instanceof Date ? event.occurredAt.toISOString() : event.occurredAt,
    snippet: fenceSnippet(hitByEventId.get(event.id)?.snippet ?? event.contentText, {
      source: event.source,
      eventId: event.id,
    }),
  };
}

export function serializeBoardRow(row: boards.BoardRow): Record<string, unknown> {
  return {
    id: row.id,
    citation: artifactRefCitation({ kind: 'board', id: row.id }),
    name: row.name,
    purpose: row.purpose,
    template_kind: row.templateKind,
    recommended_object_types: row.recommendedObjectTypes,
    strict_object_types: row.strictObjectTypes,
    qualification_enabled: row.qualificationEnabled ?? false,
    qualification_instructions: row.qualificationInstructions ?? '',
    item_count: row.itemCount,
    due_soon_count: row.dueSoonCount,
    overdue_count: row.overdueCount,
    pinned: row.pinned,
    pin_target: { kind: 'board', key: row.id },
    updated_at: row.updatedAt.toISOString(),
  };
}

export function serializeBoardItemRow(row: boards.BoardItemRow): Record<string, unknown> {
  return {
    id: row.id,
    citation: artifactRefCitation({ kind: 'board_item', id: row.id }),
    board_id: row.boardId,
    object_id: row.entityId,
    object_citation: artifactRefCitation({
      kind: row.object.type === 'task' || row.object.type === 'follow_up' ? 'task' : 'object',
      id: row.object.id,
    }),
    object_name: row.object.canonicalName,
    object_type: row.object.type,
    pin_target: { kind: 'object', key: row.object.id },
    lane_id: row.laneId,
    responsible_user_id: row.responsibleUserId,
    due_at: row.dueAt?.toISOString() ?? null,
    priority: row.priority,
    next_step: row.nextStep,
    notes: row.notes,
    updated_at: row.updatedAt.toISOString(),
  };
}

export const searchBoardsInput = z.object({
  query: z.string().trim().max(300).optional(),
  boardId: z.string().regex(UUID_RE).optional(),
  templateKind: z.enum(BOARD_TEMPLATE_KINDS).optional(),
  pinned: z.boolean().optional(),
  objectId: z.string().regex(UUID_RE).optional(),
  laneId: z.string().regex(UUID_RE).optional(),
  responsibleUserId: z.string().regex(UUID_RE).nullable().optional(),
  dueAfter: z.iso.datetime().optional(),
  dueBefore: z.iso.datetime().optional(),
  priority: z.number().int().min(0).max(100).optional(),
  itemText: z.string().trim().min(1).max(300).optional(),
  limit: z.number().int().min(1).max(20).optional(),
});

function boardItemMatches(
  item: boards.BoardItemRow,
  input: z.infer<typeof searchBoardsInput>,
): boolean {
  if (input.objectId && item.entityId !== input.objectId) return false;
  if (input.laneId && item.laneId !== input.laneId) return false;
  if (input.responsibleUserId !== undefined && item.responsibleUserId !== input.responsibleUserId) {
    return false;
  }
  if (!dateInRange(item.dueAt, input.dueAfter, input.dueBefore)) return false;
  if (input.priority !== undefined && item.priority !== input.priority) return false;
  if (
    input.itemText &&
    !(
      textMatches(item.nextStep, input.itemText) ||
      textMatches(item.notes, input.itemText) ||
      textMatches(item.object.canonicalName, input.itemText)
    )
  ) {
    return false;
  }
  return true;
}

export async function searchBoards(scope: TeamScope, raw: unknown) {
  const input = searchBoardsInput.parse(raw);
  const limit = input.limit ?? 10;
  let boardRows: boards.BoardRow[];
  if (input.boardId) {
    const board = await scope.boards.getBoard(input.boardId, { itemLimit: 50 });
    boardRows = board ? [board] : [];
  } else if (input.objectId) {
    const contexts = await scope.boards.listObjectBoardContext(input.objectId);
    const boardIds = Array.from(new Set(contexts.map((context) => context.boardId)));
    const details = await Promise.all(
      boardIds.map((boardId) => scope.boards.getBoard(boardId, { itemLimit: 50 })),
    );
    boardRows = details.filter((board): board is boards.BoardDetail => board !== null);
  } else {
    boardRows = await scope.boards.listBoards();
  }

  const needsItems =
    Boolean(input.objectId) ||
    Boolean(input.laneId) ||
    input.responsibleUserId !== undefined ||
    Boolean(input.dueAfter) ||
    Boolean(input.dueBefore) ||
    input.priority !== undefined ||
    Boolean(input.itemText);

  const hydrated = await Promise.all(
    boardRows.map(async (board) => {
      if ('items' in board) return board;
      if (!needsItems) return board;
      return scope.boards.getBoard(board.id, { itemLimit: 50 });
    }),
  );

  const results = hydrated
    .filter((board): board is boards.BoardRow | boards.BoardDetail => board !== null)
    .filter((board) => {
      if (input.templateKind && board.templateKind !== input.templateKind) return false;
      if (input.pinned !== undefined && board.pinned !== input.pinned) return false;
      if (
        input.query &&
        !(
          textMatches(board.name, input.query) ||
          textMatches(board.purpose, input.query) ||
          textMatches(board.templateKind, input.query)
        )
      ) {
        return false;
      }
      return true;
    })
    .map((board) => ({
      board,
      items: 'items' in board ? board.items.filter((item) => boardItemMatches(item, input)) : [],
    }))
    .filter((result) => !needsItems || result.items.length > 0)
    .slice(0, limit);

  return {
    count: results.length,
    mode: 'structured',
    results: results.map(({ board, items }) => ({
      board: serializeBoardRow(board),
      matching_items: items.slice(0, 10).map(serializeBoardItemRow),
    })),
  };
}

export const searchDocumentsStructuredInput = z.object({
  name: z.string().trim().min(1).max(300).optional(),
  folderId: z.string().regex(UUID_RE).nullable().optional(),
  fileKind: z.enum(['document', 'captured']).optional(),
  includeDeleted: z.boolean().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export async function searchDocumentsStructured(scope: TeamScope, raw: unknown) {
  const input = searchDocumentsStructuredInput.parse(raw);
  const args = {
    fileKind: input.fileKind ?? 'document',
    includeDeleted: input.includeDeleted ?? false,
    // Name filtering happens after the fetch, so over-fetch to keep matches.
    limit: Math.max(input.limit ?? 20, input.name ? 100 : (input.limit ?? 20)),
  };
  const docs = await scope.documents.listDocuments(
    input.folderId === undefined ? args : { ...args, folderId: input.folderId },
  );
  const filtered = docs
    .filter((document) => textMatches(document.name, input.name))
    .slice(0, input.limit ?? 20);
  return {
    count: filtered.length,
    mode: 'structured',
    documents: filtered.map((document) => ({
      document_id: document.id,
      pin_target: { kind: 'document' as const, key: document.id },
      href: `/app/documents/${document.id}`,
      name: document.name,
      file_kind: document.fileKind,
      folder_id: document.folderId,
      current_version_id: document.currentVersionId,
      visibility: document.visibility,
      owner_user_id: document.ownerUserId,
      created_at: document.createdAt.toISOString(),
      updated_at: document.updatedAt.toISOString(),
      deleted: document.deletedAt !== null,
    })),
  };
}

export const listDocumentChangesInput = z.object({
  since: z.iso.datetime().optional(),
  limit: z.number().int().min(1).max(50).optional(),
});

export async function listDocumentChanges(scope: TeamScope, raw: unknown) {
  const input = listDocumentChangesInput.parse(raw);
  const args: Parameters<TeamScope['documents']['listRecentDocumentChanges']>[0] = {};
  if (input.since) args.since = new Date(input.since);
  if (input.limit) args.limit = input.limit;
  const changes = await scope.documents.listRecentDocumentChanges(args);
  return {
    count: changes.length,
    changes: changes.map((c) => ({
      event_id: c.id,
      occurred_at: c.occurredAt.toISOString(),
      author_user_id: c.authorUserId,
      action: c.action,
      document_id: c.documentId,
      document_version_id: c.documentVersionId,
      folder_id: c.folderId,
      summary: c.summary,
    })),
  };
}
