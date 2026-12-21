import { rawEvents } from '@timeline/db';
import { and, inArray } from 'drizzle-orm';

import { UUID_RE } from '#src/identifiers.js';
import { recordFromUnknown } from '#src/objects/row.js';
import { type SourceRef, validateSourceRefs } from '#src/reconciliation/core.js';
import type { SuggestionContext } from '#src/suggestions/context.js';
import { suggestionDedupeKey } from '#src/suggestions/dedupe-key.js';
import { stringPayloadValue } from '#src/suggestions/pending-identity.js';
import { rawEventVisibilityPredicate } from '#src/suggestions/predicates.js';
import { rawEventIsActive } from '#src/visibility.js';

export interface SourceRefValidationMetadata {
  ok: true;
  source_ref_count: number;
}

export function normalizedStringSet(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

export function sourceRefsFromUnknown(value: unknown): SourceRef[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    const ref = recordFromUnknown(item);
    const source = stringPayloadValue(ref, 'source');
    if (!source) return [];
    return [
      {
        source,
        rawEventId: stringPayloadValue(ref, 'rawEventId'),
        evidenceId: stringPayloadValue(ref, 'evidenceId'),
        associationId: stringPayloadValue(ref, 'associationId'),
        outputId: stringPayloadValue(ref, 'outputId'),
        sourcePayloadRef: stringPayloadValue(ref, 'sourcePayloadRef'),
      },
    ];
  });
}

export function sourceRefMetadataForRawEvent(sourceRefs: SourceRef[], rawEventId: string) {
  const ref = sourceRefs.find((candidate) => candidate.rawEventId === rawEventId);
  if (!ref) return {};
  return {
    reconciliation_source_ref: ref,
    ...(ref.sourcePayloadRef ? { reconciliation_source_payload_ref: ref.sourcePayloadRef } : {}),
  };
}

export function suggestionEvidenceMetadata(
  metadata: Record<string, unknown> | undefined,
  sourceRefs: SourceRef[],
  rawEventId: string,
): Record<string, unknown> {
  return {
    ...(metadata ?? {}),
    ...sourceRefMetadataForRawEvent(sourceRefs, rawEventId),
  };
}

export function stringArrayFromUnknown(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : [];
}

export function itemEvidenceRawEventIds(metadata: unknown): string[] {
  return [
    ...new Set(
      stringArrayFromUnknown(recordFromUnknown(metadata).evidence_raw_event_ids).filter((id) =>
        UUID_RE.test(id),
      ),
    ),
  ];
}

export function evidenceContentFingerprints(metadata: unknown): Record<string, string> {
  const value = recordFromUnknown(metadata).evidence_content_fingerprints;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => UUID_RE.test(entry[0]) && typeof entry[1] === 'string',
    ),
  );
}

export function evidenceContentFingerprint(row: {
  contentText: string | null;
  occurredAt: Date;
}): string {
  return suggestionDedupeKey({
    contentText: row.contentText?.trim() ?? null,
    occurredAt: row.occurredAt.toISOString(),
  });
}

export function sourceRefValidationMetadata(sourceRefs: SourceRef[]): SourceRefValidationMetadata {
  const validation = validateSourceRefs(sourceRefs);
  if (!validation.ok) {
    throw new Error(`Invalid suggestion source refs: ${validation.errors.join('; ')}`);
  }
  return { ok: true, source_ref_count: sourceRefs.length };
}

export async function validateEvidenceVisible(
  ctx: SuggestionContext,
  rawEventIds: string[],
): Promise<void> {
  // Fail closed with a clear error before postgres.js rejects undefined bindings.
  if (rawEventIds.some((id) => typeof id !== 'string' || id.trim().length === 0)) {
    throw new Error('Suggestion evidence must reference a raw event id');
  }
  const ids = Array.from(new Set(rawEventIds));
  if (ids.length === 0) return;
  const rows = await ctx.db
    .select({ id: rawEvents.id })
    .from(rawEvents)
    .where(
      and(
        inArray(rawEvents.id, ids),
        rawEventVisibilityPredicate(ctx.teamId, ctx.userId),
        rawEventIsActive(),
      ),
    );
  if (rows.length !== ids.length) {
    throw new Error('Suggestion evidence must reference visible events in this team');
  }
}
