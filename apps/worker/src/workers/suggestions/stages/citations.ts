import type { Db } from '@timeline/db';
import type { evidencePacks, suggestions, withTeam } from '@timeline/shared';

import { qualifyPersonAndProjectCreates } from '#src/workers/suggestions/create-identity.js';
import type { SuggestionModels } from '#src/workers/suggestions/deps.js';
import {
  collapseRepeatedEventCreates,
  verifyEventLocalPlans,
} from '#src/workers/suggestions/event-local.js';
import {
  evidenceForPackBundle,
  stampEvidencePackFailure,
} from '#src/workers/suggestions/evidence.js';
import type { SuggestionBundleOutput } from '#src/workers/suggestions/schemas.js';
import type { SourceEvidencePack } from '#src/workers/suggestions/stages/evidence-pack.js';

/**
 * Checks drafts that skipped the communication audit: every citation names a
 * pack row, person and project creates have confirmed evidence, and a single
 * event's plans match what it says.
 */
export async function validateUnauditedDrafts(
  deps: { db: Db; reviewEvidence: SuggestionModels['reviewEvidence'] },
  scope: ReturnType<typeof withTeam>,
  input: {
    rawEventId: string;
    modelId: string;
    bundles: SuggestionBundleOutput[];
    pack: SourceEvidencePack;
    /** The text of a source read as one event, whose repeated creates collapse into one. */
    singleEventText: string | null;
    eventLocalPlans: Parameters<typeof verifyEventLocalPlans>[1];
  },
): Promise<void> {
  const { rawEventId, modelId, bundles: modelBundles } = input;
  const { evidencePack, packSources } = input.pack;
  try {
    for (const bundle of modelBundles) evidenceForPackBundle(bundle, evidencePack);
  } catch (error) {
    await stampEvidencePackFailure(deps.db, rawEventId, 'citation_validation', evidencePack);
    throw error;
  }
  await qualifyPersonAndProjectCreates(
    modelBundles,
    packSources,
    scope.objects.findActiveObjectsByNameOrAlias,
    deps.reviewEvidence,
    modelId,
  );
  if (input.singleEventText !== null)
    collapseRepeatedEventCreates(modelBundles, input.singleEventText);
  verifyEventLocalPlans(modelBundles, input.eventLocalPlans);
}

/** Resolves each final bundle's citations to pack evidence; a citation outside the pack fails the extraction. */
export async function bundleEvidence(
  db: Db,
  rawEventId: string,
  bundles: Parameters<typeof evidenceForPackBundle>[0][],
  evidencePack: evidencePacks.EvidencePack,
): Promise<suggestions.SuggestionEvidenceInput[][]> {
  try {
    return bundles.map((bundle) => evidenceForPackBundle(bundle, evidencePack));
  } catch (error) {
    await stampEvidencePackFailure(db, rawEventId, 'citation_validation', evidencePack);
    throw error;
  }
}
