import type { Db } from '@timeline/db';
import { integrations } from '@timeline/shared';

import {
  isCommunicationIntegrationEvent,
  stampSuggestionMetadata,
} from '#src/workers/suggestions/common.js';
import type { ExtractionSource } from '#src/workers/suggestions/sources/types.js';

/**
 * Settles sources that must not reach the model: restricted anchors and
 * structured integration rows are recorded as skipped, and a source the same
 * model version already extracted is left alone. Returns whether to continue.
 */
export async function preflightSource(
  db: Db,
  source: ExtractionSource,
  modelVersion: string,
): Promise<boolean> {
  const row = source.anchor;
  if (row.visibility !== 'team') {
    source.rejectSkippedAnchor?.('visibility');
    await stampSuggestionMetadata(db, row.id, {
      suggestions_skipped_at: new Date().toISOString(),
      suggestions_skipped_reason: `visibility=${row.visibility}`,
      suggestion_model_version: modelVersion,
    });
    return false;
  }
  if (
    row.source === 'integration' &&
    (source.rejectSkippedAnchor || !isCommunicationIntegrationEvent(row))
  ) {
    source.rejectSkippedAnchor?.('integration');
    await stampSuggestionMetadata(db, row.id, {
      suggestions_skipped_at: new Date().toISOString(),
      suggestions_skipped_reason:
        integrations.integrationExtractSkipReason({ sourceMetadata: row.sourceMetadata }) ??
        'integration_structured_source',
      suggestion_model_version: modelVersion,
    });
    return false;
  }
  return !source.alreadyExtracted(modelVersion);
}
