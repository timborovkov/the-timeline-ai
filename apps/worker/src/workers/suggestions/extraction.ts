import { withTeam } from '@timeline/shared';
import { UnrecoverableError } from 'bullmq';

import { COMMUNICATION_AUDIT_VERSION } from '#src/workers/communication-audit.js';
import { COMMUNICATION_POLICY_VERSION } from '#src/workers/communication-policy.js';
import { preparePendingTaskAmendments } from '#src/workers/suggestions/amendments.js';
import { PSEUDO_USER, truncate } from '#src/workers/suggestions/common.js';
import type { SuggestionDeps, SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { relationshipDedupeContextForTeam } from '#src/workers/suggestions/relationships.js';
import { sourceProfile } from '#src/workers/suggestions/sources/profile.js';
import type { ExtractionSource } from '#src/workers/suggestions/sources/types.js';
import { auditCommunicationDrafts } from '#src/workers/suggestions/stages/audit.js';
import {
  bundleEvidence,
  validateUnauditedDrafts,
} from '#src/workers/suggestions/stages/citations.js';
import { draftProposals } from '#src/workers/suggestions/stages/draft.js';
import { buildSourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';
import { proposeExplicitMerge } from '#src/workers/suggestions/stages/explicit-merge.js';
import { finalizeProposalBundles } from '#src/workers/suggestions/stages/finalize.js';
import {
  emptyGroundingClaims,
  prepareProposalGrounding,
} from '#src/workers/suggestions/stages/grounding.js';
import { normalizeDrafts } from '#src/workers/suggestions/stages/normalize.js';
import { persistProposals } from '#src/workers/suggestions/stages/persist.js';
import { loadPlanningContext } from '#src/workers/suggestions/stages/planning-context.js';
import { preflightSource } from '#src/workers/suggestions/stages/preflight.js';
import { buildSourcePrompt } from '#src/workers/suggestions/stages/prompt.js';
import { loadWorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

/**
 * Runs one source through the proposal pipeline: load context, build the
 * evidence pack and prompt, draft, check or validate, normalize, apply the
 * check's verdicts, persist, then let the source record its outcome. Returns
 * the number of proposals created or updated.
 */
export async function runSuggestionExtraction(
  deps: SuggestionDeps,
  source: ExtractionSource,
  state: SuggestionJobState,
): Promise<number> {
  const { anchor: row, teamId, modelId, conversation } = source;
  const profile = sourceProfile(row);
  const modelVersion = profile.audited
    ? `${source.modelVersion}-${COMMUNICATION_POLICY_VERSION}-${COMMUNICATION_AUDIT_VERSION}`
    : source.modelVersion;
  const rawEventId = row.id;
  const text = row.contentText?.trim();
  if (!text) throw new UnrecoverableError(`raw event ${rawEventId} has no content_text`);
  if (!(await preflightSource(deps.db, source, modelVersion))) return 0;

  const objects = await loadWorkspaceObjects(deps.db, {
    teamId,
    row,
    text,
    conversation,
    focusObjectId: source.focusObjectId,
  });
  if (!objects) return 0;

  const scope = withTeam(deps.db, teamId, PSEUDO_USER, {
    skipMembershipCheck: true,
  });
  let proposalsCreated = 0;
  if (
    source.explicitMerge &&
    (await proposeExplicitMerge(scope, {
      row,
      text,
      profile,
      activeAuthorUserId: objects.activeAuthorUserId,
      modelVersion,
      state,
    }))
  ) {
    if (!source.explicitMerge.continueAfterMerge) return 1;
    proposalsCreated = 1;
  }

  const pack = await buildSourceEvidencePack(deps, scope, { source, text, objects });
  const planning = await loadPlanningContext(deps.db, scope, {
    teamId,
    row,
    text,
    conversation,
    objects,
  });
  const prompt = await buildSourcePrompt(deps.db, {
    row,
    text,
    profile,
    conversation,
    objects,
    pack,
    planning,
  });
  let draftBundles = await draftProposals(deps.models.chat, {
    profile,
    modelId,
    prompt,
    sourceInstructions: source.draftInstructions,
    packRowIds: pack.evidencePack.items
      .filter((item) => item.contentText.trim())
      .map((item) => item.id),
  });
  if (source.isCurrent && !(await source.isCurrent(deps.db))) return 0;

  const relationshipDedupe = await relationshipDedupeContextForTeam(deps.db, teamId);
  const evidenceEventIds = [
    ...new Set([rawEventId, ...(conversation?.window.map((event) => event.id) ?? [])]),
  ];
  const quoteByEventId = new Map<string, string>([
    [rawEventId, truncate(text, 500)],
    ...(conversation?.window.map(
      (event) => [event.id, truncate(event.contentText, 500)] as const,
    ) ?? []),
  ]);
  const amendmentArgs = {
    db: deps.db,
    teamId,
    scope,
    qualified: planning.qualifiedHubs,
    relationshipDedupe,
    evidenceEventIds,
    quoteByEventId,
    evidenceText: planning.evidenceText,
  };
  const amendmentCandidates = source.pendingAmendments
    ? await preparePendingTaskAmendments(amendmentArgs)
    : [];
  let selectedAmendments = amendmentCandidates;
  if (profile.audited) {
    const audited = await auditCommunicationDrafts(deps.models.audit, {
      row,
      text,
      profile,
      modelId,
      prompt,
      drafts: draftBundles,
      amendmentCandidates,
      objects,
      pack,
      planning,
    });
    draftBundles = audited.bundles;
    selectedAmendments = audited.selectedAmendments;
    if (source.isCurrent && !(await source.isCurrent(deps.db))) return 0;
  }

  const modelBundles = source.selectDrafts
    ? await source.selectDrafts(scope, draftBundles)
    : draftBundles;
  if (!profile.audited) {
    await validateUnauditedDrafts(
      { db: deps.db, reviewEvidence: deps.models.reviewEvidence },
      scope,
      {
        rawEventId,
        modelId,
        bundles: modelBundles,
        pack,
        singleEventText: source.singleEvent ? text : null,
        eventLocalPlans:
          source.singleEvent && !profile.websiteImport
            ? {
                text,
                timezone: planning.settings.defaultTimezone,
                occurredAt: row.occurredAt,
                authorUserId: objects.activeAuthorUserId,
              }
            : null,
      },
    );
  }
  const normalized = await normalizeDrafts(deps, scope, {
    teamId,
    rawEventId,
    text,
    audited: profile.audited,
    preservePersonEmails: source.preservePersonEmails,
    bundles: modelBundles,
    objects,
    planning,
  });
  const grounded = profile.audited
    ? prepareProposalGrounding({
        row,
        text,
        conversation,
        pack,
        hubs: planning.hubRows,
        members: objects.memberRows,
      }).ground(normalized.matchingRowsForCreates, normalized.enrichedBundles)
    : { bundles: normalized.enrichedBundles, claims: emptyGroundingClaims() };
  const finalized = await finalizeProposalBundles(scope, {
    row,
    text,
    prompt,
    audited: profile.audited,
    conversation,
    groundedBundles: grounded.bundles,
    claims: grounded.claims,
    auditedBaseline: normalized.auditedBaseline,
    matchingRowsForCreates: normalized.matchingRowsForCreates,
    relationshipDedupe,
    objects,
    pack,
    planning,
  });
  const packEvidence = await bundleEvidence(
    deps.db,
    rawEventId,
    finalized.bundles,
    pack.evidencePack,
  );
  const evidenceByBundle = source.citedEvidenceOnly
    ? packEvidence.map((rows) => rows.filter((row) => row.metadata?.evidence_pack_cited === true))
    : packEvidence;
  const persisted = await persistProposals(deps.db, scope, {
    source,
    row,
    modelVersion,
    state,
    proposalsCreated,
    finalized,
    evidenceByBundle,
    claims: grounded.claims,
    semanticEvidenceByTitle: normalized.semanticEvidenceByTitle,
    evidencePack: pack.evidencePack,
    objects,
    selectedAmendments,
    currentAmendments: () => preparePendingTaskAmendments(amendmentArgs),
  });
  if (!persisted.current) return persisted.proposalsCreated;

  await source.settle?.(deps.db, persisted.proposalsCreated, modelVersion);
  return persisted.proposalsCreated;
}
