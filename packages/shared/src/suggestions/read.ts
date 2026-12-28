import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  boardItems,
  boards as boardsTable,
  entities,
  entityRelationships,
  rawEvents,
  users,
} from '@timeline/db';
import { and, asc, desc, eq, exists, inArray, isNotNull, isNull, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { recordFromUnknown } from '#src/objects/row.js';
import { decodeCursor } from '#src/pagination.js';
import { likePattern } from '#src/sql-like.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import {
  evidenceContentFingerprint,
  evidenceContentFingerprints,
  itemEvidenceRawEventIds,
} from '#src/suggestions/evidence.js';
import { normalizeLifecyclePayload } from '#src/suggestions/lifecycle-payload.js';
import {
  approvalEntityNamesForPayloads,
  boardPayloadLabelsForPayloads,
  resolveApprovalEntityLabels,
  resolveBoardItemRefs,
  resolveParentObjectRef,
  resolvePayloadMemberRefs,
} from '#src/suggestions/payload-refs.js';
import {
  captureItemsPredicate,
  failedItemExistsPredicate,
  nonFailedItemExistsPredicate,
  pendingItemExistsPredicate,
  rawEventSupportsAudience,
  rawEventVisibilityPredicate,
  suggestionVisibilityPredicate,
} from '#src/suggestions/predicates.js';
import type {
  ApprovalItemCounts,
  SuggestionBundle,
  SuggestionEvidence,
  SuggestionEvidenceChange,
  SuggestionListStatus,
  TargetKind,
} from '#src/suggestions/types.js';
import { agentCaptureFromEvent, agentCaptureText } from '#src/timeline/agent-capture.js';
import {
  emailSenderAddress,
  emailSenderLabel,
  telegramHandle,
} from '#src/timeline/sender-identity.js';
import { rawEventIsActive } from '#src/visibility.js';

function toBundle(
  row: typeof agentSuggestions.$inferSelect,
  items: (typeof agentSuggestionItems.$inferSelect)[],
  evidence: (typeof agentSuggestionEvidence.$inferSelect & {
    occurredAt?: Date | null;
    contentText?: string | null;
    source?: string | null;
    sourceMetadata?: unknown;
    senderTimelineName?: string | null;
  })[],
  packEvidenceChanged = false,
  inspectEvidence = false,
): SuggestionBundle {
  const hydratedEvidence: SuggestionEvidence[] = evidence.map((ev) => {
    const context = suggestionEvidenceSourceContext(ev.source ?? null, ev.sourceMetadata);
    const agent = agentCaptureFromEvent({ source: ev.source, sourceMetadata: ev.sourceMetadata });
    return {
      id: ev.id,
      rawEventId: ev.rawEventId,
      // Older notes quoted the webhook envelope; show the words the agent wrote.
      quote:
        (agent && ev.quote?.startsWith('Ingest webhook:')
          ? agentCaptureText(agent)?.slice(0, 500)
          : null) ?? ev.quote,
      occurredAt: ev.occurredAt ?? null,
      source: ev.source ?? null,
      ...context,
      agent: agent?.identity ?? null,
      senderTimelineName: ev.senderTimelineName ?? null,
      metadata:
        ev.metadata && typeof ev.metadata === 'object'
          ? (ev.metadata as Record<string, unknown>)
          : {},
    };
  });
  const evidenceByRawEventId = new Map(
    hydratedEvidence.map((item) => [item.rawEventId, item] as const),
  );
  const currentEvidenceFingerprintByRawEventId = new Map(
    evidence.flatMap((item) =>
      item.occurredAt
        ? [
            [
              item.rawEventId,
              evidenceContentFingerprint({
                contentText: item.contentText ?? null,
                occurredAt: item.occurredAt,
              }),
            ] as const,
          ]
        : [],
    ),
  );
  return {
    id: row.id,
    source: row.source,
    status: row.status,
    title: row.title,
    summary: row.summary,
    reason: row.reason,
    confidence: row.confidence,
    visibility: row.visibility,
    visibilityOwnerUserId: row.visibilityOwnerUserId,
    visibilityUserIds: row.visibilityUserIds,
    metadata:
      row.metadata && typeof row.metadata === 'object'
        ? (row.metadata as Record<string, unknown>)
        : {},
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    items: items.map((item) => {
      const evidenceIds = itemEvidenceRawEventIds(item.metadata);
      const itemEvidence = evidenceIds.flatMap((id) => {
        const match = evidenceByRawEventId.get(id);
        return match ? [match] : [];
      });
      const expectedFingerprints = evidenceContentFingerprints(item.metadata);
      const evidenceChanged = evidenceIds.some(
        (id) =>
          expectedFingerprints[id] &&
          expectedFingerprints[id] !== currentEvidenceFingerprintByRawEventId.get(id),
      );
      const evidenceChanges = inspectEvidence
        ? evidence.flatMap((event) => {
            const expected = expectedFingerprints[event.rawEventId];
            const packExpected = recordFromUnknown(event.metadata).evidence_content_fingerprint;
            const current = currentEvidenceFingerprintByRawEventId.get(event.rawEventId);
            const changed =
              (evidenceIds.includes(event.rawEventId) &&
                expected !== undefined &&
                expected !== current) ||
              (packEvidenceChanged && typeof packExpected === 'string' && packExpected !== current);
            return changed
              ? [
                  {
                    rawEventId: event.rawEventId,
                    source: event.source ?? null,
                    agent:
                      agentCaptureFromEvent({
                        source: event.source,
                        sourceMetadata: event.sourceMetadata,
                      })?.identity ?? null,
                    savedQuote: event.quote,
                    currentText: event.contentText?.slice(0, 1200) ?? null,
                    occurredAt: event.occurredAt ?? null,
                  },
                ]
              : [];
          })
        : undefined;
      return {
        id: item.id,
        status: item.status,
        operation: item.operation,
        targetKind: item.targetKind,
        targetId: item.targetId,
        resultId: item.resultId,
        title: item.title,
        description: item.description,
        proposedPayload: item.proposedPayload as Record<string, unknown>,
        createdAt: item.createdAt,
        metadata:
          item.metadata && typeof item.metadata === 'object'
            ? (item.metadata as Record<string, unknown>)
            : {},
        failureReason: item.failureReason,
        supersededByItemId: item.supersededByItemId,
        supersededReason: item.supersededReason,
        evidence: itemEvidence,
        ...(evidenceChanges ? { evidenceChanges } : {}),
        evidenceStatus: packEvidenceChanged
          ? ('stale' as const)
          : evidenceIds.length === 0
            ? ('legacy' as const)
            : itemEvidence.length === evidenceIds.length && !evidenceChanged
              ? ('current' as const)
              : ('stale' as const),
      };
    }),
    evidence: hydratedEvidence,
  };
}

function suggestionEvidenceSourceContext(
  source: string | null,
  sourceMetadata: unknown,
): Pick<SuggestionEvidence, 'senderName' | 'senderHandle' | 'conversationName'> {
  const metadata = recordFromUnknown(sourceMetadata);
  const text = (key: string): string | null => {
    const value = metadata[key];
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const normalized = String(value).trim();
    return normalized.length > 0 ? normalized : null;
  };
  if (source === 'telegram') {
    const username = text('tg_username');
    return {
      senderName: text('tg_sender_name'),
      senderHandle: username ? telegramHandle(username) : null,
      conversationName: text('tg_chat_title'),
    };
  }
  if (source === 'slack') {
    return {
      senderName: text('slack_sender_name'),
      senderHandle: null,
      conversationName: text('slack_channel_name'),
    };
  }
  if (source === 'email') {
    const name = emailSenderLabel(metadata);
    const email = emailSenderAddress(metadata);
    return {
      senderName: name,
      senderHandle: email,
      conversationName: text('subject'),
    };
  }
  return { senderName: null, senderHandle: null, conversationName: null };
}

export async function loadBundle(
  ctx: SuggestionContext,
  id: string,
): Promise<SuggestionBundle | null> {
  await ctx.ensureMember();
  const rows = await ctx.db
    .select()
    .from(agentSuggestions)
    .where(and(eq(agentSuggestions.id, id), suggestionVisibilityPredicate(ctx.teamId, ctx.userId)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const bundles = await hydrateBundles(ctx, [row]);
  return bundles[0] ?? null;
}

async function hydrateBundles(
  ctx: SuggestionContext,
  rows: (typeof agentSuggestions.$inferSelect)[],
  inspectEvidence = false,
): Promise<SuggestionBundle[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const [items, evidence, persistedEvidenceRefs] = await Promise.all([
    ctx.db
      .select()
      .from(agentSuggestionItems)
      .where(inArray(agentSuggestionItems.suggestionId, ids))
      .orderBy(
        asc(agentSuggestionItems.suggestionId),
        asc(agentSuggestionItems.createdAt),
        asc(agentSuggestionItems.id),
      ),
    ctx.db
      .select({
        id: agentSuggestionEvidence.id,
        suggestionId: agentSuggestionEvidence.suggestionId,
        teamId: agentSuggestionEvidence.teamId,
        rawEventId: agentSuggestionEvidence.rawEventId,
        quote: agentSuggestionEvidence.quote,
        metadata: agentSuggestionEvidence.metadata,
        createdAt: agentSuggestionEvidence.createdAt,
        occurredAt: rawEvents.occurredAt,
        contentText: rawEvents.contentText,
        source: rawEvents.source,
        sourceMetadata: rawEvents.sourceMetadata,
        authorUserId: rawEvents.authorUserId,
        visibility: rawEvents.visibility,
        visibilityOwnerUserId: rawEvents.visibilityOwnerUserId,
        visibilityUserIds: rawEvents.visibilityUserIds,
        senderTimelineName: users.name,
      })
      .from(agentSuggestionEvidence)
      .innerJoin(
        rawEvents,
        and(
          eq(rawEvents.id, agentSuggestionEvidence.rawEventId),
          rawEventVisibilityPredicate(ctx.teamId, ctx.userId),
          rawEventIsActive(),
        ),
      )
      .leftJoin(users, eq(users.id, rawEvents.authorUserId))
      .where(inArray(agentSuggestionEvidence.suggestionId, ids))
      .orderBy(asc(agentSuggestionEvidence.suggestionId), asc(agentSuggestionEvidence.createdAt)),
    ctx.db
      .select({
        suggestionId: agentSuggestionEvidence.suggestionId,
        rawEventId: agentSuggestionEvidence.rawEventId,
      })
      .from(agentSuggestionEvidence)
      .where(
        and(
          eq(agentSuggestionEvidence.teamId, ctx.teamId),
          inArray(agentSuggestionEvidence.suggestionId, ids),
        ),
      ),
  ]);
  const payloads = items.map((item) =>
    normalizeLifecyclePayload({
      ...item,
      proposedPayload: recordFromUnknown(item.proposedPayload),
    }),
  );
  const [boardLabels, entityNamesById] = await Promise.all([
    boardPayloadLabelsForPayloads(ctx, payloads),
    approvalEntityNamesForPayloads(ctx, payloads),
  ]);
  const displayItems = await Promise.all(
    items.map(async (item) => ({
      ...item,
      proposedPayload: resolveParentObjectRef(
        resolveApprovalEntityLabels(
          await resolveBoardItemRefs(
            ctx,
            await resolvePayloadMemberRefs(
              ctx,
              normalizeLifecyclePayload({
                ...item,
                proposedPayload: recordFromUnknown(item.proposedPayload),
              }),
              {
                includeLabels: true,
              },
            ),
            { includeLabels: true, requireUnique: false, labels: boardLabels },
          ),
          entityNamesById,
        ),
        entityNamesById,
      ),
    })),
  );
  const itemsBySuggestion = new Map<string, (typeof agentSuggestionItems.$inferSelect)[]>();
  for (const item of displayItems) {
    const existing = itemsBySuggestion.get(item.suggestionId) ?? [];
    existing.push(item);
    itemsBySuggestion.set(item.suggestionId, existing);
  }
  const evidenceBySuggestion = new Map<string, typeof evidence>();
  for (const ev of evidence) {
    const existing = evidenceBySuggestion.get(ev.suggestionId) ?? [];
    existing.push(ev);
    evidenceBySuggestion.set(ev.suggestionId, existing);
  }
  const persistedEvidenceIdsBySuggestion = new Map<string, string[]>();
  for (const ref of persistedEvidenceRefs) {
    const existing = persistedEvidenceIdsBySuggestion.get(ref.suggestionId) ?? [];
    existing.push(ref.rawEventId);
    persistedEvidenceIdsBySuggestion.set(ref.suggestionId, existing);
  }
  return rows.flatMap((row) => {
    const suggestionItems = itemsBySuggestion.get(row.id) ?? [];
    const suggestionEvidence = evidenceBySuggestion.get(row.id) ?? [];
    const visibleEvidenceIds = new Set(suggestionEvidence.map((item) => item.rawEventId));
    const isPackBacked =
      typeof recordFromUnknown(row.metadata).evidence_pack_fingerprint === 'string';
    const persistedEvidenceIds = persistedEvidenceIdsBySuggestion.get(row.id) ?? [];
    const packAudienceMismatch = isPackBacked
      ? suggestionEvidence.some(
          (event) =>
            !rawEventSupportsAudience(event, {
              visibility: row.visibility,
              visibilityOwnerUserId: row.visibilityOwnerUserId,
              visibilityUserIds: row.visibilityUserIds,
            }),
        )
      : false;
    const packEvidenceChanged = isPackBacked
      ? suggestionEvidence.some((event) => {
          const expectedFingerprint = recordFromUnknown(
            event.metadata,
          ).evidence_content_fingerprint;
          return (
            typeof expectedFingerprint === 'string' &&
            expectedFingerprint !== evidenceContentFingerprint(event)
          );
        })
      : false;
    const hasUnavailableEvidence = isPackBacked
      ? persistedEvidenceIds.length === 0 ||
        persistedEvidenceIds.some((id) => !visibleEvidenceIds.has(id)) ||
        packAudienceMismatch
      : suggestionItems.some((item) =>
          itemEvidenceRawEventIds(item.metadata).some((id) => !visibleEvidenceIds.has(id)),
        );
    return hasUnavailableEvidence
      ? []
      : [toBundle(row, suggestionItems, suggestionEvidence, packEvidenceChanged, inspectEvidence)];
  });
}

export async function listSuggestions(
  ctx: SuggestionContext,
  opts: {
    status?: SuggestionListStatus;
    boardId?: string;
    limit?: number;
    cursor?: string | null;
    itemIds?: string[];
    projectId?: string | undefined;
    decisionOnly?: boolean | undefined;
    /** Only bundles with a pending item of one of these kinds. */
    targetKinds?: TargetKind[];
    bundleKind?: string;
  } = {},
): Promise<SuggestionBundle[]> {
  await ctx.ensureMember();
  const status = opts.status ?? 'pending';
  const conditions = [suggestionVisibilityPredicate(ctx.teamId, ctx.userId)];
  if (opts.itemIds) conditions.push(captureItemsPredicate(ctx, opts.itemIds));
  const filteredItem =
    opts.projectId || opts.decisionOnly
      ? and(
          eq(agentSuggestionItems.teamId, ctx.teamId),
          status === 'pending'
            ? eq(agentSuggestionItems.status, 'pending')
            : status === 'failed'
              ? eq(agentSuggestionItems.status, 'failed')
              : status === 'resolved'
                ? sql`${agentSuggestionItems.status} NOT IN ('pending', 'failed')`
                : sql`${agentSuggestionItems.status} <> 'failed'`,
          opts.boardId
            ? sql`${agentSuggestionItems.proposedPayload}->>'boardId' = ${opts.boardId}`
            : undefined,
          opts.decisionOnly
            ? sql`(
            ${agentSuggestionItems.proposedPayload}->>'type' = 'decision'
            OR ${agentSuggestionItems.proposedPayload}->>'objectType' = 'decision'
            OR EXISTS (SELECT 1 FROM ${entities} WHERE ${entities.teamId} = ${ctx.teamId}
              AND ${entities.id} = ${agentSuggestionItems.targetId} AND ${entities.type} = 'decision')
          )`
            : undefined,
          opts.projectId
            ? sql`(
            ${agentSuggestionItems.targetId} = ${opts.projectId}::uuid
            OR ${agentSuggestionItems.proposedPayload}->>'parentObjectId' = ${opts.projectId}
            OR ${agentSuggestionItems.proposedPayload}->>'projectId' = ${opts.projectId}
            OR EXISTS (
              SELECT 1 FROM agent_suggestion_items AS sibling
              WHERE sibling.team_id = ${ctx.teamId}::uuid AND sibling.suggestion_id = ${agentSuggestionItems.suggestionId}
              AND sibling.target_kind = 'object_relationship'
              AND sibling.status IN ('pending', 'accepted')
              AND (
                (sibling.proposed_payload->>'fromRef' = ${agentSuggestionItems.proposedPayload}->>'localRef'
                  AND sibling.proposed_payload->>'toEntityId' = ${opts.projectId})
                OR
                (sibling.proposed_payload->>'toRef' = ${agentSuggestionItems.proposedPayload}->>'localRef'
                  AND sibling.proposed_payload->>'fromEntityId' = ${opts.projectId})
              )
            )
            OR ${agentSuggestionItems.proposedPayload}->>'primaryProjectId' = ${opts.projectId}
            OR ${agentSuggestionItems.metadata}->>'project_id' = ${opts.projectId}
            OR EXISTS (SELECT 1 FROM ${entityRelationships}
              WHERE ${entityRelationships.teamId} = ${ctx.teamId}
              AND ((${entityRelationships.fromEntityId} = ${agentSuggestionItems.targetId} AND ${entityRelationships.toEntityId} = ${opts.projectId}::uuid)
                OR (${entityRelationships.toEntityId} = ${agentSuggestionItems.targetId} AND ${entityRelationships.fromEntityId} = ${opts.projectId}::uuid)))
          )`
            : undefined,
        )
      : undefined;
  if (filteredItem) {
    conditions.push(
      exists(
        ctx.db
          .select({ id: agentSuggestionItems.id })
          .from(agentSuggestionItems)
          .where(and(eq(agentSuggestionItems.suggestionId, agentSuggestions.id), filteredItem)),
      ),
    );
  }
  if (opts.bundleKind)
    conditions.push(sql`${agentSuggestions.metadata} ->> 'kind' = ${opts.bundleKind}`);
  if (opts.boardId)
    conditions.push(
      exists(
        ctx.db
          .select({ id: agentSuggestionItems.id })
          .from(agentSuggestionItems)
          .where(
            and(
              eq(agentSuggestionItems.teamId, ctx.teamId),
              eq(agentSuggestionItems.suggestionId, agentSuggestions.id),
              eq(agentSuggestionItems.targetKind, 'board_membership'),
              sql`${agentSuggestionItems.proposedPayload}->>'boardId' = ${opts.boardId}`,
            ),
          ),
      ),
    );
  if (status === 'pending') {
    conditions.push(
      inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
      pendingItemExistsPredicate(opts.targetKinds),
    );
  } else if (status === 'resolved') {
    conditions.push(
      or(
        inArray(agentSuggestions.status, ['accepted', 'rejected', 'superseded']),
        and(
          eq(agentSuggestions.status, 'partially_resolved'),
          isNotNull(agentSuggestions.resolvedAt),
        ),
      ),
    );
  } else if (status === 'failed') {
    conditions.push(failedItemExistsPredicate());
  } else {
    conditions.push(nonFailedItemExistsPredicate());
  }
  const decoded = decodeCursor(opts.cursor);
  if (opts.cursor && !decoded) throw new Error('Invalid cursor');
  // Cursors carry millisecond timestamps; bundles created in one statement differ only in
  // microseconds, so order and compare at the cursor's precision.
  const createdAtMs = sql`date_trunc('milliseconds', ${agentSuggestions.createdAt})`;
  const cursorSql = decoded
    ? sql`(${createdAtMs}, ${agentSuggestions.id}) < (${decoded.at}::timestamptz, ${decoded.id}::uuid)`
    : undefined;
  if (cursorSql) conditions.push(cursorSql);
  const rows = await ctx.db
    .select()
    .from(agentSuggestions)
    .where(and(...conditions))
    .orderBy(desc(createdAtMs), desc(agentSuggestions.id))
    .limit(Math.min(Math.max(opts.limit ?? 100, 1), 200));
  const bundles = await hydrateBundles(ctx, rows);
  if (!filteredItem || rows.length === 0) return bundles;
  const matching = await ctx.db
    .select({ id: agentSuggestionItems.id })
    .from(agentSuggestionItems)
    .where(
      and(
        filteredItem,
        inArray(
          agentSuggestionItems.suggestionId,
          rows.map((row) => row.id),
        ),
      ),
    );
  const matches = new Set(matching.map((row) => row.id));
  return bundles.map((bundle) => ({
    ...bundle,
    items: bundle.items.filter((item) => matches.has(item.id)),
  }));
}

export async function listPendingSuggestions(
  ctx: SuggestionContext,
  opts: { targetKinds?: TargetKind[]; bundleKind?: string } = {},
): Promise<SuggestionBundle[]> {
  return listSuggestions(ctx, { ...opts, status: 'pending' });
}

export async function listPendingSuggestionsForObject(
  ctx: SuggestionContext,
  objectId: string,
): Promise<SuggestionBundle[]> {
  await ctx.ensureMember();
  const trimmed = objectId.trim();
  if (!trimmed) return [];
  const rows = await ctx.db
    .select()
    .from(agentSuggestions)
    .where(
      and(
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
        inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
        pendingItemExistsPredicate(),
        exists(
          ctx.db
            .select({ id: agentSuggestionItems.id })
            .from(agentSuggestionItems)
            .where(
              and(
                eq(agentSuggestionItems.suggestionId, agentSuggestions.id),
                eq(agentSuggestionItems.teamId, ctx.teamId),
                inArray(agentSuggestionItems.status, ['pending', 'accepted']),
                or(
                  eq(agentSuggestionItems.targetId, trimmed),
                  eq(agentSuggestionItems.resultId, trimmed),
                  sql`${agentSuggestionItems.proposedPayload}::text LIKE ${likePattern(trimmed)} ESCAPE '\\'`,
                  exists(
                    ctx.db
                      .select({ id: boardItems.id })
                      .from(boardItems)
                      .innerJoin(boardsTable, eq(boardItems.boardId, boardsTable.id))
                      .where(
                        and(
                          eq(boardItems.teamId, ctx.teamId),
                          eq(boardItems.entityId, trimmed),
                          isNull(boardItems.archivedAt),
                          isNull(boardsTable.archivedAt),
                          sql`${boardItems.id}::text = ${agentSuggestionItems.proposedPayload} ->> 'boardItemId'`,
                        ),
                      ),
                  ),
                ),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(agentSuggestions.createdAt), desc(agentSuggestions.id))
    .limit(100);
  return hydrateBundles(ctx, rows);
}

export async function getApprovalItemCounts(
  ctx: SuggestionContext,
  opts: { itemIds?: string[] } = {},
): Promise<ApprovalItemCounts> {
  await ctx.ensureMember();
  const countEvidence = alias(agentSuggestionEvidence, 'approval_count_evidence');
  const countEvent = alias(rawEvents, 'approval_count_event');
  const hasPackEvidence = exists(
    ctx.db
      .select({ id: countEvidence.id })
      .from(countEvidence)
      .where(
        and(
          eq(countEvidence.teamId, ctx.teamId),
          eq(countEvidence.suggestionId, agentSuggestions.id),
        ),
      ),
  );
  const eventSupportsSuggestionAudience = or(
    and(eq(agentSuggestions.visibility, 'team'), eq(countEvent.visibility, 'team')),
    and(
      eq(agentSuggestions.visibility, 'private'),
      isNotNull(agentSuggestions.visibilityOwnerUserId),
      or(
        eq(countEvent.visibility, 'team'),
        and(
          eq(countEvent.visibility, 'private'),
          or(
            eq(countEvent.authorUserId, agentSuggestions.visibilityOwnerUserId),
            eq(countEvent.visibilityOwnerUserId, agentSuggestions.visibilityOwnerUserId),
          ),
        ),
        and(
          eq(countEvent.visibility, 'specific_users'),
          sql`COALESCE(${agentSuggestions.visibilityOwnerUserId}::uuid = ANY(${countEvent.visibilityUserIds}), false)`,
        ),
      ),
    ),
    and(
      eq(agentSuggestions.visibility, 'specific_users'),
      sql`cardinality(COALESCE(${agentSuggestions.visibilityUserIds}, ARRAY[]::uuid[])) > 0`,
      or(
        eq(countEvent.visibility, 'team'),
        and(
          eq(countEvent.visibility, 'private'),
          sql`COALESCE(${agentSuggestions.visibilityUserIds}, ARRAY[]::uuid[]) <@ ARRAY_REMOVE(ARRAY[${countEvent.authorUserId}, ${countEvent.visibilityOwnerUserId}]::uuid[], NULL)`,
        ),
        and(
          eq(countEvent.visibility, 'specific_users'),
          sql`COALESCE(${agentSuggestions.visibilityUserIds}, ARRAY[]::uuid[]) <@ COALESCE(${countEvent.visibilityUserIds}, ARRAY[]::uuid[])`,
        ),
      ),
    ),
  );
  const hasInvalidPackEvidence = exists(
    ctx.db
      .select({ id: countEvidence.id })
      .from(countEvidence)
      .leftJoin(
        countEvent,
        and(eq(countEvent.id, countEvidence.rawEventId), eq(countEvent.teamId, ctx.teamId)),
      )
      .where(
        and(
          eq(countEvidence.teamId, ctx.teamId),
          eq(countEvidence.suggestionId, agentSuggestions.id),
          or(
            isNull(countEvent.id),
            sql`COALESCE(${countEvent.sourceMetadata} ->> 'deleted', 'false') = 'true'`,
            sql`NOT (${eventSupportsSuggestionAudience})`,
          ),
        ),
      ),
  );
  const packEvidenceIsAvailable = or(
    sql`COALESCE(jsonb_typeof(${agentSuggestions.metadata} -> 'evidence_pack_fingerprint') <> 'string', true)`,
    and(hasPackEvidence, sql`NOT (${hasInvalidPackEvidence})`),
  );
  const countRows = await ctx.db
    .select({
      status: agentSuggestionItems.status,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.teamId, ctx.teamId),
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
        isNull(agentSuggestionItems.resolvedAt),
        or(
          and(
            eq(agentSuggestionItems.status, 'pending'),
            inArray(agentSuggestions.status, ['pending', 'partially_resolved']),
          ),
          eq(agentSuggestionItems.status, 'failed'),
        ),
        packEvidenceIsAvailable,
        opts.itemIds ? captureItemsPredicate(ctx, opts.itemIds) : undefined,
      ),
    )
    .groupBy(agentSuggestionItems.status);
  return {
    pending: countRows.find((row) => row.status === 'pending')?.count ?? 0,
    failed: countRows.find((row) => row.status === 'failed')?.count ?? 0,
  };
}

export async function inspectSuggestionEvidence(
  ctx: SuggestionContext,
  itemId: string,
): Promise<SuggestionEvidenceChange[] | null> {
  await ctx.ensureMember();
  const [row] = await ctx.db
    .select({ suggestion: agentSuggestions })
    .from(agentSuggestionItems)
    .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionItems.suggestionId))
    .where(
      and(
        eq(agentSuggestionItems.id, itemId),
        isNull(agentSuggestionItems.resolvedAt),
        suggestionVisibilityPredicate(ctx.teamId, ctx.userId),
      ),
    )
    .limit(1);
  if (!row) return null;
  const [bundle] = await hydrateBundles(ctx, [row.suggestion], true);
  return bundle?.items.find((item) => item.id === itemId)?.evidenceChanges ?? null;
}
