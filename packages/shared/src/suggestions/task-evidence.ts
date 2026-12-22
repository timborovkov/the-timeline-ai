import {
  agentSuggestionEvidence,
  agentSuggestionItems,
  agentSuggestions,
  entities,
  rawEvents,
} from '@timeline/db';
import { and, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';

import { UUID_RE } from '#src/identifiers.js';
import type { CreateObjectInput } from '#src/objects/index.js';
import { recordFromUnknown } from '#src/objects/row.js';
import { MAINTAINED_RECORD_FIELDS, type MaintainedRecordField } from '#src/objects/types.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { uuid } from '#src/suggestions/kinds/fields.js';
import type { objectUpdatePayload } from '#src/suggestions/kinds/object.js';
import { rawEventIsActive } from '#src/visibility.js';

export async function acceptedConversationTaskEvidence(
  ctx: SuggestionContext,
  rawEventIds: readonly string[],
) {
  await ctx.ensureMember();
  const ids = [...new Set(rawEventIds)].filter((id) => UUID_RE.test(id));
  if (!ids.length) return { reports: [], plans: [] };
  const activeTasks = and(
    eq(entities.teamId, ctx.teamId),
    eq(entities.type, 'task'),
    isNull(entities.archivedAt),
    isNull(entities.mergedIntoId),
  );
  const visibleSources = and(
    eq(rawEvents.teamId, ctx.teamId),
    eq(rawEvents.visibility, 'team'),
    inArray(rawEvents.id, ids),
    rawEventIsActive(),
  );
  const [reports, plans] = await Promise.all([
    ctx.db
      .selectDistinct({ taskId: entities.id, rawEventId: rawEvents.id })
      .from(agentSuggestionEvidence)
      .innerJoin(rawEvents, eq(rawEvents.id, agentSuggestionEvidence.rawEventId))
      .innerJoin(agentSuggestions, eq(agentSuggestions.id, agentSuggestionEvidence.suggestionId))
      .innerJoin(agentSuggestionItems, eq(agentSuggestionItems.suggestionId, agentSuggestions.id))
      .innerJoin(entities, eq(entities.id, agentSuggestionItems.resultId))
      .where(
        and(
          activeTasks,
          visibleSources,
          eq(agentSuggestionEvidence.teamId, ctx.teamId),
          eq(agentSuggestions.teamId, ctx.teamId),
          eq(agentSuggestions.visibility, 'team'),
          eq(agentSuggestionItems.teamId, ctx.teamId),
          eq(agentSuggestionItems.targetKind, 'task'),
          eq(agentSuggestionItems.operation, 'create'),
          eq(agentSuggestionItems.status, 'accepted'),
          isNotNull(agentSuggestionItems.resolvedAt),
          sql`(${agentSuggestionItems.metadata} -> 'evidence_raw_event_ids') ? (${rawEvents.id}::text)`,
        ),
      ),
    ctx.db
      .select({ taskId: entities.id, rawEventId: rawEvents.id })
      .from(entities)
      .innerJoin(rawEvents, eq(entities.plannedDateEvidenceId, rawEvents.id))
      .where(and(activeTasks, visibleSources, isNotNull(entities.plannedDate))),
  ]);
  return { reports, plans };
}

async function getVerifiedTaskClaim(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  evidenceRecord: unknown,
  value: string | null | undefined,
  strict = true,
) {
  if (value === undefined) return undefined;
  const evidence = recordFromUnknown(evidenceRecord);
  if (Object.keys(evidence).length === 0) return undefined;
  if (value !== evidence.value) return undefined;
  const parsed = z
    .object({
      rawEventId: uuid,
      contextRawEventId: uuid.optional(),
      identityRawEventId: uuid.optional(),
      assertedAt: z.iso.datetime(),
    })
    .parse(evidence);
  const requiredIds = [
    ...new Set([
      parsed.rawEventId,
      ...(parsed.contextRawEventId ? [parsed.contextRawEventId] : []),
      ...(parsed.identityRawEventId ? [parsed.identityRawEventId] : []),
    ]),
  ];
  const sourceRows = await ctx.db
    .select({ id: rawEvents.id, occurredAt: rawEvents.occurredAt })
    .from(rawEvents)
    .innerJoin(agentSuggestionEvidence, eq(agentSuggestionEvidence.rawEventId, rawEvents.id))
    .where(
      and(
        eq(agentSuggestionEvidence.teamId, ctx.teamId),
        eq(agentSuggestionEvidence.suggestionId, item.suggestionId),
        eq(rawEvents.teamId, ctx.teamId),
        inArray(rawEvents.id, requiredIds),
        eq(rawEvents.visibility, 'team'),
        rawEventIsActive(),
      ),
    )
    .for('share');
  const source = sourceRows.find((entry) => entry.id === parsed.rawEventId);
  const assertedAt = new Date(parsed.assertedAt);
  if (
    new Set(sourceRows.map((entry) => entry.id)).size !== requiredIds.length ||
    !source ||
    assertedAt > source.occurredAt
  )
    if (strict) throw new Error('Task field evidence is no longer available');
    else return undefined;
  return { rawEventId: parsed.rawEventId, assertedAt };
}

export function getPlannedDateEvidence(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  value: string | null | undefined,
  strict = true,
) {
  return getVerifiedTaskClaim(
    ctx,
    item,
    recordFromUnknown(item.metadata).planned_date_evidence,
    value,
    strict,
  );
}

export async function getTaskFieldEvidence(
  ctx: SuggestionContext,
  item: typeof agentSuggestionItems.$inferSelect,
  proposed: Pick<z.infer<typeof objectUpdatePayload>, MaintainedRecordField>,
  strict = true,
): Promise<NonNullable<CreateObjectInput['taskFieldEvidence']>> {
  const evidence = recordFromUnknown(recordFromUnknown(item.metadata).task_field_evidence);
  const verified: NonNullable<CreateObjectInput['taskFieldEvidence']> = {};
  for (const field of MAINTAINED_RECORD_FIELDS) {
    const claim = await getVerifiedTaskClaim(ctx, item, evidence[field], proposed[field], strict);
    if (claim) verified[field] = claim;
  }
  return verified;
}
