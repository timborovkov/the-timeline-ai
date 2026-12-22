import { isHumanCommunication } from '#src/workers/communication-policy.js';
import type { RawEventRow } from '#src/workers/suggestions/common.js';

/**
 * How the anchor's content is read. Meeting transcripts, website imports and
 * human communication arrive through the same jobs as other events, so they
 * are profiles of the anchor rather than separate sources.
 */
export function sourceProfile(row: RawEventRow) {
  const meta =
    row.sourceMetadata && typeof row.sourceMetadata === 'object'
      ? (row.sourceMetadata as Record<string, unknown>)
      : {};
  const meetingTranscript = row.source === 'meeting';
  const humanCommunication = isHumanCommunication(row.source);
  return {
    meta,
    meetingTranscript,
    humanCommunication,
    audited: humanCommunication || meetingTranscript,
    websiteImport:
      row.source === 'web' &&
      (meta.firstRunWebsiteScan === true || typeof meta.websiteId === 'string'),
  };
}

export type SourceProfile = ReturnType<typeof sourceProfile>;
