import { type Db, entities, facts as factsTable, factEntities, rawEvents } from '@timeline/db';
import type { EventVisibility } from '@timeline/db/contracts/workspace-access';
import {
  childLogger,
  conversationReview,
  embedding,
  extract,
  getEnv,
  integrations,
  llm,
  queue,
} from '@timeline/shared';
import { setModelCallEventSource } from '@timeline/shared/billing';
import { reconcileLinkArtifactsForRawEvent } from '@timeline/shared/conversational/link-artifacts';
import {
  currentExtractionModelVersions,
  makeExtractionModelVersion,
} from '@timeline/shared/extraction-model-version';
import { NIL_UUID } from '@timeline/shared/identifiers';
import { fireAndForgetObjectSummaryRefresh } from '@timeline/shared/objects';
import { withTeam } from '@timeline/shared/team-scope';
import { UnrecoverableError, type Worker, type Job } from 'bullmq';
import { and, asc, desc, eq, inArray, isNull, lt, or, sql } from 'drizzle-orm';

import { startQueueWorker } from '#src/job-runner.js';
import { captureWorkerException } from '#src/monitoring.js';

const log = childLogger('worker:extract');

interface ExtractWorkerDeps {
  db: Db;
}

const RECENT_CONTEXT_LIMIT = 5;

function metadataString(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = (value as Record<string, unknown>)[key];
  if (typeof raw !== 'string' && typeof raw !== 'number') return null;
  const text = String(raw).trim();
  return text.length > 0 ? text : null;
}

async function loadExtractRecentContext(
  db: ExtractWorkerDeps['db'],
  row: RawEventRow,
  teamId: string,
): Promise<
  {
    id: string;
    contentText: string | null;
    occurredAt: Date;
    source: (typeof rawEvents.$inferSelect)['source'];
    sourceMetadata: unknown;
  }[]
> {
  const identity = conversationReview.conversationIdentityForRawEvent(row);
  if (identity) {
    const window = await conversationReview.buildConversationEvidenceWindow(db, {
      teamId,
      identity,
      anchorOccurredAt: row.occurredAt,
      limit: RECENT_CONTEXT_LIMIT + 1,
    });
    return window
      .filter((event) => event.id !== row.id)
      .slice(-RECENT_CONTEXT_LIMIT)
      .map((event) => ({
        id: event.id,
        contentText: event.contentText,
        occurredAt: event.occurredAt,
        source: identity.source,
        sourceMetadata: event.sourceMetadata,
      }));
  }

  const meetingId = metadataString(row.sourceMetadata, 'meeting_id');
  const calendarEventId = metadataString(row.sourceMetadata, 'calendar_event_id');
  const sameThread =
    meetingId !== null
      ? sql`${rawEvents.sourceMetadata} ->> 'meeting_id' = ${meetingId}`
      : calendarEventId !== null
        ? sql`${rawEvents.sourceMetadata} ->> 'calendar_event_id' = ${calendarEventId}`
        : eq(rawEvents.source, row.source);

  const newestFirst = await db
    .select({
      id: rawEvents.id,
      contentText: rawEvents.contentText,
      occurredAt: rawEvents.occurredAt,
      source: rawEvents.source,
      sourceMetadata: rawEvents.sourceMetadata,
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        lt(rawEvents.occurredAt, row.occurredAt),
        eq(rawEvents.visibility, 'team'),
        sameThread,
      ),
    )
    .orderBy(desc(rawEvents.occurredAt))
    .limit(RECENT_CONTEXT_LIMIT);
  // Both branches return context oldest-first, like the conversation window.
  return newestFirst.reverse();
}

export interface ExtractProcessorIO {
  getEnv?: typeof getEnv;
  chatStructured?: typeof llm.chatStructured;
  modelId?: string;
  enqueueSuggestionJob?: typeof queue.enqueueSuggestionJob;
  enqueueEmbedJob?: typeof queue.enqueueEmbedJob;
  enqueueObjectSummaryRefresh?: ((objectId: string) => Promise<void>) | undefined;
  takeIngestProcessingSlot?: typeof integrations.takeConnectionIngestSlot;
}

interface RawEventRow {
  id: string;
  teamId: string;
  contentText: string | null;
  occurredAt: Date;
  source: (typeof rawEvents.$inferSelect)['source'];
  visibility: EventVisibility;
  sourceMetadata: unknown;
}

function extractFailureTags(job: Pick<Job<queue.ExtractJobData>, 'data'> | undefined) {
  const data = job?.data;
  if (!data || typeof data !== 'object') return {};
  return {
    rawEventId: typeof data.rawEventId === 'string' ? data.rawEventId : undefined,
    teamId: typeof data.teamId === 'string' ? data.teamId : undefined,
  };
}

export async function processExtractJob(
  deps: ExtractWorkerDeps,
  jobData: queue.ExtractJobData,
  io: ExtractProcessorIO = {},
): Promise<
  | { rawEventId: string; factsInserted: number; modelVersion: string }
  | { rawEventId: string; skipped: true; reason: string }
  | { rawEventId: string; skipped: true; modelVersion: string }
  | { rawEventId: string; delayed: true; retryAfterMs: number }
> {
  const { rawEventId, teamId } = jobData;
  const env = (io.getEnv ?? getEnv)();
  const modelId = io.modelId ?? llm.TIMELINE_MODELS.extraction.id;
  const modelVersion = makeExtractionModelVersion(modelId);
  const currentModelVersions =
    io.modelId && io.modelId !== llm.TIMELINE_MODELS.extraction.id
      ? [modelVersion]
      : currentExtractionModelVersions();
  const lockKey = sql`hashtextextended(${rawEventId}, 0)`;

  const rows = (await deps.db
    .select({
      id: rawEvents.id,
      teamId: rawEvents.teamId,
      contentText: rawEvents.contentText,
      occurredAt: rawEvents.occurredAt,
      source: rawEvents.source,
      visibility: rawEvents.visibility,
      sourceMetadata: rawEvents.sourceMetadata,
    })
    .from(rawEvents)
    .where(eq(rawEvents.id, rawEventId))
    .limit(1)) as RawEventRow[];
  const row = rows[0];
  if (!row) throw new UnrecoverableError(`raw event ${rawEventId} not found`);
  if (row.teamId !== teamId) {
    throw new UnrecoverableError(
      `raw event ${rawEventId} team mismatch (job=${teamId}, row=${row.teamId})`,
    );
  }
  setModelCallEventSource(row);
  const text = embedding.renderRawEventForAi({
    source: row.source,
    contentText: row.contentText,
    sourceMetadata: row.sourceMetadata,
  });
  if (!text) {
    throw new UnrecoverableError(`raw event ${rawEventId} has no content_text; nothing to extract`);
  }
  await reconcileLinkArtifactsForRawEvent(deps.db, {
    teamId,
    rawEventId,
    text,
    occurredAt: row.occurredAt,
  }).catch((err: unknown) => {
    log.error({ err, rawEventId }, 'link artifact reconciliation failed during extract');
    captureWorkerException(err, {
      component: 'worker_link_artifacts',
      queueName: queue.QUEUE_NAMES.extract,
      operation: 'reconcile_link_artifacts_after_extract_load',
    });
  });

  if (row.visibility !== 'team') {
    const skipPatch = JSON.stringify({
      extraction_skipped_at: new Date().toISOString(),
      extraction_skipped_reason: `visibility=${row.visibility}`,
      extraction_model_version: modelVersion,
    });
    await deps.db
      .update(rawEvents)
      .set({
        sourceMetadata: sql`(COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'extraction_failed_at' - 'extraction_error') || ${skipPatch}::jsonb`,
      })
      .where(eq(rawEvents.id, rawEventId));
    return { rawEventId, skipped: true, reason: `visibility=${row.visibility}` };
  }

  if (row.source === 'document') {
    const skipPatch = JSON.stringify({
      extraction_skipped_at: new Date().toISOString(),
      extraction_skipped_reason: 'document_lifecycle_event',
      extraction_model_version: modelVersion,
    });
    await deps.db
      .update(rawEvents)
      .set({
        sourceMetadata: sql`(COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'extraction_failed_at' - 'extraction_error') || ${skipPatch}::jsonb`,
      })
      .where(eq(rawEvents.id, rawEventId));
    return { rawEventId, skipped: true, reason: 'document_lifecycle_event' };
  }

  const provider = integrations.providerFromSourceMetadata(row.sourceMetadata);
  const extractSkipReason =
    row.source === 'integration'
      ? integrations.integrationExtractSkipReason({
          provider,
          sourceMetadata: row.sourceMetadata,
        })
      : null;
  if (extractSkipReason) {
    const skipPatch = JSON.stringify({
      extraction_skipped_at: new Date().toISOString(),
      extraction_skipped_reason: extractSkipReason,
      extraction_model_version: modelVersion,
    });
    await deps.db
      .update(rawEvents)
      .set({
        sourceMetadata: sql`(COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'extraction_failed_at' - 'extraction_error') || ${skipPatch}::jsonb`,
      })
      .where(eq(rawEvents.id, rawEventId));
    return { rawEventId, skipped: true, reason: extractSkipReason };
  }

  const meta =
    row.sourceMetadata && typeof row.sourceMetadata === 'object'
      ? (row.sourceMetadata as Record<string, unknown>)
      : {};
  if (
    typeof meta.extraction_model_version === 'string' &&
    currentModelVersions.includes(meta.extraction_model_version)
  ) {
    // A previous attempt extracted the facts but could not hand off to
    // suggestions. Finish that hand-off instead of skipping it forever.
    if (typeof meta.suggestion_handoff_pending_at === 'string') {
      await (io.enqueueSuggestionJob ?? queue.enqueueSuggestionJob)({ rawEventId, teamId });
      // Clear only the failure this retry observed; a failure recorded
      // concurrently (for example by transcription) must stay visible.
      const observedFailure =
        typeof meta.extraction_failed_at === 'string' ? meta.extraction_failed_at : null;
      await deps.db
        .update(rawEvents)
        .set({
          sourceMetadata: sql`(CASE
            WHEN ${rawEvents.sourceMetadata}->>'extraction_failed_at' IS NOT DISTINCT FROM ${observedFailure}::text
              THEN COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'extraction_failed_at' - 'extraction_error'
            ELSE COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb)
          END) - 'suggestion_handoff_pending_at'`,
        })
        .where(eq(rawEvents.id, rawEventId));
    }
    return { rawEventId, skipped: true, modelVersion: meta.extraction_model_version };
  }

  if (!env.OPENROUTER_API_KEY) {
    throw new UnrecoverableError(
      `extract: OPENROUTER_API_KEY not configured; cannot run extraction`,
    );
  }

  const integrationId = integrations.integrationIdFromSourceMetadata(row.sourceMetadata);
  if (row.source === 'integration' && integrationId) {
    const slot = await (io.takeIngestProcessingSlot ?? integrations.takeConnectionIngestSlot)({
      integrationId,
      stage: 'extract',
    });
    if (!slot.allowed) {
      return { rawEventId, delayed: true, retryAfterMs: slot.retryAfterMs };
    }
  }

  // Agents and webhooks send complete statements, unlike chat messages that lean on
  // what came before, and they arrive in volume. Earlier reports and reasoning
  // would be most of the cost of reading one.
  const isReport = row.source === 'ingest_webhook';
  const instructions = isReport
    ? extract.REPORT_EXTRACTION_SYSTEM_PROMPT
    : extract.EXTRACTION_SYSTEM_PROMPT;
  const recentRows = isReport ? [] : await loadExtractRecentContext(deps.db, row, teamId);

  const promptBudget = llm.inputTokenBudgetFor(llm.TIMELINE_MODELS.extraction);
  const current = { occurredAt: row.occurredAt.toISOString(), text };
  let recent = recentRows
    .map((r) => ({
      occurredAt: r.occurredAt.toISOString(),
      text: embedding.renderRawEventForAi({
        source: r.source,
        contentText: r.contentText,
        sourceMetadata: r.sourceMetadata,
      }),
    }))
    .filter((r): r is { occurredAt: string; text: string } => Boolean(r.text));
  let prompt = extract.buildExtractionPrompt({ current, recent });
  // Context goes first, oldest message first; the current event is cut only
  // when it alone exceeds the budget.
  while (recent.length > 0 && llm.estimateTextTokens(prompt) > promptBudget) {
    recent = recent.slice(1);
    prompt = extract.buildExtractionPrompt({ current, recent });
  }
  prompt = llm.truncateTextToTokenBudget(prompt, promptBudget);

  const evaluation = withTeam(deps.db, teamId, NIL_UUID, {
    skipMembershipCheck: true,
  }).evaluationTracing;
  const ticket = await evaluation
    .begin([row.id, ...recentRows.map((event) => event.id)])
    .catch(() => null);
  const traceBase = { prompt, instructions, model: modelId };
  const result = await llm
    .runStructuredTask(
      {
        stage: 'extract.facts',
        schema: extract.extractionResultSchema,
        normalizeOutput: extract.normalizeExtractionModelOutput,
        instructions,
        model: modelId,
        // Extraction JSON plus DeepSeek reasoning share the completion budget.
        // The 8k structured default truncated production facts mid-object.
        maxOutputTokens: llm.STRUCTURED_LENGTH_RETRY_MAX_OUTPUT_TOKENS,
        reasoningEffort: isReport ? 'none' : 'low',
      },
      { prompt },
      { chatStructured: io.chatStructured },
    )
    .catch(async (error: unknown) => {
      await evaluation.finish(ticket, { ...traceBase, failed: true }).catch(() => undefined);
      throw error;
    });
  await evaluation
    .finish(ticket, { ...traceBase, model: result.model, output: result.object })
    .catch(() => undefined);
  const resultModelVersion = makeExtractionModelVersion(result.model);
  const extractionResult = {
    facts: extract
      .normalizeExtractionResult(result.object)
      .facts.filter((fact) => !extract.isNoisyExtractedFact(fact))
      .map((fact) => ({
        ...fact,
        mentions: fact.mentions.filter((mention) => !extract.isLowSignalEntityMention(mention)),
      })),
  };

  const factEntityIds = await extract.lookupMentions(deps.db, teamId, extractionResult.facts);
  const resolvedFacts = extractionResult.facts.map((fact, index) => ({
    statement: fact.statement,
    confidence: fact.confidence,
    entityIds: factEntityIds[index] ?? [],
    mentions: fact.mentions,
  }));

  let factsInserted = 0;
  const insertedFactIds: string[] = [];
  const summaryEntityIds = new Set<string>();
  await deps.db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${lockKey})`);
    const recheck = (await tx
      .select({ sourceMetadata: rawEvents.sourceMetadata })
      .from(rawEvents)
      .where(eq(rawEvents.id, rawEventId))
      .limit(1)) as { sourceMetadata: unknown }[];
    const recheckMeta =
      recheck[0]?.sourceMetadata && typeof recheck[0].sourceMetadata === 'object'
        ? (recheck[0].sourceMetadata as Record<string, unknown>)
        : {};
    if (
      (typeof recheckMeta.extraction_model_version === 'string' &&
        currentModelVersions.includes(recheckMeta.extraction_model_version)) ||
      recheckMeta.extraction_model_version === resultModelVersion
    ) {
      return;
    }
    const referencedEntityIds = Array.from(
      new Set(
        resolvedFacts.flatMap((fact) =>
          fact.entityIds.filter((entityId): entityId is string => Boolean(entityId)),
        ),
      ),
    );
    const activeReferencedEntities =
      referencedEntityIds.length > 0
        ? await tx
            .select({
              id: entities.id,
              archivedAt: entities.archivedAt,
              metadata: entities.metadata,
            })
            .from(entities)
            .where(
              and(
                eq(entities.teamId, teamId),
                inArray(entities.id, referencedEntityIds),
                isNull(entities.mergedIntoId),
              ),
            )
            .orderBy(
              sql`CASE WHEN ${entities.type} = 'project' THEN 0 WHEN ${entities.type} = 'task' THEN 1 ELSE 2 END`,
              asc(entities.id),
            )
            .for('update')
        : [];
    const activeReferencedEntityIds = new Set(
      activeReferencedEntities
        .filter((entity) => {
          const metadata =
            entity.metadata && typeof entity.metadata === 'object'
              ? (entity.metadata as Record<string, unknown>)
              : {};
          return !(
            entity.archivedAt !== null &&
            typeof metadata.agent_suggestion_project_for_item_id === 'string'
          );
        })
        .map((entity) => entity.id),
    );
    for (const fact of resolvedFacts) {
      const insertedFacts = await tx
        .insert(factsTable)
        .values({
          teamId,
          rawEventId,
          statement: fact.statement,
          confidence: fact.confidence,
          modelVersion: resultModelVersion,
        })
        .onConflictDoNothing()
        .returning({ id: factsTable.id });
      const factRow = insertedFacts[0];
      if (!factRow) continue;
      factsInserted += 1;
      insertedFactIds.push(factRow.id);
      const seen = new Set<string>();
      for (let i = 0; i < fact.mentions.length; i += 1) {
        const m = fact.mentions[i];
        const entityId = fact.entityIds[i];
        if (!m || !entityId || !activeReferencedEntityIds.has(entityId)) continue;
        const key = `${entityId}:${m.role}`;
        if (seen.has(key)) continue;
        seen.add(key);
        await tx
          .insert(factEntities)
          .values({ factId: factRow.id, entityId, role: m.role })
          .onConflictDoNothing();
        summaryEntityIds.add(entityId);
      }
    }

    // The pending hand-off commits with the extraction, so a retry that sees
    // the current version still delivers suggestions until enqueue succeeds.
    const patch = JSON.stringify({
      extracted_at: new Date().toISOString(),
      extraction_model_version: resultModelVersion,
      suggestion_handoff_pending_at: new Date().toISOString(),
    });
    await tx
      .update(rawEvents)
      .set({
        sourceMetadata: sql`(COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'extraction_failed_at' - 'extraction_error') || ${patch}::jsonb`,
      })
      .where(eq(rawEvents.id, rawEventId));
  });

  let suggestionEnqueueError: unknown = null;
  try {
    await (io.enqueueSuggestionJob ?? queue.enqueueSuggestionJob)({ rawEventId, teamId });
  } catch (err) {
    suggestionEnqueueError = err;
    log.error({ err, rawEventId }, 'failed to enqueue suggestion job');
    captureWorkerException(err, {
      component: 'worker_handoff',
      queueName: queue.QUEUE_NAMES.suggestions,
      operation: 'enqueue_suggestion_after_extract',
    });
  }
  if (!suggestionEnqueueError) {
    // A marker left behind only costs a deduplicated re-enqueue on retry.
    try {
      await deps.db
        .update(rawEvents)
        .set({
          sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'suggestion_handoff_pending_at'`,
        })
        .where(eq(rawEvents.id, rawEventId));
    } catch (markerErr) {
      log.error({ err: markerErr, rawEventId }, 'failed to clear suggestion hand-off marker');
    }
  }

  const objectSummaryScope = withTeam(deps.db, teamId, NIL_UUID, { skipMembershipCheck: true });
  const enqueueObjectSummaryRefresh =
    io.enqueueObjectSummaryRefresh ??
    ((objectId: string) =>
      fireAndForgetObjectSummaryRefresh(deps.db, objectSummaryScope, objectId, {
        rawEventId,
        objectId,
        trigger: 'extract_fact_link',
      }));
  for (const objectId of summaryEntityIds) {
    try {
      await enqueueObjectSummaryRefresh(objectId);
    } catch (err) {
      log.error({ err, rawEventId, objectId }, 'object summary enqueue failed after extract');
      captureWorkerException(err, {
        component: 'worker_handoff',
        queueName: queue.QUEUE_NAMES.objectSummary,
        operation: 'enqueue_object_summary_after_extract',
        objectId,
      });
    }
  }

  const enqueueEmbedJob = io.enqueueEmbedJob ?? queue.enqueueEmbedJob;
  const enqueueFailures: { factId: string | null; err: unknown }[] = [];
  try {
    await enqueueEmbedJob({ rawEventId, teamId });
  } catch (err) {
    enqueueFailures.push({ factId: null, err });
  }
  for (const factId of insertedFactIds) {
    try {
      await enqueueEmbedJob({ rawEventId, teamId, factId });
    } catch (err) {
      enqueueFailures.push({ factId, err });
    }
  }
  if (enqueueFailures.length > 0) {
    for (const f of enqueueFailures) {
      log.error({ factId: f.factId ?? 'event', err: f.err }, 'embed enqueue failed');
      captureWorkerException(f.err, {
        component: 'worker_handoff',
        queueName: queue.QUEUE_NAMES.embed,
        operation: 'enqueue_embed_after_extract',
        target: f.factId ? 'fact' : 'event',
      });
    }
    const firstErr = enqueueFailures[0]?.err;
    const failurePatch = JSON.stringify({
      embedding_failed_at: new Date().toISOString(),
      embedding_error: `enqueue failed (${String(enqueueFailures.length)} job(s)): ${
        firstErr instanceof Error ? firstErr.message.slice(0, 440) : 'unknown'
      }`,
    });
    await deps.db
      .update(rawEvents)
      .set({
        sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${failurePatch}::jsonb`,
      })
      .where(eq(rawEvents.id, rawEventId))
      .catch((markErr: unknown) => {
        log.error({ err: markErr }, 'failed to mark embed failure');
        captureWorkerException(markErr, {
          component: 'worker_failure_marker',
          operation: 'mark_embed_enqueue_failure',
        });
      });
  }

  if (suggestionEnqueueError)
    throw new Error('extract: suggestion hand-off failed; retrying', {
      cause: suggestionEnqueueError,
    });
  return { rawEventId, factsInserted, modelVersion: resultModelVersion };
}

/**
 * Build the `model_version` tag persisted with each fact. Combines the model
 * id with a short code-rev hash so prompt or schema changes can be detected
 * by the re-extraction script even when the model id is unchanged.
 */
/**
 * Extract worker: reads a raw event's text, calls the LLM to produce
 * structured facts + entity mentions, and writes them in a single
 * transaction. Idempotent: a second run for the same (rawEventId, modelVersion)
 * is a no-op because the worker checks for existing facts first and the
 * facts unique index also guards against double-insert under concurrency.
 *
 * Failure modes:
 *   - `OPENROUTER_API_KEY` unset → `llm.chat` throws, BullMQ retries.
 *   - Event row missing (deleted between enqueue and process) → UnrecoverableError.
 *   - `content_text` null (audio not yet transcribed) → UnrecoverableError; we
 *     never enqueue extract before transcript exists, so this is a safety net.
 *   - LLM returns malformed JSON beyond zod repair → ai-sdk throws, BullMQ retries.
 */
/** BullMQ default lock is 30s; LLM extract can outlive that across deploy/Redis blips. */
const EXTRACT_LOCK_DURATION_MS = 5 * 60_000;

function isBullMqStallFailure(err: unknown): boolean {
  return err instanceof Error && /job stalled more than allowable limit/i.test(err.message);
}

async function markExtractionFailed(db: Db, rawEventId: string, err: Error): Promise<void> {
  // Stall deaths are infra/deploy lock-loss, not bad event content, so an
  // event without an extraction stays unstamped for job recovery's stuck scan.
  // A committed extraction with a pending hand-off is not stuck by that scan,
  // so it is stamped even after a stall.
  const stalled = isBullMqStallFailure(err);
  const patch = JSON.stringify({
    extraction_failed_at: new Date().toISOString(),
    extraction_error: err.message.slice(0, 500),
  });
  await db
    .update(rawEvents)
    .set({
      sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${patch}::jsonb`,
    })
    .where(
      and(
        eq(rawEvents.id, rawEventId),
        // An overlapping attempt may already have extracted this event; its
        // success must not be reported as a failure. A pending suggestion
        // hand-off still is one, so job recovery can retry it.
        stalled
          ? sql`${rawEvents.sourceMetadata} ? 'suggestion_handoff_pending_at'`
          : or(
              sql`COALESCE(${rawEvents.sourceMetadata}->>'extraction_model_version', '') NOT IN (${sql.join(
                currentExtractionModelVersions().map((version) => sql`${version}`),
                sql`, `,
              )})`,
              sql`${rawEvents.sourceMetadata} ? 'suggestion_handoff_pending_at'`,
            ),
      ),
    );
}

export function startExtractWorker(deps: ExtractWorkerDeps): Worker<queue.ExtractJobData> {
  return startQueueWorker<queue.ExtractJobData, unknown>({
    queue: queue.QUEUE_NAMES.extract,
    db: deps.db,
    // Each event holds its own advisory lock, so events extract independently.
    concurrency: getEnv().EXTRACT_WORKER_CONCURRENCY,
    options: {
      lockDuration: EXTRACT_LOCK_DURATION_MS,
      // Allow one stall recovery before BullMQ marks the job unrecoverable.
      maxStalledCount: 2,
    },
    billing: { operationClass: 'extraction', teamId: (data) => data.teamId },
    process: (job) => processExtractJob(deps, job.data),
    failure: { tags: extractFailureTags },
    onTerminalFailure: (job, err) => markExtractionFailed(deps.db, job.data.rawEventId, err),
    logCompleted: true,
  });
}

export const extractWorkerInternals = {
  extractFailureTags,
  isBullMqStallFailure,
  markExtractionFailed,
};
