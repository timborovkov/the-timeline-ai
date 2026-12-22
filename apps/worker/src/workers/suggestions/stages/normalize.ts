import { getEnv, suggestions, type withTeam } from '@timeline/shared';

import type { CleanupObjectRow } from '#src/workers/suggestions/common.js';
import {
  type CreateNameOccupancy,
  loadCreateNameOccupancy,
  normalizeBundleAgainstExistingObjects,
  preserveDocumentPersonEmails,
  rowsMatchingProposedCreates,
} from '#src/workers/suggestions/create-identity.js';
import type { SuggestionDeps } from '#src/workers/suggestions/deps.js';
import {
  aliasesForRow,
  enrichTaskSuggestionItems,
  itemCanonicalName,
  itemCreateType,
  lifecycleStatusTypeForPayload,
  normalizeLifecycleStatus,
} from '#src/workers/suggestions/payload.js';
import type { SuggestionBundleOutput } from '#src/workers/suggestions/schemas.js';
import type { PlanningContext } from '#src/workers/suggestions/stages/planning-context.js';
import type { WorkspaceObjects } from '#src/workers/suggestions/stages/workspace-objects.js';

/**
 * Normalizes checked drafts against existing records: lifecycle statuses,
 * person emails, semantic identity for translated creates, create/update
 * resolution and task classification.
 */
export async function normalizeDrafts(
  deps: Pick<SuggestionDeps, 'db' | 'models'>,
  scope: ReturnType<typeof withTeam>,
  input: {
    teamId: string;
    rawEventId: string;
    text: string;
    audited: boolean;
    preservePersonEmails: boolean;
    bundles: SuggestionBundleOutput[];
    objects: WorkspaceObjects;
    planning: PlanningContext;
  },
) {
  const { teamId, rawEventId, text, bundles: modelBundles } = input;
  const { matchingEntityRows } = input.objects;
  const { objectRowsForMatching, evidenceText } = input.planning;
  const auditedBaseline = input.audited ? structuredClone(modelBundles) : [];
  for (const bundle of auditedBaseline)
    for (const item of bundle.items) {
      const objectType = matchingEntityRows.find((object) => object.id === item.targetId)?.type;
      const type = lifecycleStatusTypeForPayload(item, item.proposedPayload, objectType);
      if (type && typeof item.proposedPayload.status === 'string')
        item.proposedPayload.status = normalizeLifecycleStatus(item.proposedPayload.status, type);
    }
  if (input.preservePersonEmails) preserveDocumentPersonEmails(modelBundles, text);
  const [matchingRowsForCreates, nameOccupancy]: [CleanupObjectRow[], CreateNameOccupancy[]] =
    modelBundles.length > 0
      ? await Promise.all([
          rowsMatchingProposedCreates(deps.db, teamId, modelBundles, objectRowsForMatching),
          loadCreateNameOccupancy(deps.db, teamId, modelBundles),
        ])
      : [objectRowsForMatching, []];
  const mergeSemanticCandidate = (candidate: CleanupObjectRow, name: string) => {
    const index = matchingRowsForCreates.findIndex((row) => row.id === candidate.id);
    const existing = index >= 0 ? matchingRowsForCreates[index] : undefined;
    const merged = {
      ...(existing ?? candidate),
      aliases: [
        ...new Set([
          ...(existing ? aliasesForRow(existing) : []),
          ...aliasesForRow(candidate),
          name,
        ]),
      ],
    };
    if (index >= 0) matchingRowsForCreates[index] = merged;
    else matchingRowsForCreates.push(merged);
  };
  const semanticEvidenceByTitle = new Map<string, { rawEventId: string; quote: string }[]>();
  // Resolve translated creates against contextual evidence before create/update normalization.
  for (const bundle of modelBundles)
    for (const item of bundle.items) {
      if (
        item.operation !== 'create' ||
        item.targetKind !== 'object' ||
        !['project', 'company'].includes(itemCreateType(item))
      )
        continue;
      const subject = {
        id: 'candidate',
        type: itemCreateType(item),
        canonicalName: itemCanonicalName(item),
        aliases: item.proposedPayload.aliases,
        metadata: item.proposedPayload.metadata,
      };
      if (suggestions.resolveObjectIdentity(subject, matchingRowsForCreates).kind !== 'new')
        continue;
      const candidates = await scope.engineMaintenance.identityCandidates(subject, {
        includeArchived: false,
      });
      if (getEnv().QDRANT_URL && getEnv().OPENROUTER_API_KEY) {
        for (const candidate of await scope.engineMaintenance.semanticCandidates(
          `${subject.canonicalName} ${text.slice(0, 2000)}`,
          { includeArchived: false },
        ))
          if (!candidates.some((row) => row.id === candidate.id)) candidates.push(candidate);
      }
      if (!candidates.length) continue;
      const evidence = await scope.engineMaintenance.identityEvidence(
        candidates.map((row) => row.id),
      );
      evidence.push({ objectId: 'candidate', rawEventId, text });
      const resolution = await suggestions.resolveSemanticIdentity(
        { subject, candidates, evidence },
        { chatStructured: deps.models.chat },
      );
      if (resolution.kind === 'ambiguous') {
        // Preserve the candidate set for review instead of silently treating it as a new identity.
        for (const candidate of candidates.filter((row) =>
          resolution.candidateIds.includes(row.id),
        )) {
          mergeSemanticCandidate(candidate, subject.canonicalName);
        }
      }
      if (resolution.kind === 'existing') {
        semanticEvidenceByTitle.set(bundle.title, [
          ...(semanticEvidenceByTitle.get(bundle.title) ?? []),
          ...(resolution.citations ?? []),
        ]);
        const candidate = candidates.find((row) => row.id === resolution.objectId);
        if (!candidate) continue;
        // The proposal still requires approval; this alias only normalizes this extraction.
        mergeSemanticCandidate(candidate, subject.canonicalName);
      }
    }
  const extractedBundles = modelBundles.map((bundle) =>
    normalizeBundleAgainstExistingObjects(
      bundle,
      matchingRowsForCreates,
      evidenceText,
      nameOccupancy,
    ),
  );
  const enrichedBundles = await enrichTaskSuggestionItems({
    bundles: extractedBundles,
    projects: matchingEntityRows
      .filter((entity) => entity.type === 'project')
      .map((project) => ({ id: project.id, name: project.name, aliases: project.aliases })),
    classify: deps.models.classifyTasks,
  });
  return { auditedBaseline, matchingRowsForCreates, semanticEvidenceByTitle, enrichedBundles };
}
