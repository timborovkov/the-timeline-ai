import { conversationReviews, type Db, ingestWebhooks, rawEvents } from '@timeline/db';
import { isBillingAdmissionError } from '@timeline/shared/billing';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';

import {
  log,
  makeModelVersion,
  type RawEventRow,
  recordFromUnknown,
  stampSuggestionMetadata,
} from '#src/workers/suggestions/common.js';
import type { SuggestionDeps, SuggestionJobState } from '#src/workers/suggestions/deps.js';
import { runSuggestionExtraction } from '#src/workers/suggestions/extraction.js';
import { agentReportsSource } from '#src/workers/suggestions/sources/agent-reports.js';
import { eventSource } from '#src/workers/suggestions/sources/event.js';

/**
 * Agents and webhooks report many small updates. A proposal pass costs the same
 * large instructions and workspace context for one report as for twenty, so
 * reports from one credential collect for this long and share a pass. The window
 * opens with the first waiting report and never slides, so an agent that reports
 * continuously is still reviewed on time.
 */
const AGENT_REPORT_WINDOW_MS = 30 * 60 * 1000;
/** Matches the core events an evidence pack can hold, so every report stays citable. */
const AGENT_REPORT_PAGE_LIMIT = 24;
/** Keeps a page of long reports inside the conversation window's prompt budget. */
const AGENT_REPORT_PAGE_CHARS = 40_000;
/** After this many consecutive failures the page is down to one report, which is set aside. */
const AGENT_REPORT_MAX_FAILURES = 7;

/** Spaces retries past a provider outage, which the queue's own quick attempts do not outlast. */
const AGENT_REPORT_RETRY_MS = 10 * 60 * 1000;
/** Worker clocks differ slightly; a job that fires this early still runs. */
const EARLY_START_TOLERANCE_MS = 5_000;

/** `conversation_reviews.source` of a review that collects reports instead of a conversation. */
export const AGENT_REPORT_SOURCE = 'ingest_webhook';

const pendingIds = sql`COALESCE(${conversationReviews.metadata} -> 'pending_raw_event_ids', '[]'::jsonb)`;

/** Groups reports by the credential that sent them; null when the row is not a webhook report. */
export function agentReportKey(
  row: Pick<RawEventRow, 'teamId' | 'source' | 'sourceMetadata'>,
): string | null {
  if (row.source !== AGENT_REPORT_SOURCE) return null;
  const meta = recordFromUnknown(row.sourceMetadata);
  if (typeof meta.ingest_webhook_id !== 'string') return null;
  const credential =
    typeof meta.ingest_webhook_credential_id === 'string'
      ? meta.ingest_webhook_credential_id
      : 'none';
  return `ingest_webhook:${row.teamId}:${meta.ingest_webhook_id}:${credential}`;
}

/** Whether the webhook that captured this row has been disabled or no longer proposes. */
async function webhookProposalsDisabled(db: Db, row: RawEventRow): Promise<boolean> {
  const webhookId = recordFromUnknown(row.sourceMetadata).ingest_webhook_id;
  if (typeof webhookId !== 'string') return false;
  const [webhook] = await db
    .select({
      disabledAt: ingestWebhooks.disabledAt,
      proposalGenerationEnabled: ingestWebhooks.proposalGenerationEnabled,
    })
    .from(ingestWebhooks)
    .where(and(eq(ingestWebhooks.id, webhookId), eq(ingestWebhooks.teamId, row.teamId)))
    .limit(1);
  if (!webhook) return false;
  return webhook.disabledAt !== null || !webhook.proposalGenerationEnabled;
}

export async function ingestWebhookProposalsDisabled(db: Db, row: RawEventRow): Promise<boolean> {
  if (row.source !== AGENT_REPORT_SOURCE) return false;
  if (recordFromUnknown(row.sourceMetadata).proposal_generation_enabled === false) return true;
  return webhookProposalsDisabled(db, row);
}

function enqueueReview(
  deps: SuggestionDeps,
  review: { id: string; teamId: string; quietUntil: Date },
) {
  return deps.queue.enqueue(
    { scope: 'conversation_review', conversationReviewId: review.id, teamId: review.teamId },
    {
      delayMs: Math.max(0, review.quietUntil.getTime() - Date.now()),
      jobIdSuffix: review.quietUntil.toISOString(),
    },
  );
}

/** Adds one report to its credential's waiting batch, opening the window when none is open. */
export async function scheduleAgentReportReview(
  deps: SuggestionDeps,
  row: RawEventRow,
  conversationKey: string,
  modelVersion: string,
): Promise<void> {
  // Capture and extraction each hand the report over; the later one finds it reviewed.
  if (recordFromUnknown(row.sourceMetadata).suggestion_model_version === modelVersion) return;
  const now = new Date();
  const waiting = sql`${conversationReviews.status} = 'pending' AND jsonb_array_length(${pendingIds}) > 0`;
  const windowEnd = new Date(now.getTime() + AGENT_REPORT_WINDOW_MS);
  const [review] = await deps.db
    .insert(conversationReviews)
    .values({
      teamId: row.teamId,
      conversationKey,
      source: AGENT_REPORT_SOURCE,
      status: 'pending',
      lastRawEventId: row.id,
      quietUntil: windowEnd,
      metadata: { kind: 'agent_reports', pending_raw_event_ids: [row.id] },
    })
    .onConflictDoUpdate({
      target: [conversationReviews.teamId, conversationReviews.conversationKey],
      set: {
        status: 'pending',
        lastRawEventId: row.id,
        quietUntil: sql`CASE WHEN ${waiting} THEN ${conversationReviews.quietUntil} ELSE ${windowEnd.toISOString()}::timestamptz END`,
        metadata: sql`jsonb_set(${conversationReviews.metadata}, '{pending_raw_event_ids}', CASE WHEN ${pendingIds} ? ${row.id}::text THEN ${pendingIds} ELSE ${pendingIds} || to_jsonb(${row.id}::text) END)`,
        updatedAt: now,
      },
    })
    .returning({
      id: conversationReviews.id,
      teamId: conversationReviews.teamId,
      quietUntil: conversationReviews.quietUntil,
    });
  if (review) await enqueueReview(deps, review);
}

/**
 * Loads the oldest waiting reports that are still eligible and settles the rest of
 * what it read. `later` holds the reports it has not read: one can be 1 MB, so a
 * burst must not be loaded whole.
 */
async function loadWaitingReports(
  deps: SuggestionDeps,
  teamId: string,
  ids: string[],
  modelVersion: string,
): Promise<{ reports: RawEventRow[]; later: string[] }> {
  if (!ids.length) return { reports: [], later: [] };
  const waiting = await deps.db
    .select({ id: rawEvents.id })
    .from(rawEvents)
    .where(and(eq(rawEvents.teamId, teamId), inArray(rawEvents.id, ids)))
    .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id));
  const next = waiting.slice(0, AGENT_REPORT_PAGE_LIMIT).map((row) => row.id);
  const later = waiting.slice(AGENT_REPORT_PAGE_LIMIT).map((row) => row.id);
  if (!next.length) return { reports: [], later };
  const rows = await deps.db
    .select()
    .from(rawEvents)
    .where(and(eq(rawEvents.teamId, teamId), inArray(rawEvents.id, next)))
    .orderBy(asc(rawEvents.occurredAt), asc(rawEvents.id));
  const [first] = rows;
  // One webhook sent the whole batch, so its current settings apply to every report.
  const webhookDisabled = first ? await webhookProposalsDisabled(deps.db, first) : false;
  const eligible: RawEventRow[] = [];
  for (const row of rows) {
    const meta = recordFromUnknown(row.sourceMetadata);
    if (meta.suggestion_model_version === modelVersion) continue;
    if (!row.contentText?.trim() || meta.deleted === true || meta.deleted === 'true') continue;
    const skipped =
      row.visibility !== 'team'
        ? `visibility=${row.visibility}`
        : webhookDisabled || meta.proposal_generation_enabled === false
          ? 'ingest_webhook_proposals_disabled'
          : null;
    if (skipped) {
      await stampSuggestionMetadata(deps.db, row.id, {
        suggestions_skipped_at: new Date().toISOString(),
        suggestions_skipped_reason: skipped,
        suggestion_model_version: modelVersion,
      });
      continue;
    }
    eligible.push(row);
  }
  return { reports: eligible, later };
}

function firstPage(reports: RawEventRow[], limit: number): RawEventRow[] {
  const page: RawEventRow[] = [];
  let chars = 0;
  for (const report of reports.slice(0, limit)) {
    chars += report.contentText?.length ?? 0;
    if (page.length && chars > AGENT_REPORT_PAGE_CHARS) break;
    page.push(report);
  }
  return page;
}

/**
 * Reviews one page of waiting reports with a single proposal pass, then
 * schedules what is left: the rest of this batch at once, newer reports after
 * their own window. One page per job keeps a retry from repeating settled pages.
 */
export async function processAgentReportReview(
  deps: SuggestionDeps,
  review: typeof conversationReviews.$inferSelect,
  state: SuggestionJobState,
  modelId: string,
): Promise<void> {
  if (review.quietUntil.getTime() - Date.now() > EARLY_START_TOLERANCE_MS) {
    await enqueueReview(deps, review);
    return;
  }
  const modelVersion = makeModelVersion(modelId);
  const meta = recordFromUnknown(review.metadata);
  const ids = Array.isArray(meta.pending_raw_event_ids)
    ? meta.pending_raw_event_ids.filter((id): id is string => typeof id === 'string')
    : [];
  const failures = typeof meta.failed_attempts === 'number' ? meta.failed_attempts : 0;
  const { reports, later: unread } = await loadWaitingReports(
    deps,
    review.teamId,
    ids,
    modelVersion,
  );
  // A page that keeps failing halves until the report that breaks it stands alone.
  const page = firstPage(reports, Math.max(1, AGENT_REPORT_PAGE_LIMIT >> failures));
  const anchor = page.at(-1);

  if (anchor && failures >= AGENT_REPORT_MAX_FAILURES) {
    // Setting it aside lets the agent's later reports be reviewed.
    log.error({ rawEventId: anchor.id, teamId: review.teamId }, 'agent report review abandoned');
    await stampSuggestionMetadata(deps.db, anchor.id, {
      suggestions_failed_at: new Date().toISOString(),
      suggestions_error: 'proposal review failed repeatedly',
    });
  } else if (anchor) {
    const run = { anchor, teamId: review.teamId, modelVersion, modelId };
    let proposalsCreated: number;
    try {
      proposalsCreated = await runSuggestionExtraction(
        deps,
        page.length === 1
          ? eventSource(run)
          : agentReportsSource(run, {
              reviewId: review.id,
              key: review.conversationKey,
              reports: page,
            }),
        state,
      );
    } catch (error) {
      if (!isBillingAdmissionError(error)) {
        const retryAt = new Date(Date.now() + AGENT_REPORT_RETRY_MS);
        await deps.db
          .update(conversationReviews)
          .set({
            quietUntil: retryAt,
            metadata: sql`${conversationReviews.metadata} || ${JSON.stringify({ failed_attempts: failures + 1 })}::jsonb`,
          })
          .where(eq(conversationReviews.id, review.id));
        await enqueueReview(deps, { ...review, quietUntil: retryAt });
      }
      throw error;
    }
    const reviewed = JSON.stringify({
      suggestion_model_version: modelVersion,
      suggestions_extracted_at: new Date().toISOString(),
      agent_report_review_id: review.id,
      ...(proposalsCreated === 0
        ? { cross_source_evidence_no_action_reason: 'model_no_action' }
        : {}),
    });
    await deps.db
      .update(rawEvents)
      .set({
        sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${reviewed}::jsonb`,
      })
      .where(
        and(
          eq(rawEvents.teamId, review.teamId),
          inArray(
            rawEvents.id,
            page.map((report) => report.id),
          ),
        ),
      );
  }

  const later = new Set([...reports.slice(page.length).map((report) => report.id), ...unread]);
  const settled = ids.filter((id) => !later.has(id));
  const now = new Date();
  const nextReview = later.size ? now : new Date(now.getTime() + AGENT_REPORT_WINDOW_MS);
  const remaining = sql`(${pendingIds} - ARRAY(SELECT jsonb_array_elements_text(${JSON.stringify(settled)}::jsonb)))`;
  // Reports that arrived during the pass are still in the row, so this decides on
  // its current contents rather than on the list read above.
  const [updated] = await deps.db
    .update(conversationReviews)
    .set({
      status: sql`CASE WHEN jsonb_array_length(${remaining}) = 0 THEN 'completed' ELSE 'pending' END`,
      quietUntil: nextReview,
      ...(anchor
        ? { reviewedThroughRawEventId: anchor.id, reviewedThroughOccurredAt: anchor.occurredAt }
        : {}),
      metadata: sql`jsonb_set(${conversationReviews.metadata} - 'failed_attempts', '{pending_raw_event_ids}', ${remaining})`,
      updatedAt: now,
    })
    .where(eq(conversationReviews.id, review.id))
    .returning({
      id: conversationReviews.id,
      teamId: conversationReviews.teamId,
      status: conversationReviews.status,
      quietUntil: conversationReviews.quietUntil,
    });
  if (updated?.status === 'pending') await enqueueReview(deps, updated);
}
