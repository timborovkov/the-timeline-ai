import { type Db, ingestWebhooks, rawEvents } from '@timeline/db';
import { conversationReview, getEnv, integrations, queue, withTeam } from '@timeline/shared';
import { setModelCallEventSource } from '@timeline/shared/billing';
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
import { eventSource } from '#src/workers/suggestions/sources/event.js';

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

/** A queued suggestion payload, classified once; queued job names and payloads are unchanged. */
type SuggestionJob =
  | { kind: 'raw_event'; data: queue.SuggestionRawEventJobData }
  | { kind: 'conversation_review'; data: queue.SuggestionConversationReviewJobData }
  | { kind: 'document'; data: queue.SuggestionDocumentJobData }
  | { kind: 'object_cleanup'; data: queue.SuggestionObjectCleanupJobData }
  | { kind: 'github_task_proposal'; data: queue.SuggestionGithubTaskProposalJobData }
  | { kind: 'record_maintenance'; teamId: string };

function suggestionJob(data: queue.SuggestionJobData): SuggestionJob {
  if (!('scope' in data)) return { kind: 'raw_event', data };
  switch (data.scope) {
    case 'document':
      return { kind: 'document', data };
    case 'record_maintenance':
      return { kind: 'record_maintenance', teamId: data.teamId };
    case 'object_cleanup':
      return { kind: 'object_cleanup', data };
    case 'github_task_proposal':
      return { kind: 'github_task_proposal', data };
    default:
      return { kind: 'conversation_review', data };
  }
}

export async function processSuggestionJob(
  deps: SuggestionDeps,
  data: queue.SuggestionJobData,
  state: SuggestionJobState = {},
): Promise<{ delayed: true; retryAfterMs: number } | undefined> {
  const job = suggestionJob(data);
  switch (job.kind) {
    case 'document':
      await processDocumentSuggestions(deps, job.data, state);
      return;
    case 'record_maintenance':
      await applyWorkspaceRecordMaintenance(deps.db, job.teamId);
      return;
    case 'object_cleanup':
      await processObjectCleanupJob(deps, job.data, state);
      return;
    case 'github_task_proposal': {
      const slot = await deps.queue.takeIngestSlot({
        integrationId: job.data.integrationId,
        stage: 'github_task_proposal',
      });
      if (!slot.allowed) return { delayed: true, retryAfterMs: slot.retryAfterMs };
      await integrations.proposeGithubTaskUpdatesForExternalObject({
        systemScope: withTeam(deps.db, job.data.teamId, PSEUDO_USER, {
          skipMembershipCheck: true,
        }),
        integrationId: job.data.integrationId,
        db: deps.db,
        teamId: job.data.teamId,
        externalObjectId: job.data.externalObjectId,
      });
      await applyWorkspaceRecordMaintenance(
        deps.db,
        job.data.teamId,
        undefined,
        job.data.externalObjectId,
      );
      return;
    }
    case 'conversation_review': {
      const env = deps.getEnv();
      const modelId = suggestionModelId(deps.models, 'events');
      if (!env.OPENROUTER_API_KEY) {
        throw new UnrecoverableError('suggestions: OPENROUTER_API_KEY not configured');
      }
      await processConversationReviewJob(deps, job.data, state, modelId);
      return;
    }
    case 'raw_event':
      await processRawEventJob(deps, job.data, state);
      return;
  }
}

async function processRawEventJob(
  deps: SuggestionDeps,
  data: queue.SuggestionRawEventJobData,
  state: SuggestionJobState,
): Promise<void> {
  const env = deps.getEnv();
  const modelId = suggestionModelId(deps.models, 'events');
  const modelVersion = makeModelVersion(modelId);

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
  setModelCallEventSource(row);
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
  await runSuggestionExtraction(
    deps,
    eventSource({ anchor: row, teamId, modelVersion, modelId }),
    state,
  );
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
