import { type Db, ingestWebhooks, rawEvents } from '@timeline/db';
import { conversationReview, getEnv, integrations, queue, withTeam } from '@timeline/shared';
import { UnrecoverableError, type Worker } from 'bullmq';
import { and, eq } from 'drizzle-orm';

import { startQueueWorker } from '#src/job-runner.js';
import { processObjectCleanupJob } from '#src/workers/suggestions/cleanup.js';
import {
  isCommunicationIntegrationEvent,
  log,
  makeModelVersion,
  PSEUDO_USER,
  type RawEventRow,
  recordFromUnknown,
  stampSuggestionMetadata,
  suggestionModelId,
} from '#src/workers/suggestions/common.js';
import {
  processConversationReviewJob,
  scheduleConversationReview,
} from '#src/workers/suggestions/conversation-review.js';
import {
  type SuggestionDeps,
  suggestionDeps,
  type SuggestionJobState,
} from '#src/workers/suggestions/deps.js';
import { processDocumentSuggestions } from '#src/workers/suggestions/document.js';
import { runSuggestionExtraction } from '#src/workers/suggestions/extraction.js';

async function ingestWebhookProposalsDisabled(db: Db, row: RawEventRow): Promise<boolean> {
  if (row.source !== 'ingest_webhook') return false;
  const metadata = (row.sourceMetadata ?? {}) as Record<string, unknown>;
  if (metadata.proposal_generation_enabled === false) return true;

  const webhookId = metadata.ingest_webhook_id;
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

export async function processSuggestionJob(
  deps: SuggestionDeps,
  data: queue.SuggestionJobData,
  state: SuggestionJobState = {},
): Promise<{ delayed: true; retryAfterMs: number } | undefined> {
  if ('scope' in data && data.scope === 'document') {
    await processDocumentSuggestions(deps, data, state);
    return;
  }
  if ('scope' in data && data.scope === 'record_maintenance') {
    await applyWorkspaceRecordMaintenance(deps.db, data.teamId);
    return;
  }
  if ('scope' in data && data.scope === 'object_cleanup') {
    await processObjectCleanupJob(deps, data, state);
    return;
  }
  if ('scope' in data && data.scope === 'github_task_proposal') {
    const slot = await deps.queue.takeIngestSlot({
      integrationId: data.integrationId,
      stage: 'github_task_proposal',
    });
    if (!slot.allowed) return { delayed: true, retryAfterMs: slot.retryAfterMs };
    await integrations.proposeGithubTaskUpdatesForExternalObject({
      systemScope: withTeam(deps.db, data.teamId, PSEUDO_USER, { skipMembershipCheck: true }),
      integrationId: data.integrationId,
      db: deps.db,
      teamId: data.teamId,
      externalObjectId: data.externalObjectId,
    });
    await applyWorkspaceRecordMaintenance(deps.db, data.teamId, undefined, data.externalObjectId);
    return;
  }

  const env = deps.getEnv();
  const modelId = suggestionModelId(deps.models, 'events');
  const modelVersion = makeModelVersion(modelId);

  if ('scope' in data) {
    if (!env.OPENROUTER_API_KEY) {
      throw new UnrecoverableError('suggestions: OPENROUTER_API_KEY not configured');
    }
    await processConversationReviewJob(deps, data, state, modelId);
    return;
  }

  const { rawEventId, teamId } = data;
  if (typeof rawEventId !== 'string' || rawEventId.trim().length === 0) {
    // Malformed / partial job payloads must not hit postgres.js with an undefined
    // binding (UNDEFINED_VALUE) and retry forever — settle as unrecoverable.
    throw new UnrecoverableError('suggestions: rawEventId required');
  }

  const rows = await deps.db.select().from(rawEvents).where(eq(rawEvents.id, rawEventId)).limit(1);
  const row = rows[0];
  if (!row) throw new UnrecoverableError(`raw event ${rawEventId} not found`);
  if (row.teamId !== teamId) throw new UnrecoverableError(`raw event ${rawEventId} team mismatch`);
  // Skip paths that never call the LLM before requiring OPENROUTER_API_KEY so
  // integration / visibility / ingest-disabled jobs can settle without credentials.
  if (row.source === 'document') {
    await stampSuggestionMetadata(deps.db, rawEventId, {
      suggestions_skipped_at: new Date().toISOString(),
      suggestions_skipped_reason: 'document_lifecycle_event',
      suggestion_model_version: modelVersion,
    });
    return;
  }
  if (row.source === 'integration' && !isCommunicationIntegrationEvent(row)) {
    await stampSuggestionMetadata(deps.db, rawEventId, {
      suggestions_skipped_at: new Date().toISOString(),
      suggestions_skipped_reason:
        integrations.integrationExtractSkipReason({ sourceMetadata: row.sourceMetadata }) ??
        'integration_structured_source',
      suggestion_model_version: modelVersion,
    });
    try {
      await integrations.proposeGithubTaskUpdatesFromRawEvent({
        systemScope: withTeam(deps.db, teamId, PSEUDO_USER, { skipMembershipCheck: true }),
        db: deps.db,
        teamId,
        rawEvent: row,
      });
      const work = integrations.capturedWorkItemFromRawMetadata(
        row.sourceMetadata,
        row.contentText,
      );
      if (work) await applyWorkspaceRecordMaintenance(deps.db, teamId, undefined, work.externalId);
    } catch (err) {
      log.warn({ err, rawEventId, teamId }, 'captured-work task proposal generation failed');
    }
    return;
  }
  if (await ingestWebhookProposalsDisabled(deps.db, row)) {
    await stampSuggestionMetadata(deps.db, rawEventId, {
      suggestions_skipped_at: new Date().toISOString(),
      suggestions_skipped_reason: 'ingest_webhook_proposals_disabled',
      suggestion_model_version: modelVersion,
    });
    return;
  }
  const identity = conversationReview.conversationIdentityForRawEvent(row);
  if (identity) {
    if (row.visibility !== 'team') {
      await stampSuggestionMetadata(deps.db, rawEventId, {
        suggestions_skipped_at: new Date().toISOString(),
        suggestions_skipped_reason: `visibility=${row.visibility}`,
        suggestion_model_version: modelVersion,
      });
      return;
    }
    if (!env.OPENROUTER_API_KEY) {
      throw new UnrecoverableError('suggestions: OPENROUTER_API_KEY not configured');
    }
    if (
      identity.source === 'email' &&
      typeof recordFromUnknown(row.sourceMetadata).email_thread_review_id === 'string'
    )
      return;
    await scheduleConversationReview(deps, row, identity);
    return;
  }
  if (row.visibility !== 'team') {
    await stampSuggestionMetadata(deps.db, rawEventId, {
      suggestions_skipped_at: new Date().toISOString(),
      suggestions_skipped_reason: `visibility=${row.visibility}`,
      suggestion_model_version: modelVersion,
    });
    return;
  }
  if (!env.OPENROUTER_API_KEY) {
    throw new UnrecoverableError('suggestions: OPENROUTER_API_KEY not configured');
  }
  await runSuggestionExtraction(deps, {
    anchor: row,
    teamId,
    modelVersion,
    modelId,
    state,
  });
}

async function applyWorkspaceRecordMaintenance(
  db: Db,
  teamId: string,
  itemIds?: readonly string[],
  trackerExternalId?: string,
): Promise<void> {
  const maintenance = withTeam(db, teamId, PSEUDO_USER, {
    skipMembershipCheck: true,
    recordMaintenanceWorker: true,
  });
  await maintenance.suggestions.applyPendingRecordMaintenance(itemIds, trackerExternalId);
}

function isRecordMaintenanceJob(data: queue.SuggestionJobData): boolean {
  return 'scope' in data && data.scope === 'record_maintenance';
}

/** Two sequential LLM passes can take minutes; BullMQ's 30s default would stall them. */
const SUGGESTION_LOCK_DURATION_MS = 10 * 60_000;

/**
 * Run tasks for the same key one after another while other keys proceed. A
 * workspace's proposals depend on its earlier pending proposals, so with
 * SUGGESTION_WORKER_CONCURRENCY above 1 two jobs for one team never overlap in
 * this process. The guarantee is per process and starts after job admission.
 */
function createKeyedSerializer(): <T>(key: string, task: () => Promise<T>) => Promise<T> {
  const tails = new Map<string, Promise<unknown>>();
  return (key, task) => {
    const previous = tails.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}

export function startSuggestionWorker({ db }: { db: Db }): Worker<queue.SuggestionJobData> {
  const deps = suggestionDeps(db);
  const serializeByTeam = createKeyedSerializer();
  return startQueueWorker<queue.SuggestionJobData, unknown>({
    queue: queue.QUEUE_NAMES.suggestions,
    db,
    concurrency: getEnv().SUGGESTION_WORKER_CONCURRENCY,
    options: { lockDuration: SUGGESTION_LOCK_DURATION_MS, maxStalledCount: 2 },
    billing: {
      operationClass: 'suggestion',
      teamId: (data) => (isRecordMaintenanceJob(data) ? undefined : data.teamId),
    },
    process: (job) =>
      serializeByTeam(job.data.teamId, async () => {
        if (isRecordMaintenanceJob(job.data)) {
          await processSuggestionJob(deps, job.data);
          return undefined;
        }
        const candidates = new Set<string>();
        const result = await processSuggestionJob(deps, job.data, {
          dispatchGlobalCleanup: true,
          recordMaintenanceCandidates: candidates,
        });
        if (!result && candidates.size && !queue.isGlobalTickId(job.data.teamId)) {
          await applyWorkspaceRecordMaintenance(db, job.data.teamId, [...candidates]);
        }
        return result;
      }),
  });
}
