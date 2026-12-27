import type { Db } from '@timeline/db';
import type { conversationReview, evidencePacks, withTeam } from '@timeline/shared';

import type { RawEventRow } from '#src/workers/suggestions/common.js';
import type { SuggestionBundleOutput } from '#src/workers/suggestions/schemas.js';

/** A message body from later in an email thread, at its original time. */
export interface EmailThreadStatement {
  id: string;
  contentText: string;
  occurredAt: Date;
}

export interface ConversationEvidence {
  window: conversationReview.ConversationEvidenceEvent[];
  linkedContext: conversationReview.ConversationLinkedContextEvent[];
  completeEmailIds?: ReadonlySet<string>;
  reviewedLaterEmailIds?: ReadonlySet<string>;
  emailChronologyLookahead?: readonly EmailThreadStatement[];
}

/**
 * What one extraction reads and how its outcome is recorded. A job handler
 * builds exactly one per extraction; the pipeline stages read it instead of
 * branching on the job type.
 */
export interface ExtractionSource {
  anchor: RawEventRow;
  teamId: string;
  modelId: string;
  /** Base model version; audited communication extends it with its policy versions. */
  modelVersion: string;
  /** Surrounding conversation evidence, or null when the anchor is read on its own. */
  conversation: ConversationEvidence | null;
  /** The anchor alone is the source: event-local plan checks apply. */
  singleEvent: boolean;
  /** An existing object the extraction is confined to. */
  focusObjectId: string | null;
  /** Fails instead of recording a skip when the anchor cannot carry this source. */
  rejectSkippedAnchor?: (reason: 'visibility' | 'integration') => never;
  alreadyExtracted: (modelVersion: string) => boolean;
  /** Whether an explicit Slack merge request is honoured, and whether review continues after it. */
  explicitMerge: { continueAfterMerge: boolean } | null;
  pendingAmendments: boolean;
  packInput: (
    text: string,
  ) => Pick<evidencePacks.BuildEvidencePackInput, 'objectId' | 'documentChunks'>;
  /** The pack row id that carries the anchor's full text. */
  anchorPackId: string;
  draftInstructions: string;
  selectDrafts?: (
    scope: ReturnType<typeof withTeam>,
    bundles: SuggestionBundleOutput[],
  ) => Promise<SuggestionBundleOutput[]>;
  preservePersonEmails: boolean;
  /** The pack holds unrelated sources, so a proposal keeps only the rows its items cite. */
  citedEvidenceOnly?: boolean;
  /** Rechecked around inference and before each write; a stale source stops publishing. */
  isCurrent?: (db: Db) => Promise<boolean>;
  dedupe: {
    documentChunkId: string | null;
    rawEventId: string | null;
    conversationKey: string | null;
    includeItems: boolean;
  };
  proposalMetadata: Record<string, unknown>;
  settle?: (db: Db, proposalsCreated: number, modelVersion: string) => Promise<void>;
}

export interface ExtractionRun {
  anchor: RawEventRow;
  teamId: string;
  modelId: string;
  modelVersion: string;
}
