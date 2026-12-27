import type { RawEventRow } from '#src/workers/suggestions/common.js';
import type { ExtractionRun, ExtractionSource } from '#src/workers/suggestions/sources/types.js';

/** Several reports one agent or webhook credential sent, read together but judged one by one. */
export function agentReportsSource(
  run: ExtractionRun,
  batch: { reviewId: string; key: string; reports: RawEventRow[] },
): ExtractionSource {
  return {
    ...run,
    conversation: {
      window: batch.reports.map((report) => ({
        id: report.id,
        occurredAt: report.occurredAt,
        authorUserId: report.authorUserId,
        contentText: report.contentText?.trim() ?? '',
        sourceMetadata: report.sourceMetadata,
      })),
      linkedContext: [],
    },
    singleEvent: false,
    focusObjectId: null,
    // The review only hands over reports it has not settled.
    alreadyExtracted: () => false,
    explicitMerge: null,
    pendingAmendments: true,
    packInput: () => ({}),
    anchorPackId: run.anchor.id,
    draftInstructions:
      ' The conversation window is a batch of separate status reports from one automated sender, not a dialogue. Judge every report on its own by the rules above, including the earlier ones, and cite the report that supports each item. Use one bundle per piece of work and never combine unrelated reports. When a later report in the batch supersedes an earlier one, propose only the latest state.',
    preservePersonEmails: false,
    citedEvidenceOnly: true,
    dedupe: {
      documentChunkId: null,
      rawEventId: null,
      conversationKey: batch.key,
      // The key outlives the batch, so a title alone would merge unrelated proposals.
      includeItems: true,
    },
    // Deliberately not \`conversation_review_id\`: proposals sharing one supersede each
    // other as a continuing conversation, and unrelated reports must not.
    proposalMetadata: { agent_report_review_id: batch.reviewId },
  };
}
