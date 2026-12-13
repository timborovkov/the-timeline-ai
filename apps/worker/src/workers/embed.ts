import { createHash } from 'node:crypto';

import { type Db, documentChunks, rawEvents, sourceIndexReceipts } from '@timeline/db';
import { chunkText, embedding, getEnv, integrations, llm, qdrant, queue } from '@timeline/shared';
import { isBillingAdmissionError } from '@timeline/shared/billing';
import { getRedisConnection } from '@timeline/shared/redis';
import { completeWebsiteChunk } from '@timeline/shared/websites';
import { UnrecoverableError, type Worker, type Job } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';

import { trackProductEventBestEffort } from '#src/analytics.js';
import { startQueueWorker } from '#src/job-runner.js';
import {
  rebuildCollection,
  trackRebuild,
  markRebuildIncomplete,
} from '#src/workers/embed-rebuild-markers.js';

const EMBEDDING_OVERLAP_TOKENS = 120;
const EMBEDDING_CHUNKS_PER_JOB = 16;
const EMBEDDING_CHUNKING_VERSION = 'exact-token-v1';
const REBUILD_MARK_RETRY_MS = 30_000;

interface EmbedWorkerDeps {
  db: Db;
}

interface EmbedWorkerIO {
  getEnv?: typeof getEnv;
  embed?: typeof llm.embed;
  embedMany?: typeof llm.embedMany;
  getQdrantClient?: typeof qdrant.getQdrantClient;
  enqueueEmbedJob?: typeof queue.enqueueEmbedJob;
  takeIngestProcessingSlot?: typeof integrations.takeConnectionIngestSlot;
}

interface EmbedAttemptContext {
  attemptsMade: number;
  maxAttempts: number;
}

function embedFailureTags(job: Pick<Job<queue.EmbedJobData>, 'data'> | undefined) {
  const data = job?.data;
  if (!data || typeof data !== 'object') return {};
  const rawEventId =
    'rawEventId' in data && typeof data.rawEventId === 'string' ? data.rawEventId : undefined;
  const factId = 'factId' in data && typeof data.factId === 'string' ? data.factId : undefined;
  const teamId = 'teamId' in data && typeof data.teamId === 'string' ? data.teamId : undefined;
  try {
    return { scope: embedding.resolveEmbeddingScope(data), rawEventId, factId, teamId };
  } catch {
    return { rawEventId, factId, teamId };
  }
}

function embedFailureMessage(err: Error): string {
  if (
    'causeMessage' in err &&
    typeof err.causeMessage === 'string' &&
    err.causeMessage.length > 0
  ) {
    return err.causeMessage.slice(0, 500);
  }
  return err.message.slice(0, 500);
}

function embeddingChunkBudgetTokens(): number {
  return Math.max(1, Math.floor(llm.TIMELINE_MODELS.embedding.contextWindowTokens * 0.8));
}

function chunkForEmbedding(text: string) {
  const tokenBudget = embeddingChunkBudgetTokens();
  const estimatedChunks = chunkText(text, {
    targetTokens: tokenBudget,
    overlapTokens: EMBEDDING_OVERLAP_TOKENS,
  });
  return estimatedChunks
    .flatMap((chunk) => splitEmbeddingChunk(chunk.text, tokenBudget))
    .map((chunkText, index) => ({
      index,
      text: chunkText,
      tokenCount: llm.countEmbeddingTokens(chunkText),
    }));
}

function splitEmbeddingChunk(text: string, tokenBudget: number): string[] {
  if (llm.countEmbeddingTokens(text) <= tokenBudget) return [text];

  const characters = Array.from(text);
  const chunks: string[] = [];
  const overlapTokens = Math.min(EMBEDDING_OVERLAP_TOKENS, Math.max(0, tokenBudget - 1));
  let cursor = 0;
  while (cursor < characters.length) {
    let low = cursor + 1;
    let high = characters.length;
    let bestEnd = cursor;
    while (low <= high) {
      const midpoint = Math.floor((low + high) / 2);
      const candidate = characters.slice(cursor, midpoint).join('');
      if (llm.countEmbeddingTokens(candidate) <= tokenBudget) {
        bestEnd = midpoint;
        low = midpoint + 1;
      } else {
        high = midpoint - 1;
      }
    }
    if (bestEnd === cursor) {
      throw new Error('Embedding token budget cannot fit one Unicode character');
    }
    chunks.push(characters.slice(cursor, bestEnd).join(''));
    if (bestEnd === characters.length) break;

    let overlapLow = cursor + 1;
    let overlapHigh = bestEnd;
    let nextCursor = bestEnd;
    while (overlapLow <= overlapHigh) {
      const midpoint = Math.floor((overlapLow + overlapHigh) / 2);
      const overlap = characters.slice(midpoint, bestEnd).join('');
      if (llm.countEmbeddingTokens(overlap) <= overlapTokens) {
        nextCursor = midpoint;
        overlapHigh = midpoint - 1;
      } else {
        overlapLow = midpoint + 1;
      }
    }
    cursor = nextCursor;
  }
  return chunks;
}

function embeddingStartChunk(data: queue.EmbedJobData): number {
  const value = 'embeddingStartChunk' in data ? data.embeddingStartChunk : undefined;
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
}

function embeddingSourceHash(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

function expectedEmbeddingSourceHash(data: queue.EmbedJobData): string | null {
  const value = 'embeddingSourceHash' in data ? data.embeddingSourceHash : undefined;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function expectedEmbeddingChunkingVersion(data: queue.EmbedJobData): string | null {
  const value = 'embeddingChunkingVersion' in data ? data.embeddingChunkingVersion : undefined;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function embeddingModel(data: queue.EmbedJobData): string {
  const value = 'embeddingModel' in data ? data.embeddingModel : undefined;
  return typeof value === 'string' && value.length > 0 ? value : llm.TIMELINE_MODELS.embedding.id;
}

function continuationJob(
  data: queue.EmbedJobData,
  nextChunk: number,
  sourceHash: string,
  model: string,
  audience: string,
): queue.EmbedJobData {
  return {
    ...data,
    embeddingStartChunk: nextChunk,
    embeddingSourceHash: sourceHash,
    embeddingChunkingVersion: EMBEDDING_CHUNKING_VERSION,
    embeddingAudience: audience,
    embeddingModel: model,
  };
}

/** Audience a continuation's earlier batches published; null for older jobs. */
function expectedEmbeddingAudience(data: queue.EmbedJobData): string | null {
  const value = 'embeddingAudience' in data ? data.embeddingAudience : undefined;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function restartJob(data: queue.EmbedJobData): queue.EmbedJobData {
  const {
    embeddingStartChunk: _start,
    embeddingSourceHash: _hash,
    embeddingChunkingVersion: _chunkingVersion,
    embeddingAudience: _audience,
    embeddingModel: _model,
    ...rest
  } = data;
  return rest;
}

/**
 * The audience a published point admits. Interactive search trusts these
 * payload fields, so a job may publish only while they still match the row.
 */
function publicationAudience(plan: embedding.EmbeddingPlan): string {
  const overrides = plan.payloadOverrides;
  return JSON.stringify([
    overrides.event_id ?? null,
    overrides.visibility ?? 'team',
    overrides.visibility_owner_user_id ?? null,
    [...(overrides.visibility_user_ids ?? [])].sort(),
    overrides.author_user_id ?? plan.authorUserId,
  ]);
}

/** Audience plus text: a source whose version differs needs its points rebuilt. */
function publicationVersion(plan: embedding.EmbeddingPlan): string {
  return `${publicationAudience(plan)}:${embeddingSourceHash(plan.text)}`;
}

/** Current plan for the job's source, or null once the source is gone. */
async function currentEmbeddingPlan(
  db: Db,
  data: queue.EmbedJobData,
  scope: qdrant.PointScope,
): Promise<embedding.EmbeddingPlan | null> {
  try {
    return await embedding.buildEmbeddingPlan(db, data, scope);
  } catch (err) {
    if (err instanceof UnrecoverableError) return null;
    throw err;
  }
}

/** Source id for a scope whose withdrawn rows still need their points removed. */
function withdrawnSourceId(data: queue.EmbedJobData, scope: qdrant.PointScope): string | null {
  if (scope === 'calendar_event' && 'calendarEventId' in data && data.calendarEventId) {
    return data.calendarEventId;
  }
  // A deleted chunk, or one whose document was deleted, keeps no points.
  if (scope === 'doc_chunk' && 'documentChunkId' in data && data.documentChunkId) {
    return data.documentChunkId;
  }
  if (scope === 'meeting_chunk' && 'meetingChunkId' in data && data.meetingChunkId) {
    return data.meetingChunkId;
  }
  return null;
}

function vectorForChunk(result: llm.EmbedManyResult, index: number): number[] {
  const vector = result.vectors[index];
  if (!vector) {
    throw new Error(
      `embedMany returned ${String(result.vectors.length)} vectors for chunk index ${String(index)}`,
    );
  }
  return vector;
}

function embeddingBatchErrorMessage(err: unknown): string {
  if (err instanceof Error) {
    const causeMessage =
      'causeMessage' in err && typeof err.causeMessage === 'string' ? err.causeMessage : '';
    return `${err.message} ${causeMessage}`.toLowerCase();
  }
  return String(err).toLowerCase();
}

function embeddingBatchErrorName(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const row = err as { name?: unknown; causeName?: unknown; cause?: unknown };
  const ownName = typeof row.name === 'string' ? row.name : '';
  const causeName = typeof row.causeName === 'string' ? row.causeName : '';
  const nestedName = row.cause ? embeddingBatchErrorName(row.cause) : '';
  return [ownName, causeName, nestedName].filter(Boolean).join(' ');
}

function isRetryableProviderOutageMessage(message: string): boolean {
  return (
    message.includes('429') ||
    message.includes('5xx') ||
    /\b5\d\d\b/.test(message) ||
    message.includes('rate limit') ||
    message.includes('timeout') ||
    message.includes('timed out') ||
    message.includes('temporar') ||
    message.includes('unavailable') ||
    message.includes('overloaded') ||
    message.includes('network') ||
    message.includes('econn')
  );
}

function embeddingBatchStatusCodes(err: unknown): number[] {
  if (err instanceof AggregateError) {
    return err.errors.flatMap(embeddingBatchStatusCodes);
  }
  if (!err || typeof err !== 'object') return [];
  const row = err as {
    cause?: unknown;
    status?: unknown;
    statusCode?: unknown;
    responseStatus?: unknown;
  };
  const ownStatus = row.statusCode ?? row.status ?? row.responseStatus;
  const nested = row.cause ? embeddingBatchStatusCodes(row.cause) : [];
  return typeof ownStatus === 'number' ? [ownStatus, ...nested] : nested;
}

function hasNonBatchClientStatus(err: unknown): boolean {
  return embeddingBatchStatusCodes(err).some(
    (status) => status >= 400 && status < 500 && status !== 408 && status !== 413 && status !== 429,
  );
}

function hasRetryableProviderStatus(err: unknown): boolean {
  return embeddingBatchStatusCodes(err).some(
    (status) => status === 408 || status === 429 || status >= 500,
  );
}

function hasRetryableProviderFlag(err: unknown): boolean {
  if (err instanceof AggregateError) {
    return err.errors.some(hasRetryableProviderFlag);
  }
  if (!err || typeof err !== 'object') return false;
  const row = err as { cause?: unknown; isRetryable?: unknown };
  return row.isRetryable === true || Boolean(row.cause && hasRetryableProviderFlag(row.cause));
}

function isLastQueueAttempt(attempt: EmbedAttemptContext | undefined): boolean {
  return Boolean(
    attempt && attempt.maxAttempts > 0 && attempt.attemptsMade + 1 >= attempt.maxAttempts,
  );
}

function shouldSplitEmbeddingBatch(err: unknown, attempt?: EmbedAttemptContext): boolean {
  const message = embeddingBatchErrorMessage(err);
  const explicitBatchLimit =
    message.includes('413') ||
    message.includes('payload too large') ||
    message.includes('request body') ||
    message.includes('body size') ||
    message.includes('too many input') ||
    message.includes('too many values') ||
    message.includes('max tokens') ||
    message.includes('maximum context') ||
    message.includes('context length');
  if (explicitBatchLimit) return true;

  return (
    isLastQueueAttempt(attempt) &&
    embeddingBatchErrorName(err).includes('AI_APICallError') &&
    !hasNonBatchClientStatus(err) &&
    !hasRetryableProviderStatus(err) &&
    !hasRetryableProviderFlag(err) &&
    !isRetryableProviderOutageMessage(message)
  );
}

function validateEmbedManyResult(result: llm.EmbedManyResult, expectedCount: number): void {
  if (result.vectors.length !== expectedCount) {
    throw new Error(
      `embedMany returned ${String(result.vectors.length)} vectors for ${String(expectedCount)} chunks`,
    );
  }
  const dimensions = result.vectors[0]?.length;
  for (const [index, vector] of result.vectors.entries()) {
    if (dimensions !== undefined && vector.length !== dimensions) {
      throw new Error(
        `embedMany returned vector ${String(index)} with ${String(
          vector.length,
        )} dimensions; expected ${String(dimensions)}`,
      );
    }
    const invalidIndex = vector.findIndex((value) => !Number.isFinite(value));
    if (invalidIndex !== -1) {
      throw new Error(
        `embedMany returned non-finite value at vector ${String(index)}, dimension ${String(
          invalidIndex,
        )}`,
      );
    }
  }
}

async function embedTextBatch(
  embedMany: NonNullable<EmbedWorkerIO['embedMany']>,
  texts: string[],
  attempt?: EmbedAttemptContext,
): Promise<llm.EmbedManyResult> {
  try {
    return await embedMany({ texts });
  } catch (err) {
    if (isBillingAdmissionError(err)) throw err;
    if (texts.length <= 1 || !shouldSplitEmbeddingBatch(err, attempt)) throw err;
    const midpoint = Math.ceil(texts.length / 2);
    const first = await embedTextBatch(embedMany, texts.slice(0, midpoint), attempt);
    const second = await embedTextBatch(embedMany, texts.slice(midpoint), attempt);
    if (first.model !== second.model) {
      throw new Error(
        `embedMany split batches returned different models: ${first.model}, ${second.model}`,
      );
    }
    return { vectors: [...first.vectors, ...second.vectors], model: first.model };
  }
}

async function readVisibilityStamp(
  db: Db,
  teamId: string,
  rawEventId: string,
): Promise<string | null> {
  const rows = await db
    .select({ stamp: sql<string | null>`${rawEvents.sourceMetadata} ->> 'visibility_generation'` })
    .from(rawEvents)
    .where(and(eq(rawEvents.id, rawEventId), eq(rawEvents.teamId, teamId)))
    .limit(1);
  return rows[0]?.stamp ?? null;
}

async function finalizeSourceEmbedding(input: {
  db: Db;
  client: qdrant.QdrantClient;
  data: queue.EmbedJobData;
  scope: qdrant.PointScope;
  sourceUpdatedAt?: Date;
  sourceId: string;
  model: string;
  chunkCount: number;
  /** False for a shadow rebuild: shared readiness markers describe the active collection. */
  writesActiveCollection: boolean;
  /** Audience the published points carry; the indexed marker needs a match. */
  audience: Pick<qdrant.QdrantPayload, 'visibility' | 'visibility_user_ids'>;
  /** False once the source no longer matches what this job published. */
  stillPublished: () => Promise<boolean>;
}): Promise<boolean> {
  // A newer version may already have published past this job's chunk count.
  // Check before trimming, so a crash between the trim and the repair below
  // cannot leave that version without its tail.
  if (!(await input.stillPublished())) return false;
  await input.client.deletePointsForSourceFromChunk({
    teamId: input.data.teamId,
    scope: input.scope,
    sourceId: input.sourceId,
    model: input.model,
    minChunkIndex: input.chunkCount,
  });
  // The trim keys on chunk index alone. A newer job for a changed source may
  // already have published chunks past this job's count, and the trim just
  // removed them. Do not mark the source indexed; the caller rebuilds it.
  // Read the visibility generation before that check. Every visibility change
  // advances it, and so does the change's later point delete; a change and
  // its reversal restore the audience but not the generation, so the marker
  // write below matches only if no change or delete ran since the check.
  const visibilityStamp =
    input.writesActiveCollection && input.scope === 'event' && 'rawEventId' in input.data
      ? await readVisibilityStamp(input.db, input.data.teamId, input.data.rawEventId)
      : null;
  if (!(await input.stillPublished())) return false;

  // Shadow-collection rebuilds must not change readiness in the live retrieval index.
  if (
    input.writesActiveCollection &&
    input.scope === 'doc_chunk' &&
    'documentChunkId' in input.data
  )
    await completeWebsiteChunk(
      input.db,
      input.data.teamId,
      input.data.documentChunkId,
      input.model,
    );

  if (input.writesActiveCollection && input.sourceUpdatedAt) {
    await input.db
      .insert(sourceIndexReceipts)
      .values({
        teamId: input.data.teamId,
        kind: input.scope,
        sourceId: input.sourceId,
        model: input.model,
        sourceUpdatedAt: input.sourceUpdatedAt,
      })
      .onConflictDoUpdate({
        target: [
          sourceIndexReceipts.teamId,
          sourceIndexReceipts.kind,
          sourceIndexReceipts.sourceId,
        ],
        set: { model: input.model, sourceUpdatedAt: input.sourceUpdatedAt, indexedAt: new Date() },
        setWhere: sql`${sourceIndexReceipts.sourceUpdatedAt} <= ${input.sourceUpdatedAt.toISOString()}::timestamptz`,
      });
  }
  if (input.writesActiveCollection && input.scope === 'event' && 'rawEventId' in input.data) {
    const successPatch = JSON.stringify({
      embedded_at: new Date().toISOString(),
      embedding_model: input.model,
      embedding_chunks: input.chunkCount,
    });
    const marked = await input.db
      .update(rawEvents)
      .set({
        // A legacy visibility skip no longer applies once the event is indexed.
        sourceMetadata: sql`(COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - 'embedding_failed_at' - 'embedding_error' - 'embedding_skipped_at' - 'embedding_skipped_reason') || ${successPatch}::jsonb`,
      })
      .where(
        and(
          eq(rawEvents.id, input.data.rawEventId),
          // An audience change after the publish check clears `embedded_at`
          // and re-embeds; do not restamp the row as indexed for the old one.
          eq(rawEvents.visibility, input.audience.visibility),
          sql`(${rawEvents.sourceMetadata} ->> 'visibility_generation') IS NOT DISTINCT FROM ${visibilityStamp}::text`,
          sql`COALESCE(${rawEvents.visibilityUserIds}, '{}'::uuid[]) = ${`{${(input.audience.visibility_user_ids ?? []).join(',')}}`}::uuid[]`,
        ),
      )
      .returning({ id: rawEvents.id });
    // An audience change since the publish check matched no row: the change
    // re-embeds the event, so this job did not leave it indexed.
    if (marked.length === 0) return false;
  }
  if (input.scope === 'event')
    trackProductEventBestEffort({ kind: 'team', teamId: input.data.teamId }, 'source_indexed', {
      source: 'event',
    });
  return true;
}

export async function processEmbedJob(
  deps: EmbedWorkerDeps,
  data: queue.EmbedJobData,
  io: EmbedWorkerIO = {},
  attempt?: EmbedAttemptContext,
) {
  const env = (io.getEnv ?? getEnv)();
  if (!env.OPENROUTER_API_KEY) {
    throw new UnrecoverableError('embed: OPENROUTER_API_KEY not configured');
  }
  if (!env.QDRANT_URL) {
    throw new UnrecoverableError('embed: QDRANT_URL not configured');
  }

  const scope = embedding.resolveEmbeddingScope(data);
  const plan = await embedding.buildEmbeddingPlan(deps.db, data, scope);
  // Removes a withdrawn source's points. A restore that published before the
  // delete just lost its points, so republish it; a restore that commits
  // later enqueues its own job, which runs after this delete.
  const withdraw = async (
    client: qdrant.QdrantClient,
    target: { scope: qdrant.PointScope; sourceId: string; model: string },
  ): Promise<'source_withdrawn' | 'restored_during_withdrawal'> => {
    // Success clears a rebuild mark, so the points must be confirmed gone, not
    // only acknowledged; a failed check throws and the job retries.
    await client.deletePointsForSource({ teamId: data.teamId, ...target, verifyDeleted: true });
    if (!(await currentEmbeddingPlan(deps.db, data, scope))) return 'source_withdrawn';
    await (io.enqueueEmbedJob ?? queue.enqueueEmbedJob)(restartJob(data));
    return 'restored_during_withdrawal';
  };
  if (!plan) {
    // No-op (e.g. object_change with empty summary). A deleted calendar event
    // or chunk also drops its points: deletion cleanup is best-effort, and
    // this job is how a failed cleanup converges.
    const withdrawnId = withdrawnSourceId(data, scope);
    if (withdrawnId) {
      const getQdrantClient = io.getQdrantClient ?? qdrant.getQdrantClient;
      const client = getQdrantClient(
        data.targetCollection ? { collection: data.targetCollection, requireExisting: true } : {},
      );
      const reason = await withdraw(client, {
        scope,
        sourceId: withdrawnId,
        model: embeddingModel(data),
      });
      return { skipped: true, reason };
    }
    return { skipped: true };
  }

  if ('rawEventId' in data && data.rawEventId && data.scope !== 'fact') {
    const [eventRow] = await deps.db
      .select({ source: rawEvents.source, sourceMetadata: rawEvents.sourceMetadata })
      .from(rawEvents)
      .where(eq(rawEvents.id, data.rawEventId))
      .limit(1);
    const integrationId = integrations.integrationIdFromSourceMetadata(eventRow?.sourceMetadata);
    if (eventRow?.source === 'integration' && integrationId) {
      const slot = await (io.takeIngestProcessingSlot ?? integrations.takeConnectionIngestSlot)({
        integrationId,
        stage: 'embed',
      });
      if (!slot.allowed) {
        return { delayed: true as const, retryAfterMs: slot.retryAfterMs };
      }
    }
  }

  // LLM calls BEFORE Qdrant writes so transient embedding failures retry
  // cleanly. Long source text is split into multiple deterministic points
  // instead of being truncated, preserving retrievable evidence.
  const embed =
    io.embed ??
    (async ({ text }) => {
      const result = await llm.embedMany({ texts: [text] }, { maxRetries: 0 });
      return { vector: vectorForChunk(result, 0), model: result.model };
    });
  const embedMany =
    io.embedMany ??
    (io.embed
      ? async ({ texts }: { texts: string[] }) => {
          const results = [];
          for (const text of texts) {
            results.push(await embed({ text }));
          }
          return {
            vectors: results.map((result) => result.vector),
            model: results[0]?.model ?? llm.TIMELINE_MODELS.embedding.id,
          };
        }
      : async ({ texts }: { texts: string[] }) => llm.embedMany({ texts }, { maxRetries: 0 }));
  const chunks = chunkForEmbedding(plan.text);
  const startChunk = embeddingStartChunk(data);
  const sourceHash = embeddingSourceHash(plan.text);
  const expectedSourceHash = expectedEmbeddingSourceHash(data);
  const expectedChunkingVersion = expectedEmbeddingChunkingVersion(data);
  const expectedAudience = expectedEmbeddingAudience(data);
  if (
    startChunk > 0 &&
    (expectedSourceHash !== sourceHash ||
      expectedChunkingVersion !== EMBEDDING_CHUNKING_VERSION ||
      // An audience change since the earlier batches removed their points. A
      // continuation queued before audiences were carried cannot prove it
      // missed one, so it restarts too.
      expectedAudience !== publicationAudience(plan))
  ) {
    const enqueueEmbedJob = io.enqueueEmbedJob ?? queue.enqueueEmbedJob;
    await enqueueEmbedJob(restartJob(data));
    return {
      skipped: true,
      reason: 'stale_continuation',
      scope: plan.scope,
      sourceId: plan.sourceId,
    };
  }
  const chunksForJob = chunks.slice(startChunk, startChunk + EMBEDDING_CHUNKS_PER_JOB);
  const getQdrantClient = io.getQdrantClient ?? qdrant.getQdrantClient;
  const client = getQdrantClient(
    data.targetCollection ? { collection: data.targetCollection, requireExisting: true } : {},
  );
  // Any audience change deletes every point for the source, even one that
  // later returns to the original audience. The previous batch's last point
  // shows whether the earlier batches survived; that batch wrote it under the
  // model this continuation carries.
  if (startChunk > 0) {
    const previous = qdrant.buildChunkedPointId(
      plan.scope,
      plan.sourceId,
      embeddingModel(data),
      Math.min(startChunk, chunks.length) - 1,
    );
    if (!(await client.pointsExist([previous])).has(previous)) {
      await (io.enqueueEmbedJob ?? queue.enqueueEmbedJob)(restartJob(data));
      return {
        skipped: true,
        reason: 'stale_continuation',
        scope: plan.scope,
        sourceId: plan.sourceId,
      };
    }
  }
  const publishedVersion = publicationVersion(plan);
  const stillPublished = async (model: string): Promise<boolean> => {
    const latest = await currentEmbeddingPlan(deps.db, data, scope);
    if (latest && publicationVersion(latest) === publishedVersion) {
      // An audience change and its reversal while this job ran leave the same
      // version but delete the source's points; only the points show it.
      const ids = qdrant.buildChunkedPointIds(plan.scope, plan.sourceId, model, chunks.length);
      const stored = await client.pointsExist(ids);
      if (ids.every((id) => stored.has(id))) return true;
    }
    if (latest) {
      await (io.enqueueEmbedJob ?? queue.enqueueEmbedJob)(restartJob(data));
    } else {
      await withdraw(client, { scope: plan.scope, sourceId: plan.sourceId, model });
    }
    return false;
  };
  if (chunksForJob.length === 0) {
    const model = embeddingModel(data);
    const finalized = await finalizeSourceEmbedding({
      db: deps.db,
      client,
      data,
      scope: plan.scope,
      sourceId: plan.sourceId,
      ...(plan.sourceUpdatedAt ? { sourceUpdatedAt: plan.sourceUpdatedAt } : {}),
      model,
      chunkCount: chunks.length,
      writesActiveCollection:
        !data.targetCollection || data.targetCollection === env.QDRANT_COLLECTION,
      audience: {
        visibility: plan.payloadOverrides.visibility ?? 'team',
        visibility_user_ids: plan.payloadOverrides.visibility_user_ids ?? null,
      },
      stillPublished: () => stillPublished(model),
    });
    return {
      skipped: true,
      reason: finalized ? 'empty_continuation_finalized' : 'superseded_during_finalize',
      scope: plan.scope,
      sourceId: plan.sourceId,
      ...(plan.sourceUpdatedAt ? { sourceUpdatedAt: plan.sourceUpdatedAt } : {}),
      model,
    };
  }
  const result = await embedTextBatch(
    embedMany,
    chunksForJob.map((chunk) => chunk.text),
    attempt,
  );
  validateEmbedManyResult(result, chunksForJob.length);
  const embeddedChunks = chunksForJob.map((chunk, index) => ({
    ...chunk,
    vector: vectorForChunk(result, index),
    model: result.model,
  }));
  const model = result.model;
  if (!model) return { skipped: true };

  const basePayload = embedding.blankEmbeddingPayload({
    teamId: data.teamId,
    occurredAt: plan.occurredAt,
    authorUserId: plan.authorUserId,
    model,
    sourceKind: plan.sourceKind,
  });
  const payload: qdrant.QdrantPayload = {
    ...basePayload,
    ...plan.payloadOverrides,
    embedding_model: model,
    source_scope: plan.scope,
    source_id: plan.sourceId,
    chunk_index: 0,
  };
  const pointIds = [];
  for (const chunk of embeddedChunks) {
    const pointId = qdrant.buildChunkedPointId(plan.scope, plan.sourceId, chunk.model, chunk.index);
    pointIds.push(pointId);
    await client.upsertVector(pointId, chunk.vector, { ...payload, chunk_index: chunk.index });
  }

  // A correction may replace this source while the provider is embedding it.
  if (plan.scope === 'doc_chunk') {
    const [current] = await deps.db
      .select({ id: documentChunks.id })
      .from(documentChunks)
      .where(and(eq(documentChunks.teamId, data.teamId), eq(documentChunks.id, plan.sourceId)));
    if (!current) {
      await client.deletePointsForSource({
        teamId: data.teamId,
        scope: plan.scope,
        sourceId: plan.sourceId,
        model,
      });
      return { skipped: true, reason: 'superseded_document_chunk' };
    }
  }

  // The plan was read before the provider call. If the source was deleted or
  // its audience changed meanwhile, these points may carry a stale audience
  // and may have overwritten a newer job's points. Re-read after the upsert:
  // any change that committed earlier is caught here, and a later change runs
  // its own point deletion and re-embed after this write.
  const current = await currentEmbeddingPlan(deps.db, data, scope);
  if (!current) {
    const reason = await withdraw(client, { scope: plan.scope, sourceId: plan.sourceId, model });
    return { skipped: true, reason };
  }
  if (publicationAudience(current) !== publicationAudience(plan)) {
    await client.deletePointsForSource({
      teamId: data.teamId,
      scope: plan.scope,
      sourceId: plan.sourceId,
      model,
    });
    const enqueueEmbedJob = io.enqueueEmbedJob ?? queue.enqueueEmbedJob;
    await enqueueEmbedJob(restartJob(data));
    return {
      skipped: true,
      reason: 'audience_changed',
      scope: plan.scope,
      sourceId: plan.sourceId,
    };
  }

  const nextChunk = startChunk + embeddedChunks.length;
  if (nextChunk < chunks.length) {
    const enqueueEmbedJob = io.enqueueEmbedJob ?? queue.enqueueEmbedJob;
    await enqueueEmbedJob(
      continuationJob(data, nextChunk, sourceHash, model, publicationAudience(plan)),
    );
  } else {
    const finalized = await finalizeSourceEmbedding({
      db: deps.db,
      client,
      data,
      scope: plan.scope,
      sourceId: plan.sourceId,
      ...(plan.sourceUpdatedAt ? { sourceUpdatedAt: plan.sourceUpdatedAt } : {}),
      model,
      chunkCount: chunks.length,
      writesActiveCollection:
        !data.targetCollection || data.targetCollection === env.QDRANT_COLLECTION,
      audience: {
        visibility: plan.payloadOverrides.visibility ?? 'team',
        visibility_user_ids: plan.payloadOverrides.visibility_user_ids ?? null,
      },
      stillPublished: () => stillPublished(model),
    });
    if (!finalized) {
      return {
        skipped: true,
        reason: 'superseded_during_finalize',
        scope: plan.scope,
        sourceId: plan.sourceId,
      };
    }
  }

  return { scope: plan.scope, sourceId: plan.sourceId, model, pointId: pointIds[0], pointIds };
}

/**
 * Embed worker: writes one or more Qdrant chunk points per source row using the
 * pinned embedding model. Phase 5 covers {raw_event, fact}; Phase 8 follow-ups
 * add {object, object_note, object_change, entity}.
 *
 * Idempotency comes from deterministic Qdrant point ids derived from
 * (scope, sourceId, embedding_model, chunk_index). A duplicate enqueue upserts
 * the same point(s) and costs at most the same embedding calls.
 *
 * Failure modes:
 *   - `OPENROUTER_API_KEY` or `QDRANT_URL` unset → UnrecoverableError.
 *   - Source row missing / wrong team → UnrecoverableError.
 *   - Non-team visibility raw event → stamp skip reason, return success.
 *   - Empty text (e.g. object_change with no narrative) → success no-op.
 *   - LLM or Qdrant transient errors → BullMQ retries.
 */
export function startEmbedWorker(deps: EmbedWorkerDeps): Worker<queue.EmbedJobData> {
  return startQueueWorker<queue.EmbedJobData, unknown>({
    queue: queue.QUEUE_NAMES.embed,
    db: deps.db,
    // Bound by provider latency rather than CPU; modest parallelism avoids
    // hammering the embedding provider.
    concurrency: 4,
    billing: { operationClass: 'embedding', teamId: (data) => data.teamId },
    process: async (job, context) => {
      const attempt = { attemptsMade: job.attemptsMade, maxAttempts: job.opts.attempts ?? 1 };
      const rebuild = rebuildCollection(job.data, getEnv().QDRANT_COLLECTION);
      if (!rebuild) return processEmbedJob(deps, job.data, {}, attempt);
      return trackRebuild(
        getRedisConnection('queue'),
        rebuild,
        job.data,
        (handOff) =>
          processEmbedJob(
            deps,
            job.data,
            {
              // Every follow-up this job enqueues continues the same source.
              enqueueEmbedJob: async (next) => {
                await queue.enqueueEmbedJob(next);
                handOff();
              },
            },
            attempt,
          ),
        // Deferral keeps the attempt and leaves the job queued, so the
        // cutover gate stays closed until the mark can be written.
        () => context.defer(REBUILD_MARK_RETRY_MS),
        // A rate-limited job is deferred and runs again before it publishes.
        integrations.isDelayedIngestResult,
      );
    },
    failure: { tags: embedFailureTags },
    onTerminalFailure: async (job, err) => {
      const rebuild = rebuildCollection(job.data, getEnv().QDRANT_COLLECTION);
      if (rebuild) {
        // Shared markers describe the active collection; the rebuild's own
        // mark, set before the job ran, stays set instead. Re-marking covers
        // a duplicate job for the same source that succeeded meanwhile.
        await markRebuildIncomplete(getRedisConnection('queue'), rebuild, job.data);
        return;
      }
      // Only raw-event-scope failures land on raw_events.source_metadata, which
      // the UI surfaces. Other scopes are recovered via the reembed script.
      const scope = embedding.resolveEmbeddingScope(job.data);
      if (scope !== 'event') return;
      if (!('rawEventId' in job.data) || !job.data.rawEventId) return;
      const patch = JSON.stringify({
        embedding_failed_at: new Date().toISOString(),
        embedding_error: embedFailureMessage(err),
      });
      await deps.db
        .update(rawEvents)
        .set({
          sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${patch}::jsonb`,
        })
        .where(
          sql`${rawEvents.id} = ${job.data.rawEventId} AND NOT (COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) ? 'embedded_at')`,
        );
    },
    logCompleted: true,
  });
}

export const embedWorkerInternals = {
  embedFailureTags,
  embedFailureMessage,
  splitEmbeddingChunk,
  embeddingOverlapTokens: EMBEDDING_OVERLAP_TOKENS,
  embeddingChunksPerJob: EMBEDDING_CHUNKS_PER_JOB,
  embeddingChunkingVersion: EMBEDDING_CHUNKING_VERSION,
  publicationAudience,
};
