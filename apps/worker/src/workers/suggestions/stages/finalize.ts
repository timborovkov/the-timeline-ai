import { suggestions, type withTeam } from '@timeline/shared';

import {
  communicationGroundingDegradations,
  markUnverifiedGrounding,
} from '#src/workers/communication-audit.js';
import {
  type CleanupObjectRow,
  PSEUDO_USER,
  type RawEventRow,
} from '#src/workers/suggestions/common.js';
import { repairRelationshipBundle } from '#src/workers/suggestions/create-identity.js';
import { aliasesForRow, normalizeSuggestionItemPayload } from '#src/workers/suggestions/payload.js';
import {
  filterExistingRelationshipItems,
  type relationshipDedupeContextForTeam,
} from '#src/workers/suggestions/relationships.js';
import type {
  SuggestionBundleOutput,
  SuggestionItemOutput,
} from '#src/workers/suggestions/schemas.js';
import type { ConversationEvidence } from '#src/workers/suggestions/sources/types.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';
import type { GroundingClaims } from '#src/workers/suggestions/stages/grounding.js';
import type { PlanningContext } from '#src/workers/suggestions/stages/planning-context.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

/**
 * Enriches grounded proposals for review: derived company affiliations, hub
 * routing, lifecycle and relationship cleanup, and the grounding verdict for
 * audited communication.
 */
export async function finalizeProposalBundles(
  scope: ReturnType<typeof withTeam>,
  input: {
    row: RawEventRow;
    text: string;
    prompt: string;
    audited: boolean;
    conversation: ConversationEvidence | null;
    groundedBundles: SuggestionBundleOutput[];
    claims: GroundingClaims;
    auditedBaseline: SuggestionBundleOutput[];
    matchingRowsForCreates: CleanupObjectRow[];
    relationshipDedupe: Awaited<ReturnType<typeof relationshipDedupeContextForTeam>>;
    objects: WorkspaceObjects;
    pack: SourceEvidencePack;
    planning: PlanningContext;
  },
) {
  const { row, text, prompt, groundedBundles, auditedBaseline, matchingRowsForCreates } = input;
  const { relationshipDedupe, conversation } = input;
  const auditedSource = input.audited;
  const { matchingEntityRows } = input.objects;
  const { packSources } = input.pack;
  const { evidenceText, qualifiedHubs, hubRows, relatedOpenWork } = input.planning;
  // Derive affiliations only from retained identity proposals and visible source evidence.
  // This scoped, unique domain resolution is deterministic, not a model relationship claim.
  for (const bundle of groundedBundles) {
    for (const facet of [...bundle.items]) {
      if (
        facet.targetKind !== 'identity_facet' ||
        facet.proposedPayload.kind !== 'email' ||
        typeof facet.proposedPayload.value !== 'string'
      )
        continue;
      const email = facet.proposedPayload.value;
      if (
        !evidenceText.toLowerCase().includes(email.toLowerCase()) ||
        !prompt.toLowerCase().includes(email.toLowerCase())
      )
        continue;
      const candidates = await scope.engineMaintenance.affiliationCandidates(PSEUDO_USER, [email]);
      const result = suggestions.resolveCompanyAffiliation([email], candidates.companies);
      if (result.kind !== 'existing') continue;
      const from =
        typeof facet.proposedPayload.entityId === 'string'
          ? { fromEntityId: facet.proposedPayload.entityId }
          : typeof facet.proposedPayload.entityRef === 'string'
            ? { fromRef: facet.proposedPayload.entityRef }
            : null;
      if (!from) continue;
      bundle.items.push({
        operation: 'create',
        targetKind: 'object_relationship',
        title: 'Link company affiliation',
        proposedPayload: { ...from, toEntityId: result.objectId, kind: 'related' },
        ...(facet.evidenceRawEventIds ? { evidenceRawEventIds: facet.evidenceRawEventIds } : {}),
      });
    }
  }
  let routedBundles: ReturnType<
    typeof suggestions.attachUniqueHubsToBundles<SuggestionItemOutput>
  > = groundedBundles;
  if (!auditedSource) {
    routedBundles = suggestions.attachUniqueHubsToBundles({
      bundles: groundedBundles,
      qualified: qualifiedHubs,
    });
  } else {
    const containerHubs = suggestions.qualifyWorkspaceContainerHubs({
      hubs: hubRows,
      sourceMetadata: row.sourceMetadata,
      conversationText: [
        text,
        ...(conversation?.window ?? []).map((event) => event.contentText),
        ...(conversation?.linkedContext ?? []).map((event) => event.contentText),
      ].join('\n'),
    });
    if (containerHubs) {
      routedBundles = groundedBundles.flatMap((bundle) =>
        bundle.items.every(
          (item) =>
            item.operation === 'create' &&
            item.targetKind === 'task' &&
            !item.proposedPayload.parentObjectId &&
            !item.proposedPayload.createProjectName,
        )
          ? suggestions.attachUniqueHubsToBundles({ bundles: [bundle], qualified: containerHubs })
          : [bundle],
      );
    }
  }
  const deduplicatedRelationshipAuditIds = new Set<string>();
  const finalBundles = suggestions
    .stripAmbiguousLifecycleUpdates({
      bundles: suggestions.stampUniqueWorkItemAliasesOntoBundles({
        bundles: routedBundles,
        text: evidenceText,
      }),
      verifiedLifecycleAuditIds: [...input.claims.lifecycleAuditIds],
      relatedOpenWorkIds: relatedOpenWork.map((work) => work.id),
      relatedOpenWork,
      sourceEvidence: [
        ...packSources,
        { contentText: text, occurredAt: row.occurredAt, source: row.source },
      ],
    })
    .map((bundle) => {
      const deduplicated = filterExistingRelationshipItems(
        bundle as SuggestionBundleOutput,
        relationshipDedupe,
      );
      const retained = new Set(deduplicated.items.map((item) => item.auditId));
      for (const item of bundle.items)
        if (
          item.targetKind === 'object_relationship' &&
          item.auditId &&
          !retained.has(item.auditId)
        )
          deduplicatedRelationshipAuditIds.add(item.auditId);
      return repairRelationshipBundle(deduplicated, relationshipDedupe.resolveName);
    });
  // Strict for automatic approval, graceful for review: a claim the verifier could
  // not substantiate is left out and its bundle drops to low confidence with a
  // note, instead of failing every proposal from the conversation.
  const groundingBaseline = auditedBaseline.map((bundle) => ({
    ...bundle,
    items: bundle.items.filter(
      (item) => !item.auditId || !deduplicatedRelationshipAuditIds.has(item.auditId),
    ),
  }));
  const groundingReview = auditedSource
    ? markUnverifiedGrounding(
        groundingBaseline,
        finalBundles,
        communicationGroundingDegradations(
          groundingBaseline,
          finalBundles.map((bundle) => ({
            ...bundle,
            items: bundle.items.map((item) => ({
              ...item,
              proposedPayload: normalizeSuggestionItemPayload(
                item,
                matchingEntityRows.find((object) => object.id === item.targetId)?.type,
              ),
            })),
          })),
          matchingRowsForCreates
            .filter((object) => object.type === 'project')
            .map((object) => ({
              id: object.id,
              name: object.canonicalName,
              aliases: aliasesForRow(object),
            })),
        ),
      )
    : null;
  const bundles = groundingReview?.bundles ?? finalBundles;
  return { bundles, groundingReview };
}
