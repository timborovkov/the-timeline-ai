import type { Db } from '@timeline/db';
import { evidencePacks, type suggestions } from '@timeline/shared';

import { stampSuggestionMetadata, truncate } from '#src/workers/suggestions/common.js';
import type { SuggestionEvidenceSources } from '#src/workers/suggestions/deps.js';
import type { SuggestionBundleOutput } from '#src/workers/suggestions/schemas.js';

/** Validates every item's pack citations; the bundle's evidence is the whole pack. */
export function evidenceForPackBundle(
  bundle: SuggestionBundleOutput,
  pack: evidencePacks.EvidencePack,
): suggestions.SuggestionEvidenceInput[] {
  const packItems = new Map(pack.items.map((item) => [item.id, item]));
  const citedIds = new Set<string>();
  for (const item of bundle.items) {
    const ids = item.evidenceRawEventIds ?? [];
    if (
      ids.length === 0 ||
      ids.some((id) => {
        const packItem = packItems.get(id);
        return !packItem || packItem.contentText.trim().length === 0;
      })
    ) {
      throw new Error(
        'suggestions: every proposed item must cite evidence-pack rows that contain non-empty content',
      );
    }
    for (const id of ids) citedIds.add(id);
  }
  return pack.items.map((item) => ({
    rawEventId: item.rawEventId,
    quote: truncate(item.contentText, 500),
    metadata: {
      // The store checks this fingerprint against the raw event's text; a chunk's
      // currency is checked against its document version instead.
      ...(item.document
        ? {
            document_id: item.document.documentId,
            document_version_id: item.document.documentVersionId,
            document_chunk_id: item.document.chunkId,
          }
        : { evidence_content_fingerprint: item.contentFingerprint }),
      evidence_pack_version: pack.version,
      evidence_pack_fingerprint: pack.fingerprint,
      evidence_pack_role: item.role,
      evidence_pack_rank: item.rank,
      evidence_surface: item.surface,
      evidence_pack_cited: citedIds.has(item.id),
    },
  }));
}

/** Cited pack row ids, as the raw events the store keeps as evidence. */
export function packRawEventIds(
  ids: readonly string[],
  pack: evidencePacks.EvidencePack,
): string[] {
  return [...new Set(ids.map((id) => pack.items.find((item) => item.id === id)?.rawEventId ?? id))];
}

export async function stampEvidencePackFailure(
  db: Db,
  rawEventId: string,
  errorReason: 'prompt_budget' | 'citation_validation',
  pack: evidencePacks.EvidencePack,
): Promise<void> {
  await stampSuggestionMetadata(db, rawEventId, {
    cross_source_evidence_pack: {
      status: 'failed',
      error_reason: errorReason,
      version: pack.version,
      policy_version: pack.policyVersion,
      fingerprint: pack.fingerprint,
      metrics: pack.metrics,
    },
  });
}

/** Builds the proposal pack and records its outcome on the raw event; a failed build fails the job. */
export async function buildProposalEvidencePack(
  db: Db,
  scope: Parameters<typeof evidencePacks.buildEvidencePack>[0],
  buildPack: SuggestionEvidenceSources['buildPack'],
  rawEventId: string,
  input: Omit<evidencePacks.BuildEvidencePackInput, 'purpose' | 'anchorRawEventIds'>,
): Promise<evidencePacks.EvidencePack> {
  let pack: evidencePacks.EvidencePack;
  try {
    pack = await buildPack(scope, {
      ...input,
      purpose: 'proposal',
      anchorRawEventIds: [rawEventId],
    });
  } catch (error) {
    await stampSuggestionMetadata(db, rawEventId, {
      cross_source_evidence_pack: {
        status: 'failed',
        error_reason:
          error instanceof evidencePacks.EvidencePackError
            ? error.code
            : error instanceof Error
              ? error.name
              : 'evidence_pack_failure',
      },
    });
    throw error;
  }
  await stampSuggestionMetadata(db, rawEventId, {
    cross_source_evidence_pack: {
      version: pack.version,
      policy_version: pack.policyVersion,
      fingerprint: pack.fingerprint,
      metrics: pack.metrics,
    },
  });
  return pack;
}
