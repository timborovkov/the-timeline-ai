import type { Db } from '@timeline/db';
import { type evidencePacks, suggestions, type withTeam } from '@timeline/shared';

import type { preparePendingTaskAmendments } from '#src/workers/suggestions/amendments.js';
import type { RawEventRow } from '#src/workers/suggestions/common.js';
import type { SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { packRawEventIds } from '#src/workers/suggestions/evidence.js';
import {
  itemCanonicalName,
  normalizeSuggestionItemPayload,
} from '#src/workers/suggestions/payload.js';
import { endpointKeyForItem } from '#src/workers/suggestions/relationships.js';
import type { ExtractionSource } from '#src/workers/suggestions/sources/types.js';
import type { finalizeProposalBundles } from '#src/workers/suggestions/stages/finalize.js';
import type { GroundingClaims } from '#src/workers/suggestions/stages/grounding.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

type PendingAmendment = Awaited<ReturnType<typeof preparePendingTaskAmendments>>[number];
type FinalizedProposals = Awaited<ReturnType<typeof finalizeProposalBundles>>;

// Bundle and item fields the model sometimes repeats inside a record payload.
const ITEM_ONLY_FIELDS = [
  'title',
  'description',
  'evidenceRawEventIds',
  'grounding',
  'verdict',
  'coverage',
  'sourceDraftId',
  'operation',
  'targetKind',
  'targetId',
  'summary',
  'reason',
  'confidence',
] as const;

/**
 * Publishes the proposals and selected amendments, recording pending items for
 * record maintenance. Stops early, reporting `current: false`, when the source
 * stops being current between writes.
 */
export async function persistProposals(
  db: Db,
  scope: ReturnType<typeof withTeam>,
  input: {
    source: ExtractionSource;
    row: RawEventRow;
    modelVersion: string;
    state: SuggestionJobState;
    proposalsCreated: number;
    finalized: FinalizedProposals;
    evidenceByBundle: suggestions.SuggestionEvidenceInput[][];
    claims: GroundingClaims;
    semanticEvidenceByTitle: Map<string, { rawEventId: string; quote: string }[]>;
    evidencePack: evidencePacks.EvidencePack;
    objects: WorkspaceObjects;
    selectedAmendments: PendingAmendment[];
    currentAmendments: () => Promise<PendingAmendment[]>;
  },
): Promise<{ proposalsCreated: number; current: boolean }> {
  const { source, row, modelVersion, state, evidenceByBundle, semanticEvidenceByTitle } = input;
  const { evidencePack, selectedAmendments } = input;
  const { bundles, groundingReview } = input.finalized;
  const { matchingEntityRows } = input.objects;
  const {
    plannedDates: verifiedPlannedDates,
    relationships: verifiedRelationships,
    taskClaims: verifiedTaskClaims,
  } = input.claims;
  let { proposalsCreated } = input;
  const objectTypeById = new Map(matchingEntityRows.map((entity) => [entity.id, entity.type]));

  if (selectedAmendments.length) {
    // An amendment is a full pending-item snapshot, so publishing another write
    // to the same object in this attempt could restore stale fields.
    const amendedKeys = new Set(
      selectedAmendments
        .flatMap((candidate) => candidate.proposal.items.map((item) => endpointKeyForItem(item)))
        .filter((key): key is string => key !== null),
    );
    if (
      bundles.some((bundle) =>
        bundle.items.some((item) => {
          const key = endpointKeyForItem(item);
          return key !== null && amendedKeys.has(key);
        }),
      )
    )
      throw new Error('Communication proposals overlap a pending amendment');
    const current = await input.currentAmendments();
    if (
      selectedAmendments.some(
        (candidate) =>
          JSON.stringify(candidate.proposal) !==
          JSON.stringify(current.find((row) => row.id === candidate.id)?.proposal),
      )
    )
      throw new Error('Pending communication amendment changed during inference');
  }
  const titles = bundles.filter((bundle) => bundle.items.length).map((bundle) => bundle.title);
  for (const [bundleIndex, bundle] of bundles.entries()) {
    if (bundle.items.length === 0) continue;
    if (source.isCurrent && !(await source.isCurrent(db))) {
      return { proposalsCreated, current: false };
    }
    const bundleDedupe = suggestions.suggestionDedupeKey({
      documentChunkId: source.dedupe.documentChunkId,
      rawEventId: source.dedupe.rawEventId,
      conversationKey: source.dedupe.conversationKey,
      title: bundle.title,
      items: source.dedupe.includeItems ? bundle.items : null,
      // A key without items is only as distinct as its title. When one run repeats a
      // title, name the proposed records too, so neither bundle replaces the other.
      ...(!source.dedupe.includeItems &&
      titles.indexOf(bundle.title) !== titles.lastIndexOf(bundle.title)
        ? {
            records: bundle.items
              .map((item) => `${item.targetKind}:${item.targetId ?? itemCanonicalName(item)}`)
              .sort(),
          }
        : {}),
    });
    const evidence = evidenceByBundle[bundleIndex] ?? [];
    const groundedEvidenceIds = new Set(
      bundle.items.flatMap((item) => {
        if (!item.auditId) return [];
        const plan = verifiedPlannedDates.get(item.auditId);
        const fields = Object.values(verifiedTaskClaims.get(item.auditId) ?? {});
        return [
          ...packRawEventIds(item.evidenceRawEventIds ?? [], evidencePack),
          ...(verifiedRelationships.get(item.auditId)?.rawEventIds ?? []),
          ...[...fields, ...(plan ? [plan] : [])].flatMap((claim) => [
            claim.rawEventId,
            ...(claim.contextRawEventId ? [claim.contextRawEventId] : []),
            ...(claim.identityRawEventId ? [claim.identityRawEventId] : []),
          ]),
        ];
      }),
    );
    const verifiedQuotes = new Map(
      bundle.items
        .flatMap((item) => (item.auditId ? (input.claims.quotes.get(item.auditId) ?? []) : []))
        .map((entry) => [entry.rawEventId, entry.quote] as const)
        .reverse(),
    );
    const groundedEvidence = [...groundedEvidenceIds]
      .filter((id) => !evidence.some((entry) => entry.rawEventId === id))
      .map((id) => ({ rawEventId: id, quote: verifiedQuotes.get(id) ?? null }));
    const suggestion = await scope.suggestions.createOrMergeSuggestionBundle({
      maintenanceLease: state.maintenanceLease,
      source: 'background',
      title: bundle.title,
      summary: bundle.summary ?? null,
      reason: bundle.reason ?? null,
      confidence: bundle.confidence,
      dedupeKey: bundleDedupe,
      visibility: row.visibility,
      visibilityOwnerUserId: null,
      visibilityUserIds: null,
      evidence: [
        ...evidence,
        ...groundedEvidence,
        ...(semanticEvidenceByTitle.get(bundle.title) ?? []),
      ],
      metadata: {
        suggestion_model_version: modelVersion,
        ...(groundingReview?.unverified[bundleIndex]?.length
          ? {
              unverified_grounding: groundingReview.unverified[bundleIndex].map((entry) => ({
                omitted: entry.omitted,
                fields: entry.fields,
              })),
            }
          : // An explicit clean verdict is what may lift an earlier hold; other
            // writers to this bundle (such as association amendments) never do.
            groundingReview
            ? { grounding_verified: true }
            : {}),
        evidence_pack_version: evidencePack.version,
        evidence_pack_policy_version: evidencePack.policyVersion,
        evidence_pack_fingerprint: evidencePack.fingerprint,
        evidence_pack_metrics: evidencePack.metrics,
        ...source.proposalMetadata,
      },
      items: bundle.items.map((item, index) => {
        const proposedPayload = normalizeSuggestionItemPayload(
          item,
          item.targetKind === 'object' && item.operation !== 'create'
            ? (objectTypeById.get(item.targetId ?? '') ?? null)
            : null,
        );
        // The model sometimes nests item fields inside a record payload. They
        // are not record fields, and automatic approval rejects unknown keys.
        const misplacedDescription =
          item.targetKind === 'task' || item.targetKind === 'object'
            ? proposedPayload.description
            : undefined;
        if (item.targetKind === 'task' || item.targetKind === 'object')
          for (const field of ITEM_ONLY_FIELDS) Reflect.deleteProperty(proposedPayload, field);
        const relationshipEvidence = item.auditId
          ? verifiedRelationships.get(item.auditId)
          : undefined;
        const taskFieldEvidence = item.auditId ? verifiedTaskClaims.get(item.auditId) : undefined;
        const plannedDateEvidence = item.auditId
          ? verifiedPlannedDates.get(item.auditId)
          : undefined;
        return {
          operation: item.operation,
          targetKind: item.targetKind,
          targetId: item.targetId ?? null,
          title: item.title,
          description:
            item.description ??
            (typeof misplacedDescription === 'string' ? misplacedDescription.slice(0, 500) : null),
          dedupeKey: suggestions.suggestionDedupeKey({
            documentChunkId: source.dedupe.documentChunkId,
            rawEventId: source.dedupe.rawEventId,
            bundleDedupe,
            index,
            operation: item.operation,
            targetKind: item.targetKind,
            targetId: item.targetId ?? null,
            title: item.title,
            proposedPayload,
          }),
          proposedPayload,
          ...(relationshipEvidence ? { relationshipEvidence } : {}),
          ...(taskFieldEvidence ? { taskFieldEvidence } : {}),
          ...(plannedDateEvidence ? { plannedDateEvidence } : {}),
          evidenceRawEventIds: packRawEventIds(
            [...(item.evidenceRawEventIds ?? []), ...(relationshipEvidence?.rawEventIds ?? [])],
            evidencePack,
          ),
        };
      }),
    });
    for (const item of suggestion.items) {
      if (item.status === 'pending') state.recordMaintenanceCandidates?.add(item.id);
    }
    if (suggestion.status === 'pending' || suggestion.status === 'partially_resolved') {
      proposalsCreated += 1;
    }
  }

  for (const amendment of selectedAmendments) {
    const updated = await scope.suggestions.createOrMergeSuggestionBundle(amendment.proposal);
    for (const item of updated.items) {
      if (item.status === 'pending') state.recordMaintenanceCandidates?.add(item.id);
    }
    proposalsCreated++;
  }
  return { proposalsCreated, current: true };
}
