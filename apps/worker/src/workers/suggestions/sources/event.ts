import { extractionSettled, stampSuggestionMetadata } from '#src/workers/suggestions/common.js';
import { sourceProfile } from '#src/workers/suggestions/sources/profile.js';
import type { ExtractionRun, ExtractionSource } from '#src/workers/suggestions/sources/types.js';

/** One captured event read on its own: a note, voice capture, webhook delivery, meeting or website import. */
export function eventSource(run: ExtractionRun): ExtractionSource {
  const { meta } = sourceProfile(run.anchor);
  const hasSettledExtraction = extractionSettled(meta);
  return {
    ...run,
    conversation: null,
    singleEvent: true,
    focusObjectId: null,
    alreadyExtracted: (modelVersion) =>
      meta.suggestion_model_version === modelVersion ||
      (!hasSettledExtraction && meta.suggestion_pre_extract_model_version === modelVersion),
    explicitMerge: { continueAfterMerge: false },
    pendingAmendments: true,
    packInput: () => ({}),
    anchorPackId: run.anchor.id,
    draftInstructions: '',
    preservePersonEmails: false,
    dedupe: {
      documentChunkId: null,
      rawEventId: run.anchor.id,
      conversationKey: null,
      includeItems: true,
    },
    proposalMetadata: {},
    settle: (db, proposalsCreated, modelVersion) =>
      stampSuggestionMetadata(
        db,
        run.anchor.id,
        hasSettledExtraction
          ? {
              suggestion_model_version: modelVersion,
              suggestions_extracted_at: new Date().toISOString(),
              ...(proposalsCreated === 0
                ? { cross_source_evidence_no_action_reason: 'model_no_action' }
                : {}),
            }
          : {
              suggestion_pre_extract_model_version: modelVersion,
              suggestions_pre_extracted_at: new Date().toISOString(),
              ...(proposalsCreated === 0
                ? { cross_source_evidence_no_action_reason: 'model_no_action' }
                : {}),
            },
      ),
  };
}
