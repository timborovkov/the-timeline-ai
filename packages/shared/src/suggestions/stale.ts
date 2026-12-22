import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  boardItemChanges,
  boardItems,
  boards as boardsTable,
  calendarEvents,
  documentChunks,
  documents,
  entities,
  objectNotes,
  rawEvents,
} from '@timeline/db';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';

import { assertBoardObjectType } from '#src/boards/qualification-policy.js';
import { boardQualificationFacts } from '#src/boards/qualification.js';
import { UUID_RE } from '#src/identifiers.js';
import { notionDateIsCurrent } from '#src/integrations/notion-project-dates.js';
import { readRecordFieldProvenance } from '#src/objects/index.js';
import { recordFromUnknown } from '#src/objects/row.js';
import { log, type SuggestionContext } from '#src/suggestions/context.js';
import {
  evidenceContentFingerprint,
  evidenceContentFingerprints,
  itemEvidenceRawEventIds,
} from '#src/suggestions/evidence.js';
import { boardMembershipPayload } from '#src/suggestions/kinds/board.js';
import {
  missingRequiredTargetReason,
  type ProposalTargetKind,
} from '#src/suggestions/kinds/index.js';
import {
  identityFacetPayload,
  objectNotePayload,
  objectRelationshipPayload,
} from '#src/suggestions/kinds/memory.js';
import { objectMergePayload } from '#src/suggestions/kinds/object.js';
import {
  lockAcceptanceMutationTarget,
  lockCalendarAcceptanceTargets,
} from '#src/suggestions/locks.js';
import { resolveCurrentObjectIds } from '#src/suggestions/payload-refs.js';
import { normalizedLocalRef } from '#src/suggestions/pending-identity.js';
import {
  rawEventSupportsAudience,
  rawEventVisibilityPredicate,
  suggestionVisibilityPredicate,
} from '#src/suggestions/predicates.js';
import { supersedeItem } from '#src/suggestions/resolution.js';
import { ACTIONABLE_ITEM_STATUSES } from '#src/suggestions/status.js';
import { rawEventIsActive } from '#src/visibility.js';

export async function staleObjectTargetReason(
  ctx: SuggestionContext,
  entityId: string | null,
): Promise<string | null> {
  if (!entityId || !UUID_RE.test(entityId)) return null;
  const [row] = await ctx.db
    .select({
      id: entities.id,
      teamId: entities.teamId,
      mergedIntoId: entities.mergedIntoId,
      archivedAt: entities.archivedAt,
    })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!row) return null;
  if (row.teamId !== ctx.teamId) return null;
  if (row.mergedIntoId) return 'The target object was merged into another object.';
  if (row.archivedAt) return 'The target object was archived.';
  return null;
}

async function staleCalendarTargetReason(
  ctx: SuggestionContext,
  calendarEventId: string | null,
): Promise<string | null> {
  if (!calendarEventId || !UUID_RE.test(calendarEventId)) return null;
  const [row] = await ctx.db
    .select({
      id: calendarEvents.id,
      teamId: calendarEvents.teamId,
      deletedAt: calendarEvents.deletedAt,
      source: calendarEvents.source,
    })
    .from(calendarEvents)
    .where(eq(calendarEvents.id, calendarEventId))
    .limit(1);
  if (!row) return null;
  if (row.teamId !== ctx.teamId) return null;
  if (row.deletedAt) return 'The target calendar event was deleted.';
  if (row.source !== 'internal') {
    return 'Imported calendar events are read-only. Change them in the source calendar instead.';
  }
  return null;
}

async function staleObjectNoteTargetReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  payload: z.infer<typeof objectNotePayload>,
): Promise<string | null> {
  if (item.operation === 'create') {
    return staleObjectTargetReason(ctx, payload.entityId ?? item.targetId);
  }
  const noteId = item.targetId ?? payload.noteId ?? null;
  if (!noteId || !UUID_RE.test(noteId)) return null;
  const [row] = await ctx.db
    .select({
      teamId: objectNotes.teamId,
      entityId: objectNotes.entityId,
      deletedAt: objectNotes.deletedAt,
    })
    .from(objectNotes)
    .where(eq(objectNotes.id, noteId))
    .limit(1);
  if (!row) return null;
  if (row.teamId !== ctx.teamId) return null;
  if (row.deletedAt) return 'The target object note was deleted.';
  return staleObjectTargetReason(ctx, row.entityId);
}

async function staleObjectMergeTargetReason(
  ctx: SuggestionContext,
  objectIds: string[],
): Promise<string | null> {
  const resolvedObjectIds = await resolveCurrentObjectIds(ctx, objectIds);
  if (resolvedObjectIds.length < 2) {
    return 'Objects in this merge suggestion were already merged or removed.';
  }
  for (const objectId of resolvedObjectIds) {
    const reason = await staleObjectTargetReason(ctx, objectId);
    if (reason) return reason;
  }
  return null;
}

async function hasOnlyReplayedRecordEvidence(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
) {
  if (
    item.operation !== 'update' ||
    !item.targetId ||
    (item.targetKind !== 'task' && item.targetKind !== 'object')
  )
    return false;
  const metadata = recordFromUnknown(item.metadata);
  if (Object.hasOwn(metadata, 'proposal_edited_by_user_id')) return false;
  const claims: Record<string, unknown> = {
    ...recordFromUnknown(metadata.task_field_evidence),
    plannedDate: metadata.planned_date_evidence,
  };
  const payload = recordFromUnknown(item.proposedPayload);
  const fields = Object.keys(payload);
  if (!fields.some((field) => recordFromUnknown(claims[field]).assertedAt)) return false;
  await lockAcceptanceMutationTarget(ctx, item);
  const [target] = await ctx.db
    .select({
      canonicalName: entities.canonicalName,
      plannedDateRevisionAt: entities.plannedDateRevisionAt,
      plannedDateEvidenceId: entities.plannedDateEvidenceId,
      revisions: entities.recordFieldRevisions,
    })
    .from(entities)
    .where(and(eq(entities.teamId, ctx.teamId), eq(entities.id, item.targetId)))
    .limit(1);
  if (!target) return false;
  const revisions = await readRecordFieldProvenance(
    ctx.db,
    ctx.teamId,
    item.targetId,
    target.revisions,
  );
  const evidenceFields = fields.filter(
    (field) =>
      field !== 'canonicalName' ||
      Object.hasOwn(claims, field) ||
      payload.canonicalName !== target.canonicalName,
  );
  return (
    evidenceFields.length > 0 &&
    evidenceFields.every((field) => {
      const claim = recordFromUnknown(claims[field]);
      const targetRevision =
        field === 'plannedDate'
          ? {
              assertedAt: target.plannedDateRevisionAt?.toISOString(),
              rawEventId: target.plannedDateEvidenceId,
            }
          : revisions[field];
      return (
        targetRevision?.assertedAt &&
        typeof claim.assertedAt === 'string' &&
        claim.value === payload[field] &&
        (Date.parse(claim.assertedAt) <= Date.parse(targetRevision.assertedAt) ||
          claim.rawEventId === targetRevision.rawEventId)
      );
    })
  );
}

export async function staleActionableItemReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  if (item.status !== 'pending' && item.status !== 'failed') return null;
  if (await hasOnlyReplayedRecordEvidence(ctx, item))
    return 'Newer record field changes superseded this evidence.';
  const [parentSuggestion] = await ctx.db
    .select({
      metadata: agentSuggestions.metadata,
      visibility: agentSuggestions.visibility,
      visibilityOwnerUserId: agentSuggestions.visibilityOwnerUserId,
      visibilityUserIds: agentSuggestions.visibilityUserIds,
    })
    .from(agentSuggestions)
    .where(and(eq(agentSuggestions.id, item.suggestionId), eq(agentSuggestions.teamId, ctx.teamId)))
    .limit(1);
  const documentMeta = recordFromUnknown(parentSuggestion?.metadata);
  if (
    documentMeta.kind === 'notion_launch_date' &&
    !(await notionDateIsCurrent(ctx.db, ctx.teamId, item.targetId, documentMeta))
  )
    return 'The linked Notion launch date is no longer current.';
  if (typeof documentMeta.document_version_id === 'string') {
    const [current] = await ctx.db
      .select({ id: documents.id })
      .from(documents)
      .innerJoin(documentChunks, eq(documentChunks.documentId, documents.id))
      .where(
        and(
          eq(documents.teamId, ctx.teamId),
          eq(documents.id, String(documentMeta.document_id)),
          eq(documents.currentVersionId, documentMeta.document_version_id),
          eq(documentChunks.id, String(documentMeta.document_chunk_id)),
          eq(documentChunks.documentVersionId, documentMeta.document_version_id),
          eq(documents.visibility, 'team'),
          isNull(documents.deletedAt),
        ),
      )
      .limit(1)
      .for('share');
    if (!current) return 'Document evidence is no longer current or accessible';
  }
  if (
    parentSuggestion &&
    typeof recordFromUnknown(parentSuggestion.metadata).evidence_pack_fingerprint === 'string'
  ) {
    const storedPackEvidence = await ctx.db
      .select({
        rawEventId: agentSuggestionEvidence.rawEventId,
        metadata: agentSuggestionEvidence.metadata,
      })
      .from(agentSuggestionEvidence)
      .where(
        and(
          eq(agentSuggestionEvidence.suggestionId, item.suggestionId),
          eq(agentSuggestionEvidence.teamId, ctx.teamId),
        ),
      );
    const storedPackEvidenceIds = storedPackEvidence.map((evidence) => evidence.rawEventId);
    await lockAcceptanceMutationTarget(ctx, item);
    await lockCalendarAcceptanceTargets(ctx, item, storedPackEvidenceIds);
    const packEvidenceQuery = ctx.db
      .select({
        id: rawEvents.id,
        contentText: rawEvents.contentText,
        occurredAt: rawEvents.occurredAt,
        authorUserId: rawEvents.authorUserId,
        visibility: rawEvents.visibility,
        visibilityOwnerUserId: rawEvents.visibilityOwnerUserId,
        visibilityUserIds: rawEvents.visibilityUserIds,
      })
      .from(rawEvents)
      .where(
        and(
          inArray(rawEvents.id, storedPackEvidenceIds),
          rawEventVisibilityPredicate(ctx.teamId, ctx.userId),
          rawEventIsActive(),
        ),
      )
      .orderBy(asc(rawEvents.id));
    const visiblePackEvidence =
      storedPackEvidenceIds.length === 0
        ? []
        : ctx.acceptance.kind === 'transaction'
          ? await packEvidenceQuery.for('update')
          : await packEvidenceQuery;
    if (
      storedPackEvidenceIds.length === 0 ||
      visiblePackEvidence.length !== storedPackEvidenceIds.length
    ) {
      return 'Required source evidence is no longer available to approve.';
    }
    if (
      visiblePackEvidence.some(
        (event) =>
          !rawEventSupportsAudience(event, {
            visibility: parentSuggestion.visibility,
            visibilityOwnerUserId: parentSuggestion.visibilityOwnerUserId,
            visibilityUserIds: parentSuggestion.visibilityUserIds,
          }),
      )
    ) {
      return 'Required source evidence no longer supports this approval audience.';
    }
    const expectedFingerprints = new Map(
      storedPackEvidence.flatMap((evidence) => {
        const fingerprint = recordFromUnknown(evidence.metadata).evidence_content_fingerprint;
        return typeof fingerprint === 'string'
          ? ([[evidence.rawEventId, fingerprint]] as const)
          : [];
      }),
    );
    if (
      visiblePackEvidence.some(
        (event) =>
          expectedFingerprints.get(event.id) &&
          expectedFingerprints.get(event.id) !== evidenceContentFingerprint(event),
      )
    ) {
      return 'Required source evidence changed after this suggestion was created.';
    }
  }
  const requiredEvidenceIds = itemEvidenceRawEventIds(item.metadata);
  if (requiredEvidenceIds.length > 0) {
    const expectedFingerprints = evidenceContentFingerprints(item.metadata);
    await lockAcceptanceMutationTarget(ctx, item);
    await lockCalendarAcceptanceTargets(ctx, item, requiredEvidenceIds);
    const evidenceQuery = ctx.db
      .select({
        id: rawEvents.id,
        contentText: rawEvents.contentText,
        occurredAt: rawEvents.occurredAt,
        authorUserId: rawEvents.authorUserId,
        visibility: rawEvents.visibility,
        visibilityOwnerUserId: rawEvents.visibilityOwnerUserId,
        visibilityUserIds: rawEvents.visibilityUserIds,
      })
      .from(rawEvents)
      .where(
        and(
          inArray(rawEvents.id, requiredEvidenceIds),
          rawEventVisibilityPredicate(ctx.teamId, ctx.userId),
          rawEventIsActive(),
        ),
      )
      .orderBy(asc(rawEvents.id));
    const visibleEvidence =
      ctx.acceptance.kind === 'transaction'
        ? await evidenceQuery.for('update')
        : await evidenceQuery;
    if (visibleEvidence.length !== requiredEvidenceIds.length) {
      return 'Required source evidence is no longer available to approve.';
    }
    if (
      parentSuggestion &&
      visibleEvidence.some((event) => !rawEventSupportsAudience(event, parentSuggestion))
    ) {
      return 'Required source evidence no longer supports this approval audience.';
    }
    if (
      visibleEvidence.some(
        (event) =>
          expectedFingerprints[event.id] &&
          expectedFingerprints[event.id] !== evidenceContentFingerprint(event),
      )
    ) {
      return 'Required source evidence changed after this suggestion was created.';
    }
  }
  const missingTargetReason = missingRequiredTargetReason(item);
  if (missingTargetReason) return missingTargetReason;
  return STALE_TARGET_BY_KIND[item.targetKind](ctx, item);
}

type StaleTargetCheck = (
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
) => Promise<string | null>;

function proposedPayloadRecord(
  item: typeof agentSuggestionItems.$inferSelect,
): Record<string, unknown> {
  return item.proposedPayload &&
    typeof item.proposedPayload === 'object' &&
    !Array.isArray(item.proposedPayload)
    ? (item.proposedPayload as Record<string, unknown>)
    : {};
}

async function staleObjectProposalReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  if (item.operation === 'create') return null;
  return staleObjectTargetReason(ctx, item.targetId);
}

async function staleCalendarProposalReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  if (item.operation === 'create') return null;
  return staleCalendarTargetReason(ctx, item.targetId);
}

async function staleBoardMembershipProposalReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  const payload = proposedPayloadRecord(item);
  const parsed = boardMembershipPayload.safeParse(payload);
  if (!parsed.success) return 'Invalid board membership proposal.';
  const value = parsed.data;
  await lockAcceptanceMutationTarget(ctx, item);
  const [board] = await ctx.db
    .select()
    .from(boardsTable)
    .where(
      and(
        eq(boardsTable.teamId, ctx.teamId),
        eq(boardsTable.id, value.boardId),
        isNull(boardsTable.archivedAt),
      ),
    );
  if (!board || (!board.isShared && board.createdBy !== ctx.userId))
    return 'Board is no longer available.';
  const facts = await boardQualificationFacts(
    ctx.db,
    ctx.teamId,
    value.entityId,
    Boolean(value.qualification) && ctx.acceptance.kind === 'transaction',
  );
  if (!facts) return 'Object is no longer active.';
  const [membership] = await ctx.db
    .select()
    .from(boardItems)
    .where(
      and(
        eq(boardItems.teamId, ctx.teamId),
        eq(boardItems.boardId, value.boardId),
        eq(boardItems.entityId, value.entityId),
        isNull(boardItems.archivedAt),
      ),
    );
  if (item.operation === 'create') {
    try {
      assertBoardObjectType(board, facts.object.type);
    } catch {
      return 'This object type is no longer allowed on this board.';
    }
    if (membership) return 'Object is already on this board.';
  } else if (item.operation === 'archive_or_cancel') {
    if (
      !membership ||
      membership.id !== value.boardItemId ||
      membership.updatedAt.toISOString() !== value.expectedUpdatedAt
    )
      return 'Board membership changed; review a fresh suggestion.';
  } else return 'Unsupported board membership operation.';
  if (value.qualification) {
    if (
      !board.qualificationEnabled ||
      board.qualificationRevision !== value.qualification.revision ||
      facts.hash !== value.qualification.factsHash
    )
      return 'Board criteria or object facts changed; a new evaluation is required.';
    const [manual] = await ctx.db
      .select({ id: boardItemChanges.id })
      .from(boardItemChanges)
      .where(
        and(
          eq(boardItemChanges.teamId, ctx.teamId),
          eq(boardItemChanges.boardId, value.boardId),
          eq(boardItemChanges.entityId, value.entityId),
          eq(boardItemChanges.actorKind, 'user'),
          eq(boardItemChanges.status, 'applied'),
          gt(boardItemChanges.changedAt, new Date(value.qualification.requestedAt)),
          inArray(boardItemChanges.field, ['__add__', '__remove__']),
        ),
      )
      .limit(1);
    if (manual) return 'A newer manual membership decision takes precedence.';
  }
  return null;
}

async function staleIdentityFacetProposalReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  const payload = proposedPayloadRecord(item);
  const parsed = identityFacetPayload.safeParse(payload);
  if (!parsed.success) return null;
  if (parsed.data.entityId) return staleObjectTargetReason(ctx, parsed.data.entityId);
  if (parsed.data.entityRef) {
    // Preflight must not auto-accept a pending sibling; only validate an
    // already accepted reference, just as an explicit entityId is validated.
    const siblings = await ctx.db
      .select({ resultId: agentSuggestionItems.resultId })
      .from(agentSuggestionItems)
      .where(
        and(
          eq(agentSuggestionItems.teamId, ctx.teamId),
          eq(agentSuggestionItems.suggestionId, item.suggestionId),
          eq(agentSuggestionItems.operation, 'create'),
          inArray(agentSuggestionItems.targetKind, ['object', 'task']),
          eq(agentSuggestionItems.status, 'accepted'),
          sql`lower(${agentSuggestionItems.proposedPayload}->>'localRef') = ${normalizedLocalRef(parsed.data.entityRef)}`,
        ),
      )
      .limit(2);
    if (siblings.length === 1 && siblings[0]?.resultId)
      return staleObjectTargetReason(ctx, siblings[0].resultId);
  }
  return null;
}

async function staleObjectNoteProposalReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  const payload = proposedPayloadRecord(item);
  const parsed = objectNotePayload.safeParse(payload);
  if (!parsed.success) return null;
  return staleObjectNoteTargetReason(ctx, item, parsed.data);
}

async function staleObjectRelationshipProposalReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  const payload = proposedPayloadRecord(item);
  const parsed = objectRelationshipPayload.safeParse(payload);
  if (!parsed.success) return null;
  for (const entityId of [parsed.data.fromEntityId, parsed.data.toEntityId]) {
    const reason = await staleObjectTargetReason(ctx, entityId ?? null);
    if (reason) return reason;
  }
  return null;
}

async function staleObjectMergeProposalReason(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
): Promise<string | null> {
  const payload = proposedPayloadRecord(item);
  const parsed = objectMergePayload.safeParse(payload);
  if (!parsed.success) return null;
  return staleObjectMergeTargetReason(ctx, parsed.data.objectIds);
}

const STALE_TARGET_BY_KIND = {
  task: staleObjectProposalReason,
  object: staleObjectProposalReason,
  calendar_event: staleCalendarProposalReason,
  object_note: staleObjectNoteProposalReason,
  board_membership: staleBoardMembershipProposalReason,
  board_item_update: () => Promise.resolve(null),
  object_relationship: staleObjectRelationshipProposalReason,
  identity_facet: staleIdentityFacetProposalReason,
  object_merge: staleObjectMergeProposalReason,
} satisfies Record<ProposalTargetKind, StaleTargetCheck>;

async function reconcileStaleActionableItems(
  ctx: SuggestionContext,
  input: { suggestionId: string },
): Promise<number> {
  const candidateRows = await ctx.db
    .select({ item: agentSuggestionItems, suggestion: agentSuggestions })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        eq(agentSuggestionItems.suggestionId, input.suggestionId),
        eq(agentSuggestionItems.status, 'failed'),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
      ),
    );

  let superseded = 0;
  for (const candidate of candidateRows) {
    const reason = await staleActionableItemReason(ctx, candidate.item);
    if (!reason) continue;
    if (await supersedeItem(ctx, candidate.item.id, null, reason)) superseded += 1;
  }
  return superseded;
}

export async function reconcileStaleSuggestionItem(
  ctx: SuggestionContext,
  itemId: string,
): Promise<boolean> {
  await ctx.ensureMember();
  const rows = await ctx.db
    .select({ item: agentSuggestionItems, suggestion: agentSuggestions })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.id, itemId),
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
        inArray(agentSuggestionItems.status, ACTIONABLE_ITEM_STATUSES),
      ),
    )
    .limit(1);
  const row = rows[0];
  if (!row) return false;
  const reason = await staleActionableItemReason(ctx, row.item);
  if (!reason) return false;
  return supersedeItem(ctx, row.item.id, null, reason);
}

export async function reconcileStaleActionableItemsBestEffort(
  ctx: SuggestionContext,
  context: {
    suggestionItemId?: string;
    suggestionId: string;
    op: string;
  },
): Promise<number> {
  try {
    return await reconcileStaleActionableItems(ctx, { suggestionId: context.suggestionId });
  } catch (err) {
    log.error(
      {
        err,
        teamId: ctx.teamId,
        userId: ctx.userId,
        suggestionItemId: context.suggestionItemId,
        suggestionId: context.suggestionId,
        op: context.op,
      },
      'stale_suggestion_reconciliation_failed',
    );
    return 0;
  }
}
