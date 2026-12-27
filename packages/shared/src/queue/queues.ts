import { Queue, type JobsOptions } from 'bullmq';

import { driveExtractResumeJobIdentity } from '#src/integrations/google-drive-scheduling.js';
import { defaultDigestWindow } from '#src/messaging/digest-window.js';
import { tagOperatorJob } from '#src/platform-admin/runtime.js';
import { getQueueRedisConnection } from '#src/queue/connection.js';

type TimelineQueue<TData> = Queue<TData, unknown, string, TData, unknown, string>;

export const QUEUE_NAMES = {
  transcribe: 'transcribe',
  emailInbound: 'email-inbound',
  slackInbound: 'slack-inbound',
  extract: 'extract',
  embed: 'embed',
  overdueScan: 'overdue-scan',
  // Keeps a rolling window of child occurrence rows warm for recurring calendar parents.
  calendarRecurrence: 'calendar-recurrence',
  googleCalendar: 'google-calendar',
  // Document extraction fans out to one `embed` job per chunk on the shared embed queue.
  documentExtract: 'document-extract',
  meetingFinalize: 'meeting-finalize',
  meetingScheduler: 'meeting-scheduler',
  // Re-enqueues async-pipeline rows stuck in intermediate states: the
  // enqueue-after-commit pattern is not atomic, so a Redis failure after the
  // DB write can lose the job.
  janitor: 'janitor',
  integrationSync: 'integration-sync',
  // Routes persist inbound provider deliveries; this worker normalizes them so
  // providers never wait on targeted sync work.
  webhookDelivery: 'webhook-delivery',
  mcpHealth: 'mcp-health',
  teamExport: 'team-export',
  suggestions: 'suggestions',
  dailyDigest: 'daily-digest',
  scheduledUpdates: 'scheduled-updates',
  objectSummary: 'object-summary',
  taskCategory: 'task-category',
  reconciliation: 'reconciliation',
  timelineMomentPresentation: 'timeline-moment-presentation',
  // Drains the materialized-moment refresh queue and writes moment headlines.
  timelineMoments: 'timeline-moments',
  // Durable direct-message agent work. The UUID job id matches the persisted turn.
  conversationAgent: 'conversation-agent',
  chatDelivery: 'chat-delivery',
  // Admission allows one active run per team.
  websiteScan: 'website-scan',
  websiteScheduler: 'website-scheduler',
  boardQualification: 'board-qualification',
  teamLifecycle: 'team-lifecycle',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

function createTimelineQueue<TData>(
  name: QueueName,
  defaultJobOptions: JobsOptions,
): TimelineQueue<TData> {
  const queue = new Queue<TData, unknown, string, TData, unknown, string>(name, {
    connection: getQueueRedisConnection(),
    defaultJobOptions,
  });
  const add = queue.add.bind(queue);
  queue.add = async (jobName, data, options) => add(jobName, await tagOperatorJob(data), options);
  const bulkMethod: unknown = Reflect.get(queue, 'addBulk');
  if (typeof bulkMethod === 'function') {
    const addBulk = queue.addBulk.bind(queue);
    queue.addBulk = async (jobs) =>
      addBulk(
        await Promise.all(
          jobs.map(async (job) => ({ ...job, data: await tagOperatorJob(job.data) })),
        ),
      );
  }
  return queue;
}

async function upsertCronScheduler<TData>(
  queue: TimelineQueue<TData>,
  schedulerId: string,
  pattern: string,
  job: { name: string; data: TData },
): Promise<void> {
  await queue.upsertJobScheduler(schedulerId, { pattern }, job);
}

interface QueueHandle<TData> {
  get: () => TimelineQueue<TData>;
  close: () => Promise<void>;
}

const queueRegistry = new Map<QueueName, QueueHandle<unknown>>();

/** One lazily created producer per queue name; `closeTimelineQueue` releases it. */
function defineQueue<TData>(name: QueueName, defaultJobOptions: JobsOptions): QueueHandle<TData> {
  let instance: TimelineQueue<TData> | undefined;
  const handle: QueueHandle<TData> = {
    get: () => (instance ??= createTimelineQueue<TData>(name, defaultJobOptions)),
    close: async () => {
      const current = instance;
      instance = undefined;
      await current?.close().catch(() => undefined);
    },
  };
  queueRegistry.set(name, handle);
  return handle;
}

export async function closeTimelineQueue(name: QueueName): Promise<void> {
  await queueRegistry.get(name)?.close();
}

/** Close every producer this process opened. */
export async function closeTimelineQueues(): Promise<void> {
  await Promise.all([...queueRegistry.values()].map((handle) => handle.close()));
}

/**
 * Scheduler payload sentinels for jobs that sweep every workspace. They are
 * never real team or integration ids, so tenant guards and billing skip them.
 */
export const GLOBAL_TICK_TEAM_ID = '__all__';
export const GLOBAL_TICK_INTEGRATION_ID = '__tick__';

export function isGlobalTickId(value: unknown): boolean {
  return value === GLOBAL_TICK_TEAM_ID || value === GLOBAL_TICK_INTEGRATION_ID;
}

export function isGlobalTickJob(data: unknown): boolean {
  if (!data || typeof data !== 'object') return false;
  return (
    isGlobalTickId(Reflect.get(data, 'teamId')) ||
    isGlobalTickId(Reflect.get(data, 'integrationId'))
  );
}

export interface TranscribeJobData {
  rawEventId: string;
  teamId: string;
  audioKey: string;
}

const transcribeQueue = defineQueue<TranscribeJobData>(QUEUE_NAMES.transcribe, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getTranscribeQueue = transcribeQueue.get;

export async function enqueueTranscribeJob(
  data: TranscribeJobData,
  options?: { deduplicate?: boolean },
): Promise<void> {
  const queue = getTranscribeQueue();
  if (!options?.deduplicate) {
    await queue.add('transcribe', data);
    return;
  }
  const jobId = `email-audio-${data.teamId}-${data.rawEventId}`;
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    if (state === 'failed') {
      try {
        await existing.retry('failed', { resetAttemptsMade: true, resetAttemptsStarted: true });
      } catch (err) {
        // Another replay may already have retried this same job.
        const state = await existing.getState();
        if (state === 'failed' || state === 'unknown') throw err;
      }
    }
    if (state !== 'unknown') return;
  }
  // BullMQ atomically deduplicates concurrent submissions, including a lost ACK.
  await queue.add('transcribe', data, { jobId });
}

export interface ExtractJobData {
  rawEventId: string;
  teamId: string;
}

const extractQueue = defineQueue<ExtractJobData>(QUEUE_NAMES.extract, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getExtractQueue = extractQueue.get;

export async function enqueueExtractJob(data: ExtractJobData): Promise<void> {
  // Same no-jobId-dedup rationale as transcribe: row-level idempotency lives
  // in the worker, which skips when facts for (rawEventId, modelVersion)
  // already exist. A duplicate enqueue costs at most one extra DB lookup.
  await getExtractQueue().add('extract', data);
}

export type SuggestionJobData =
  | SuggestionRawEventJobData
  | SuggestionConversationReviewJobData
  | SuggestionDocumentJobData
  | SuggestionObjectCleanupJobData
  | SuggestionGithubTaskProposalJobData
  | { scope: 'record_maintenance'; teamId: string };

export interface SuggestionRawEventJobData {
  rawEventId: string;
  teamId: string;
  /**
   * Set at capture, when extraction is queued too and will hand the event over
   * with its facts. Keeps one event from paying for a proposal pass on each side.
   */
  awaitExtraction?: boolean;
}

export interface SuggestionConversationReviewJobData {
  scope: 'conversation_review';
  conversationReviewId: string;
  teamId: string;
}

export interface SuggestionDocumentJobData {
  scope: 'document';
  explicitRequest?: boolean;
  teamId: string;
  documentVersionId: string;
}

export interface SuggestionObjectCleanupJobData {
  scope: 'object_cleanup';
  teamId: string;
  triggeredBy?: string;
  objectId?: string;
}

export interface SuggestionGithubTaskProposalJobData {
  scope: 'github_task_proposal';
  teamId: string;
  integrationId: string;
  externalObjectId: string;
}

function bullmqCustomJobId(parts: string[]): string {
  return parts.map((part) => encodeURIComponent(part)).join('|');
}

function suggestionJobId(data: SuggestionJobData, jobIdSuffix?: string): string | undefined {
  if ('scope' in data) {
    if (data.scope === 'document')
      return bullmqCustomJobId([
        'document-suggestions',
        data.teamId,
        data.documentVersionId,
        ...(jobIdSuffix ? [jobIdSuffix] : []),
      ]);
    if (data.scope === 'conversation_review') {
      return bullmqCustomJobId([
        'conversation-review',
        data.conversationReviewId,
        ...(jobIdSuffix ? [jobIdSuffix] : []),
      ]);
    }
    if (data.scope === 'record_maintenance') {
      return bullmqCustomJobId([
        'record-maintenance',
        data.teamId,
        ...(jobIdSuffix ? [jobIdSuffix] : []),
      ]);
    }
    if (data.scope === 'github_task_proposal') {
      return bullmqCustomJobId([
        'github-task-proposal',
        data.teamId,
        data.externalObjectId,
        ...(jobIdSuffix ? [jobIdSuffix] : []),
      ]);
    }
    return bullmqCustomJobId([
      'object-cleanup',
      data.teamId,
      data.objectId ?? 'team',
      data.triggeredBy ?? 'manual',
      ...(jobIdSuffix ? [jobIdSuffix] : []),
    ]);
  }
  return jobIdSuffix ? bullmqCustomJobId(['raw-event', data.rawEventId, jobIdSuffix]) : undefined;
}

function legacySuggestionJobIds(data: SuggestionJobData, jobIdSuffix?: string): string[] {
  if (!('scope' in data) || data.scope !== 'conversation_review') return [];
  return [
    `conversation-review:${data.conversationReviewId}${jobIdSuffix ? `:${jobIdSuffix}` : ''}`,
  ];
}

function suggestionJobIdCandidates(data: SuggestionJobData, jobIdSuffix?: string): string[] {
  const current = suggestionJobId(data, jobIdSuffix);
  if (!current) return [];
  return [current, ...legacySuggestionJobIds(data, jobIdSuffix).filter((id) => id !== current)];
}

interface ExistingJobLike {
  getState?: () => Promise<string>;
  remove?: () => Promise<void>;
  timestamp?: number;
  delay?: number;
  changeDelay?: (delay: number) => Promise<void>;
}

const SUGGESTION_JOB_DEDUPE_STATES = new Set([
  'active',
  'delayed',
  'paused',
  'prioritized',
  'waiting',
  'waiting-children',
]);

const SUGGESTION_JOB_REPLACEABLE_STATES = new Set(['completed', 'failed']);

const suggestionQueue = defineQueue<SuggestionJobData>(QUEUE_NAMES.suggestions, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 3000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getSuggestionQueue = suggestionQueue.get;

export async function enqueueSuggestionJob(
  data: SuggestionJobData,
  opts: { delayMs?: number; jobIdSuffix?: string } = {},
): Promise<{ enqueued: boolean; jobId: string | null }> {
  const jobId = suggestionJobId(data, opts.jobIdSuffix);
  const q = getSuggestionQueue();
  const jobIds = suggestionJobIdCandidates(data, opts.jobIdSuffix);
  for (const existingJobId of jobIds) {
    const existing = (await q.getJob(existingJobId)) as ExistingJobLike | null;
    if (!existing) continue;
    const state = await existing.getState?.().catch(() => null);
    if (!state || SUGGESTION_JOB_DEDUPE_STATES.has(state)) {
      return { enqueued: false, jobId: existingJobId };
    }
    if (SUGGESTION_JOB_REPLACEABLE_STATES.has(state)) {
      if (!existing.remove) return { enqueued: false, jobId: existingJobId };
      const removed = await existing.remove().then(
        () => true,
        () => false,
      );
      if (!removed) return { enqueued: false, jobId: existingJobId };
    } else {
      return { enqueued: false, jobId: existingJobId };
    }
  }
  await q.add('suggestions', data, {
    ...(jobId ? { jobId } : {}),
    ...(opts.delayMs ? { delay: opts.delayMs } : {}),
  });
  return { enqueued: true, jobId: jobId ?? null };
}

export async function removeSuggestionJob(
  data: SuggestionJobData,
  opts: { jobIdSuffix: string },
): Promise<{ removed: boolean; jobId: string }> {
  const jobId = suggestionJobId(data, opts.jobIdSuffix);
  if (!jobId) throw new Error('suggestion job id suffix required');
  const q = getSuggestionQueue();
  for (const candidateJobId of suggestionJobIdCandidates(data, opts.jobIdSuffix)) {
    const job = (await q.getJob(candidateJobId)) as ExistingJobLike | null;
    if (!job?.remove) continue;
    const removed = await job.remove().then(
      () => true,
      () => false,
    );
    if (removed) return { removed: true, jobId: candidateJobId };
  }
  return { removed: false, jobId };
}

export async function scheduleObjectCleanupSuggestions(): Promise<void> {
  await upsertCronScheduler(getSuggestionQueue(), 'object-cleanup-daily', '0 3 * * *', {
    name: 'object-cleanup-daily',
    data: { scope: 'object_cleanup', teamId: GLOBAL_TICK_TEAM_ID, triggeredBy: 'daily' },
  });
}

/**
 * Discriminated union of embed scopes. Phase 5 only had {raw_event, fact},
 * both anchored to a raw_events row. Phase 8 follow-ups add {object,
 * object_note, object_change, entity} anchored to the workspace object graph.
 *
 * Back-compat: jobs without an explicit `scope` field are treated as
 * `raw_event` (if `factId` is unset) or `fact` (if set) — see the worker
 * dispatch in apps/worker/src/workers/embed.ts.
 */
export type EmbedJobData =
  | EmbedRawEventJobData
  | EmbedFactJobData
  | EmbedObjectJobData
  | EmbedObjectNoteJobData
  | EmbedObjectChangeJobData
  | EmbedEntityJobData
  | EmbedDocChunkJobData
  | EmbedMeetingChunkJobData
  | EmbedCalendarEventJobData;

interface EmbedJobBase {
  teamId: string;
  /** Optional override used by the re-embed script to write into a new
   *  collection during a model migration. When unset, the worker writes to
   *  `QDRANT_COLLECTION`. */
  targetCollection?: string;
  /**
   * Internal continuation cursor for oversized source text. The first job
   * chunks the hydrated source, writes a bounded batch, then enqueues the same
   * source with the next chunk index until all chunks land.
   */
  embeddingStartChunk?: number;
  /**
   * Internal source-text fingerprint carried by continuation jobs. If the
   * source changes between batches, the continuation restarts at chunk 0 so
   * chunk indices never mix embeddings from two different rendered texts.
   */
  embeddingSourceHash?: string;
  /**
   * Internal chunk-layout version carried by continuation jobs. A worker
   * restarts continuations created by a different algorithm so numeric chunk
   * cursors never mix point layouts across deployments.
   */
  embeddingChunkingVersion?: string;
  /**
   * Internal audience fingerprint carried by continuation jobs. A worker
   * restarts a continuation whose source changed audience since the earlier
   * batches, so one source never publishes chunks for two audiences.
   */
  embeddingAudience?: string;
  /**
   * Internal model id carried by continuation jobs so an orphaned continuation
   * can still prune stale tail chunks even when it has no new chunk to embed.
   */
  embeddingModel?: string;
}

export interface EmbedRawEventJobData extends EmbedJobBase {
  scope?: 'raw_event';
  rawEventId: string;
  /** Legacy: when present without an explicit `scope='fact'`, the worker
   *  still treats this as fact-scope. New code should set scope explicitly. */
  factId?: string;
}

export interface EmbedFactJobData extends EmbedJobBase {
  scope: 'fact';
  rawEventId: string;
  factId: string;
}

export interface EmbedObjectJobData extends EmbedJobBase {
  scope: 'object';
  objectId: string;
}

export interface EmbedObjectNoteJobData extends EmbedJobBase {
  scope: 'object_note';
  noteId: string;
}

export interface EmbedObjectChangeJobData extends EmbedJobBase {
  scope: 'object_change';
  changeId: string;
}

export interface EmbedEntityJobData extends EmbedJobBase {
  scope: 'entity';
  entityId: string;
}

/**
 * Phase 9: one job per chunk of a finalised `document_versions` row.
 * The worker hydrates the chunk + document + version, stamps a
 * `source_kind='doc_chunk'` payload, and upserts a deterministic point
 * via `(doc_chunk, chunkId, model, chunk_index)`. Idempotent under duplicate
 * enqueue; oversized chunk text continues through bounded child jobs.
 */
export interface EmbedDocChunkJobData extends EmbedJobBase {
  scope: 'doc_chunk';
  documentChunkId: string;
}

/**
 * Phase 10: one job per `meeting_transcript_chunks` row. The worker
 * hydrates chunk + parent meeting, stamps a `source_kind='meeting_chunk'`
 * payload, and upserts via `(meeting_chunk, chunkId, model, chunk_index)`.
 * Idempotent under duplicate enqueue; oversized chunk text continues through
 * bounded child jobs. The parent raw_event (per-utterance) is embedded by the
 * standard raw_event job; this is the second, utterance-granular point.
 */
export interface EmbedMeetingChunkJobData extends EmbedJobBase {
  scope: 'meeting_chunk';
  meetingChunkId: string;
}

export interface EmbedCalendarEventJobData extends EmbedJobBase {
  scope: 'calendar_event';
  calendarEventId: string;
}

const embedQueue = defineQueue<EmbedJobData>(QUEUE_NAMES.embed, {
  attempts: 6,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getEmbedQueue = embedQueue.get;

export async function enqueueEmbedJob(data: EmbedJobData): Promise<void> {
  // Same no-jobId-dedup rationale as the other queues. Worker-side idempotency
  // is provided by deterministic Qdrant point ids derived from
  // (scope, sourceId, embedding_model, chunk_index) — duplicate enqueues upsert
  // the same point(s). Oversized sources continue through bounded child jobs.
  await getEmbedQueue().add('embed', data);
}

export async function enqueueObjectEmbedJob(
  teamId: string,
  objectId: string,
  opts: { targetCollection?: string } = {},
): Promise<void> {
  await enqueueEmbedJob({ scope: 'object', teamId, objectId, ...opts });
}

export async function enqueueObjectNoteEmbedJob(
  teamId: string,
  noteId: string,
  opts: { targetCollection?: string } = {},
): Promise<void> {
  await enqueueEmbedJob({ scope: 'object_note', teamId, noteId, ...opts });
}

export async function enqueueObjectChangeEmbedJob(
  teamId: string,
  changeId: string,
  opts: { targetCollection?: string } = {},
): Promise<void> {
  await enqueueEmbedJob({ scope: 'object_change', teamId, changeId, ...opts });
}

export async function enqueueEntityEmbedJob(
  teamId: string,
  entityId: string,
  opts: { targetCollection?: string } = {},
): Promise<void> {
  await enqueueEmbedJob({ scope: 'entity', teamId, entityId, ...opts });
}

export async function enqueueDocChunkEmbedJob(
  teamId: string,
  documentChunkId: string,
  opts: { targetCollection?: string } = {},
): Promise<void> {
  await enqueueEmbedJob({ scope: 'doc_chunk', teamId, documentChunkId, ...opts });
}

export async function enqueueMeetingChunkEmbedJob(
  teamId: string,
  meetingChunkId: string,
  opts: { targetCollection?: string } = {},
): Promise<void> {
  await enqueueEmbedJob({ scope: 'meeting_chunk', teamId, meetingChunkId, ...opts });
}

export async function enqueueCalendarEventEmbedJob(
  teamId: string,
  calendarEventId: string,
  opts: { targetCollection?: string } = {},
): Promise<void> {
  await enqueueEmbedJob({ scope: 'calendar_event', teamId, calendarEventId, ...opts });
}

export interface OverdueScanJobData {
  /** Empty payload: the scan walks every team's entities in one pass. */
  triggeredAt?: string;
}

const overdueScanQueue = defineQueue<OverdueScanJobData>(QUEUE_NAMES.overdueScan, {
  // One retry — if the scan fails, the next hourly tick will pick up
  // whatever it missed. No exponential backoff to avoid pile-up.
  attempts: 2,
  backoff: { type: 'fixed', delay: 60_000 },
  removeOnComplete: { age: 3600, count: 24 },
  removeOnFail: { age: 24 * 3600 },
});

export const getOverdueScanQueue = overdueScanQueue.get;

/**
 * Register the hourly scheduler. Safe to call on every worker boot — BullMQ
 * keys job schedulers by id, so duplicate calls upsert the same definition.
 */
export async function scheduleOverdueScan(): Promise<void> {
  // Every hour on the hour. The dedup index on notifications keys by
  // (team, user, entity, kind, date) so repeated runs within the same
  // calendar day are no-ops.
  await upsertCronScheduler(getOverdueScanQueue(), 'overdue-scan-hourly', '0 * * * *', {
    name: 'scan',
    data: {},
  });
}

export interface CalendarRecurrenceJobData {
  triggeredAt?: string;
}

const calendarRecurrenceQueue = defineQueue<CalendarRecurrenceJobData>(
  QUEUE_NAMES.calendarRecurrence,
  {
    attempts: 2,
    backoff: { type: 'fixed', delay: 60_000 },
    removeOnComplete: { age: 3600, count: 24 },
    removeOnFail: { age: 24 * 3600 },
  },
);

export const getCalendarRecurrenceQueue = calendarRecurrenceQueue.get;

export async function scheduleCalendarRecurrenceMaterialization(): Promise<void> {
  await upsertCronScheduler(
    getCalendarRecurrenceQueue(),
    'calendar-recurrence-hourly',
    '0 * * * *',
    {
      name: 'materialize',
      data: {},
    },
  );
}

export async function scheduleCalendarJobs(): Promise<void> {
  await Promise.all([
    scheduleCalendarRecurrenceMaterialization(),
    upsertCronScheduler(getCalendarRecurrenceQueue(), 'calendar-maintenance-minute', '* * * * *', {
      name: 'calendar-maintenance',
      data: {},
    }),
  ]);
}

const googleCalendarQueue = defineQueue<CalendarRecurrenceJobData>(QUEUE_NAMES.googleCalendar, {
  attempts: 2,
  removeOnComplete: { age: 3600, count: 24 },
  removeOnFail: { age: 24 * 3600 },
});

export const getGoogleCalendarQueue = googleCalendarQueue.get;

export async function scheduleGoogleCalendarImports(): Promise<void> {
  await upsertCronScheduler(
    getGoogleCalendarQueue(),
    'google-calendar-import-minute',
    '* * * * *',
    {
      name: 'poll',
      data: {},
    },
  );
}

export interface DocumentVersionExtractJobData {
  kind?: 'document';
  documentVersionId: string;
  correctionAttemptId?: string;
  teamId: string;
  /** Override target Qdrant collection for the embed fan-out — used by the
   *  redocument-embed migration script. Threaded into each chunk's embed
   *  job verbatim. */
  targetCollection?: string;
}

/**
 * Transient Drive PDF/Word/Slides extract. Bytes live in the documents
 * bucket only for the extract hop; the orchestrator writes a JSON result
 * and resumes `drive.file`. This must not create a document-drive harvest.
 */
export interface DriveTransientExtractJobData {
  kind: 'drive_transient';
  teamId: string;
  integrationId: string;
  fileId: string;
  extractId: string;
  objectKey: string;
  resultObjectKey: string;
  contentType: string;
  filename: string;
}

/** Writes the library summary for an already-chunked uploaded version. */
export interface DocumentSummaryJobData {
  kind: 'document_summary';
  teamId: string;
  documentVersionId: string;
}

export type DocumentExtractJobData =
  DocumentVersionExtractJobData | DriveTransientExtractJobData | DocumentSummaryJobData;

export function isDriveTransientExtractJob(
  data: DocumentExtractJobData,
): data is DriveTransientExtractJobData {
  return data.kind === 'drive_transient';
}

export function isDocumentSummaryJob(data: DocumentExtractJobData): data is DocumentSummaryJobData {
  return data.kind === 'document_summary';
}

const DOCUMENT_EXTRACT_JOB_DEDUPE_STATES = new Set([
  'active',
  'delayed',
  'paused',
  'prioritized',
  'waiting',
  'waiting-children',
]);

const DOCUMENT_EXTRACT_JOB_REPLACEABLE_STATES = new Set(['completed', 'failed']);

const documentExtractQueue = defineQueue<DocumentExtractJobData>(QUEUE_NAMES.documentExtract, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getDocumentExtractQueue = documentExtractQueue.get;

export async function enqueueDocumentExtractJob(data: DocumentExtractJobData): Promise<void> {
  // Document-version jobs rely on advisory locks for idempotency. Drive
  // transient extracts collapse on extractId while in flight so a stale
  // pending re-enqueue cannot stack duplicate Daytona/vision work. A
  // retained completed/failed job is replaced so a dropped resume can
  // reuse the persisted result instead of throwing on JobIdAlreadyExists.
  const q = getDocumentExtractQueue();
  const jobId = isDriveTransientExtractJob(data)
    ? bullmqCustomJobId([
        'document-extract',
        'drive-transient',
        data.integrationId,
        data.fileId,
        data.extractId,
      ])
    : isDocumentSummaryJob(data)
      ? bullmqCustomJobId(['document-extract', 'summary', data.documentVersionId])
      : data.correctionAttemptId
        ? bullmqCustomJobId(['document-extract', 'correction', data.correctionAttemptId])
        : undefined;
  if (jobId) {
    const existing = (await q.getJob(jobId)) as ExistingJobLike | null;
    if (existing) {
      const state = await existing.getState?.().catch(() => null);
      if (!state || DOCUMENT_EXTRACT_JOB_DEDUPE_STATES.has(state)) return;
      if (DOCUMENT_EXTRACT_JOB_REPLACEABLE_STATES.has(state)) {
        if (!existing.remove) return;
        const removed = await existing.remove().then(
          () => true,
          () => false,
        );
        if (!removed) return;
      } else {
        return;
      }
    }
  }
  await q.add('document-extract', data, jobId ? { jobId } : undefined);
}

// Phase 10 — Meeting finalize. Triggered by the status webhook when the
// bot reports call_ended or transcript.done. Worker generates summary,
// extracts action items, records minutes.
export interface MeetingFinalizeJobData {
  meetingId: string;
  teamId: string;
}

const meetingFinalizeQueue = defineQueue<MeetingFinalizeJobData>(QUEUE_NAMES.meetingFinalize, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getMeetingFinalizeQueue = meetingFinalizeQueue.get;

export async function enqueueMeetingFinalizeJob(data: MeetingFinalizeJobData): Promise<void> {
  // Worker-side idempotency: a finalised meeting is a no-op on re-run,
  // and the `meeting_usage` unique index protects minute double-counting.
  await getMeetingFinalizeQueue().add('meeting-finalize', data);
}

export interface MeetingSchedulerJobData {
  triggeredAt?: string;
}

const meetingSchedulerQueue = defineQueue<MeetingSchedulerJobData>(QUEUE_NAMES.meetingScheduler, {
  attempts: 2,
  backoff: { type: 'fixed', delay: 30_000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getMeetingSchedulerQueue = meetingSchedulerQueue.get;

export async function scheduleMeetingSchedulerTick(): Promise<void> {
  await upsertCronScheduler(
    getMeetingSchedulerQueue(),
    'meeting-scheduler-tick-2min',
    '*/2 * * * *',
    {
      name: 'meeting-scheduler-tick',
      data: {},
    },
  );
}

export async function enqueueMeetingSchedulerTick(): Promise<void> {
  await getMeetingSchedulerQueue().add('meeting-scheduler-tick', {
    triggeredAt: new Date().toISOString(),
  });
}

export interface JanitorJobData {
  /** Empty payload: the sweep walks every team's stuck rows in one pass. */
  triggeredAt?: string;
}

const janitorQueue = defineQueue<JanitorJobData>(QUEUE_NAMES.janitor, {
  // One retry — the next hourly tick covers a missed sweep, and the
  // re-enqueue actions are themselves idempotent (worker advisory
  // locks bail under-lock).
  attempts: 2,
  backoff: { type: 'fixed', delay: 60_000 },
  removeOnComplete: { age: 3600, count: 24 },
  removeOnFail: { age: 24 * 3600 },
});

export const getJanitorQueue = janitorQueue.get;

/**
 * Register the janitor scheduler. Safe to call on every worker boot — BullMQ
 * keys job schedulers by id, so duplicate calls upsert the same definition.
 */
export async function scheduleJanitorSweep(): Promise<void> {
  // Every 5 minutes. Each tick is two indexed SELECTs on small result
  // sets; cost is negligible. 5min cadence gives ~7.5min recovery for
  // a stuck `pending` row (5min threshold + up to 5min for next tick),
  // which beats the 30-60min you'd get from an hourly sweep without
  // adding noticeable DB load.
  await upsertCronScheduler(getJanitorQueue(), 'janitor-tick', '*/5 * * * *', {
    name: 'sweep',
    data: {},
  });
}

// Phase 11 — Integration sync. Job data is a discriminated union of
// backfill (one-shot full walk) and incremental (delta from cursor).
// Both run per (integration_id, resource_type or empty); the worker
// resolves the provider and dispatches.
export type IntegrationSyncJobData =
  | {
      kind: 'backfill';
      integrationId: string;
      teamId: string;
      triggeredBy?: string;
    }
  | {
      kind: 'incremental';
      integrationId: string;
      teamId: string;
      triggeredBy?: string;
    }
  | {
      kind: 'targeted';
      integrationId: string;
      teamId: string;
      triggeredBy?: string;
      resourceType: string;
      externalId: string;
      surface?: string;
      reason?: string;
      /** Bounded handoff count used when a continuation finds its integration lock busy. */
      continuationAttempt?: number;
      /**
       * Durable Postgres outbox identity. Unlike ordinary pagination jobs,
       * retries of this exact handoff must be idempotent after an ambiguous
       * Redis/BullMQ response.
       */
      continuationHandoffId?: string;
    };

export interface WebhookDeliveryJobData {
  deliveryId: string;
}

const webhookDeliveryQueue = defineQueue<WebhookDeliveryJobData>(QUEUE_NAMES.webhookDelivery, {
  attempts: 5,
  backoff: { type: 'exponential', delay: 2000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getWebhookDeliveryQueue = webhookDeliveryQueue.get;

export async function enqueueWebhookDeliveryJob(data: WebhookDeliveryJobData): Promise<void> {
  await getWebhookDeliveryQueue().add('webhook-delivery', data, {
    jobId: bullmqCustomJobId(['webhook-delivery', data.deliveryId]),
  });
}

const integrationSyncQueue = defineQueue<IntegrationSyncJobData>(QUEUE_NAMES.integrationSync, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getIntegrationSyncQueue = integrationSyncQueue.get;

const INTEGRATION_SYNC_JOB_DEDUPE_STATES = new Set([
  'active',
  'delayed',
  'paused',
  'prioritized',
  'waiting',
  'waiting-children',
]);

const INTEGRATION_SYNC_JOB_REPLACEABLE_STATES = new Set(['completed', 'failed']);

function integrationSyncJobId(data: IntegrationSyncJobData): string | undefined {
  if (data.kind === 'incremental' && data.triggeredBy === 'reconcile') {
    return bullmqCustomJobId(['integration-reconcile', data.integrationId]);
  }
  if (data.kind !== 'targeted') return undefined;
  const driveResumeIdentity = driveExtractResumeJobIdentity(data);
  if (driveResumeIdentity) return bullmqCustomJobId(driveResumeIdentity);
  if (data.continuationHandoffId) {
    return bullmqCustomJobId(['integration-pagination-continuation', data.continuationHandoffId]);
  }
  if (data.reason === 'provider_pagination_continuation') return undefined;
  return bullmqCustomJobId([
    'integration-targeted',
    data.integrationId,
    data.resourceType,
    data.externalId,
    data.surface ?? 'all',
  ]);
}

export async function enqueueIntegrationSyncJob(
  data: IntegrationSyncJobData,
  opts: { delayMs?: number; replaceDelayed?: boolean } = {},
): Promise<void> {
  // Backfill and broad incremental jobs intentionally avoid jobId dedupe:
  // idempotency lives in raw_event dedup keys, per-resource cursors, and the
  // worker's advisory lock. Provider-policy reconciliation and targeted webhook
  // hydration are different: due broad reconciliation should not stack while a
  // prior run is pending, and a burst of provider deliveries for the same
  // repo/board/project should collapse while a job is waiting or running. A
  // later delivery/reconciliation must be able to enqueue once the retained
  // completed/failed BullMQ job is removed.
  //
  // Drive file capture is the exception: `replaceDelayed` extends a waiting
  // quiet window the same way conversation-review bumps `quietUntil`.
  const q = getIntegrationSyncQueue();
  const jobId = integrationSyncJobId(data);
  if (jobId) {
    const existing = (await q.getJob(jobId)) as ExistingJobLike | null;
    if (existing) {
      // A durable outbox handoff is acknowledged only after this function
      // returns. Any retained job state proves BullMQ already accepted its
      // stable handoff id, including a completed job after an "accepted then
      // Redis connection dropped" error. Do not recycle it into a duplicate.
      if (data.kind === 'targeted' && data.continuationHandoffId) return;
      const state = await existing.getState?.().catch(() => null);
      if (state === 'delayed' && opts.replaceDelayed) {
        if (!existing.remove) return;
        const removed = await existing.remove().then(
          () => true,
          () => false,
        );
        if (!removed) return;
      } else if (!state || INTEGRATION_SYNC_JOB_DEDUPE_STATES.has(state)) {
        return;
      } else if (INTEGRATION_SYNC_JOB_REPLACEABLE_STATES.has(state)) {
        if (!existing.remove) return;
        const removed = await existing.remove().then(
          () => true,
          () => false,
        );
        if (!removed) return;
      } else {
        return;
      }
    }
  }
  const addOptions = {
    ...(jobId ? { jobId } : {}),
    ...(opts.delayMs && opts.delayMs > 0 ? { delay: opts.delayMs } : {}),
  };
  await q.add(
    'integration-sync',
    data,
    Object.keys(addOptions).length > 0 ? addOptions : undefined,
  );
}

/**
 * Register the 5-minute reconciliation heartbeat. Cheap when no integrations
 * are configured; one synthetic job is enqueued per tick whose worker consults
 * provider policies and budgets before fanning out due reconciliation work.
 */
export async function scheduleIntegrationIncrementalSync(): Promise<void> {
  await upsertCronScheduler(
    getIntegrationSyncQueue(),
    'integration-sync-tick-5min',
    '*/5 * * * *',
    {
      name: 'integration-tick',
      data: {
        kind: 'incremental',
        integrationId: GLOBAL_TICK_INTEGRATION_ID,
        teamId: GLOBAL_TICK_INTEGRATION_ID,
      },
    },
  );
}

export interface McpHealthJobData {
  triggeredAt?: string;
}

const mcpHealthQueue = defineQueue<McpHealthJobData>(QUEUE_NAMES.mcpHealth, {
  attempts: 2,
  backoff: { type: 'fixed', delay: 30_000 },
  removeOnComplete: { age: 3600, count: 24 },
  removeOnFail: { age: 24 * 3600 },
});

export const getMcpHealthQueue = mcpHealthQueue.get;

// Older workers may recreate this scheduler during a rolling deployment.
export async function retireMcpHealthSchedule(): Promise<void> {
  await getMcpHealthQueue().removeJobScheduler('mcp-health-tick-5min');
}

export interface TeamExportJobData {
  teamExportId: string;
  teamId: string;
  requestedByUserId: string;
}

const teamExportQueue = defineQueue<TeamExportJobData>(QUEUE_NAMES.teamExport, {
  attempts: 2,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getTeamExportQueue = teamExportQueue.get;

export async function enqueueTeamExportJob(data: TeamExportJobData): Promise<void> {
  await getTeamExportQueue().add('team-export', data, { jobId: data.teamExportId });
}

export type DailyDigestJobData =
  | { kind: 'tick'; windowStart?: string; windowEnd?: string; reason?: 'scheduled' | 'catchup' }
  | { kind: 'workspace-reschedule'; teamId: string }
  | {
      kind: 'recipient';
      teamId: string;
      userId: string;
      email: string;
      windowStart: string;
      windowEnd: string;
    }
  | { kind: 'send'; digestId: string; email: string }
  | { kind: 'update-send'; digestId: string; teamId: string; userId: string }
  | { kind: 'updates-tick'; catchup?: boolean }
  | {
      kind: 'update';
      teamId: string;
      userId: string;
      scheduleKey: string;
      revision: string;
      windowEnd: string;
    }
  | {
      kind: 'workspace-send';
      teamId: string;
      windowStart: string;
      windowEnd: string;
    };

const dailyDigestQueue = defineQueue<DailyDigestJobData>(QUEUE_NAMES.dailyDigest, {
  attempts: 2,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
});

export const getDailyDigestQueue = dailyDigestQueue.get;

const scheduledUpdatesQueue = defineQueue<DailyDigestJobData>(QUEUE_NAMES.scheduledUpdates, {
  attempts: 2,
  backoff: { type: 'exponential', delay: 60_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
});

export const getScheduledUpdatesQueue = scheduledUpdatesQueue.get;

export const DAILY_DIGEST_TICK_HEARTBEAT = 'timeline:daily-digest:last-scheduled-tick';

export const UPDATES_TICK_HEARTBEAT = 'timeline:personal-updates:last-scheduled-tick';

async function recordDigestHeartbeat(key: string, scheduledAt: number): Promise<void> {
  // A delayed retry of an older tick must not overwrite a newer heartbeat.
  await getQueueRedisConnection().eval(
    "local last = tonumber(redis.call('GET', KEYS[1]) or '0'); if tonumber(ARGV[1]) > last then redis.call('SET', KEYS[1], ARGV[1], 'EX', 604800) end",
    1,
    key,
    scheduledAt,
  );
}

export function recordDailyDigestTick(scheduledAt: number): Promise<void> {
  return recordDigestHeartbeat(DAILY_DIGEST_TICK_HEARTBEAT, scheduledAt);
}

export function recordScheduledUpdatesTick(scheduledAt: number): Promise<void> {
  return recordDigestHeartbeat(UPDATES_TICK_HEARTBEAT, scheduledAt);
}

export async function scheduleDailyDigest(): Promise<void> {
  await getDailyDigestQueue().upsertJobScheduler(
    'daily-digest-1200-utc',
    { pattern: '0 12 * * *', tz: 'UTC' },
    { name: 'tick', data: { kind: 'tick', reason: 'scheduled' } },
  );
  await enqueueDailyDigestCatchupJob();
}

export async function schedulePersonalUpdates(): Promise<void> {
  const queue = getScheduledUpdatesQueue();
  await queue.upsertJobScheduler(
    'personal-updates-every-five-minutes',
    { pattern: '*/5 * * * *', tz: 'UTC' },
    { name: 'updates-tick', data: { kind: 'updates-tick' }, opts: { priority: 1 } },
  );
  await queue.add(
    'updates-tick',
    { kind: 'updates-tick', catchup: true },
    {
      priority: 1,
      jobId: bullmqCustomJobId(['updates-catchup', String(Math.floor(Date.now() / 300_000))]),
    },
  );
}

export async function enqueueDailyDigestCatchupJob(now: Date = new Date()): Promise<void> {
  const window = defaultDigestWindow(now);
  await getDailyDigestQueue().add(
    'tick',
    {
      kind: 'tick',
      reason: 'catchup',
    },
    {
      jobId: bullmqCustomJobId([
        'daily-digest-catchup',
        window.start.toISOString(),
        window.end.toISOString(),
      ]),
    },
  );
}

export async function enqueueWorkspaceUpdateReschedule(teamId: string): Promise<void> {
  await getDailyDigestQueue().add('workspace-reschedule', { kind: 'workspace-reschedule', teamId });
}

export async function enqueueDailyDigestRecipientJob(
  data: Extract<DailyDigestJobData, { kind: 'recipient' }>,
  delayMs?: number,
): Promise<void> {
  await getDailyDigestQueue().add('recipient', data, {
    ...(delayMs ? { delay: delayMs } : {}),
    jobId: bullmqCustomJobId([
      'daily-digest',
      data.teamId,
      data.userId,
      data.windowStart,
      data.windowEnd,
    ]),
  });
}

export async function enqueueScheduledUpdateJob(
  data: Extract<DailyDigestJobData, { kind: 'update' }>,
): Promise<void> {
  await getScheduledUpdatesQueue().add('update', data, {
    priority: 10,
    jobId: bullmqCustomJobId([
      'personal-update',
      data.teamId,
      data.userId,
      data.scheduleKey,
      data.windowEnd,
    ]),
  });
}

export async function enqueueScheduledUpdateSendJob(
  data: Extract<DailyDigestJobData, { kind: 'update-send' }>,
): Promise<void> {
  await getScheduledUpdatesQueue().add('update-send', data, {
    priority: 10,
    jobId: bullmqCustomJobId(['scheduled-update-send', data.digestId]),
  });
}

export async function enqueueDailyDigestSendJob(
  data: Extract<DailyDigestJobData, { kind: 'send' }>,
): Promise<void> {
  await getDailyDigestQueue().add('send', data, {
    jobId: bullmqCustomJobId(['daily-digest-send', data.digestId]),
  });
}

export async function enqueueDailyDigestWorkspaceSendJob(
  data: Extract<DailyDigestJobData, { kind: 'workspace-send' }>,
): Promise<void> {
  await getDailyDigestQueue().add('workspace-send', data, {
    jobId: bullmqCustomJobId([
      'daily-digest-workspace',
      data.teamId,
      data.windowStart,
      data.windowEnd,
    ]),
  });
}

export interface ObjectSummaryJobData {
  teamId: string;
  objectId: string;
  trigger?: 'manual' | 'auto' | 'retry';
}

const objectSummaryQueue = defineQueue<ObjectSummaryJobData>(QUEUE_NAMES.objectSummary, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getObjectSummaryQueue = objectSummaryQueue.get;

/**
 * A request for an earlier run must not wait behind a queued later one: an object
 * whose summary was just removed has nothing to show until it is rebuilt.
 */
async function bringForwardDelayedJob(
  job: ExistingJobLike,
  state: string | null | undefined,
  delayMs: number,
): Promise<void> {
  if (state !== 'delayed' || job.timestamp === undefined || !job.delay || !job.changeDelay) return;
  if (job.timestamp + job.delay <= Date.now() + delayMs) return;
  // The job can start between the state read and this call; it then needs no change.
  await job.changeDelay(delayMs).catch(() => undefined);
}

export async function enqueueObjectSummaryJob(
  data: ObjectSummaryJobData,
  opts: { delayMs?: number } = {},
): Promise<{ enqueued: boolean; jobId: string }> {
  const jobId = bullmqCustomJobId(['object-summary', data.teamId, data.objectId]);
  const q = getObjectSummaryQueue();
  const existing = (await q.getJob(jobId)) as ExistingJobLike | null;
  if (existing) {
    const state = await existing.getState?.().catch(() => null);
    if (data.trigger === 'manual' && state === 'delayed' && existing.remove) {
      await existing.remove().catch(() => undefined);
    } else if ((data.trigger === 'auto' || data.trigger === 'manual') && state === 'active') {
      const followupJobId = bullmqCustomJobId([
        'object-summary',
        data.teamId,
        data.objectId,
        'followup',
      ]);
      const followup = (await q.getJob(followupJobId)) as ExistingJobLike | null;
      if (followup) {
        const followupState = await followup.getState?.().catch(() => null);
        if (!followupState || SUGGESTION_JOB_DEDUPE_STATES.has(followupState)) {
          await bringForwardDelayedJob(followup, followupState, opts.delayMs ?? 0);
          return { enqueued: false, jobId: followupJobId };
        }
        if (SUGGESTION_JOB_REPLACEABLE_STATES.has(followupState) && followup.remove) {
          await followup.remove().catch(() => undefined);
        } else {
          return { enqueued: false, jobId: followupJobId };
        }
      }
      await q.add('object-summary', data, {
        jobId: followupJobId,
        ...(opts.delayMs ? { delay: opts.delayMs } : {}),
      });
      return { enqueued: true, jobId: followupJobId };
    } else if (!state || SUGGESTION_JOB_DEDUPE_STATES.has(state)) {
      await bringForwardDelayedJob(existing, state, opts.delayMs ?? 0);
      return { enqueued: false, jobId };
    } else if (SUGGESTION_JOB_REPLACEABLE_STATES.has(state) && existing.remove) {
      await existing.remove().catch(() => undefined);
    } else {
      return { enqueued: false, jobId };
    }
  }
  await q.add('object-summary', data, {
    jobId,
    ...(opts.delayMs ? { delay: opts.delayMs } : {}),
  });
  return { enqueued: true, jobId };
}

export interface TaskCategoryClassificationJobData {
  kind?: 'classify';
  teamId: string;
  taskId: string;
  inputHash: string;
  trigger: 'create' | 'context_change' | 'project_change' | 'retry' | 'backfill';
}

export interface TaskCategoryProjectFanoutJobData {
  kind: 'project_fanout';
  teamId: string;
  projectId: string;
  projectVersion: string;
  afterTaskId: string | null;
}

export type TaskCategoryJobData =
  TaskCategoryClassificationJobData | TaskCategoryProjectFanoutJobData;

const taskCategoryQueue = defineQueue<TaskCategoryJobData>(QUEUE_NAMES.taskCategory, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 3600, count: 2000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getTaskCategoryQueue = taskCategoryQueue.get;

export async function enqueueTaskCategoryJob(
  data: TaskCategoryJobData,
): Promise<{ enqueued: boolean; jobId: string }> {
  const jobId =
    data.kind === 'project_fanout'
      ? bullmqCustomJobId([
          'task-category-project-fanout',
          data.teamId,
          data.projectId,
          data.projectVersion,
          data.afterTaskId ?? 'start',
        ])
      : bullmqCustomJobId(['task-category', data.teamId, data.taskId, data.inputHash]);
  const q = getTaskCategoryQueue();
  const existing = (await q.getJob(jobId)) as ExistingJobLike | null;
  if (existing) {
    if (!existing.getState) throw new Error(`Task category job state is unavailable: ${jobId}`);
    const state = await existing.getState();
    if (SUGGESTION_JOB_DEDUPE_STATES.has(state)) return { enqueued: false, jobId };
    if (SUGGESTION_JOB_REPLACEABLE_STATES.has(state) && existing.remove) {
      await existing.remove();
    } else {
      throw new Error(`Task category job is in unsupported state "${state}": ${jobId}`);
    }
  }
  await q.add('task-category', data, { jobId });
  return { enqueued: true, jobId };
}

export type ReconciliationJobData =
  | {
      kind: 'evidence_audit';
      teamId: string;
      source?: string;
      limit?: number;
      pageSize?: number;
      triggeredBy?: string;
    }
  | {
      kind: 'evidence_backfill';
      teamId: string;
      source?: string;
      limit?: number;
      pageSize?: number;
      dryRun?: boolean;
      missingOnly?: boolean;
      triggeredBy?: string;
    }
  | {
      kind: 'scope_reconcile';
      teamId: string;
      scope: 'team' | 'object' | 'cluster';
      targetId?: string;
      triggeredBy?: string;
      reason?: string;
      plannerReplayLimit?: number;
      plannerReplayMode?: 'missing' | 'all';
      plannerReplaySource?: string;
      plannerReplayOccurredAfter?: string;
      plannerReplayOccurredBefore?: string;
    };

const reconciliationQueue = defineQueue<ReconciliationJobData>(QUEUE_NAMES.reconciliation, {
  attempts: 2,
  backoff: { type: 'exponential', delay: 10_000 },
  removeOnComplete: { age: 24 * 3600, count: 1000 },
  removeOnFail: { age: 7 * 24 * 3600 },
});

export const getReconciliationQueue = reconciliationQueue.get;

function reconciliationJobId(data: ReconciliationJobData): string {
  if (data.kind === 'scope_reconcile') {
    return bullmqCustomJobId([
      data.kind,
      data.teamId,
      data.scope,
      data.targetId ?? 'team',
      data.triggeredBy ?? 'manual',
      data.reason ?? 'manual',
      data.plannerReplayLimit === undefined
        ? 'default-planner-replay'
        : String(data.plannerReplayLimit),
      data.plannerReplayMode ?? 'missing',
      data.plannerReplaySource ?? 'all-sources',
      data.plannerReplayOccurredAfter ?? 'unbounded-start',
      data.plannerReplayOccurredBefore ?? 'unbounded-end',
    ]);
  }

  return bullmqCustomJobId([
    data.kind,
    data.teamId,
    data.source ?? 'all',
    data.limit === undefined ? 'all' : String(data.limit),
    data.pageSize === undefined ? 'default-page' : String(data.pageSize),
    'dryRun' in data ? String(data.dryRun ?? false) : 'audit',
    'missingOnly' in data ? String(data.missingOnly ?? true) : 'audit',
    data.triggeredBy ?? 'manual',
  ]);
}

export async function enqueueReconciliationJob(data: ReconciliationJobData): Promise<void> {
  const q = getReconciliationQueue();
  const jobId = reconciliationJobId(data);
  const existing = (await q.getJob(jobId)) as ExistingJobLike | null;
  if (existing) {
    const state = await existing.getState?.().catch(() => null);
    if (!state || SUGGESTION_JOB_DEDUPE_STATES.has(state)) return;
    if (SUGGESTION_JOB_REPLACEABLE_STATES.has(state)) {
      if (!existing.remove) return;
      const removed = await existing.remove().then(
        () => true,
        () => false,
      );
      if (!removed) return;
    } else {
      return;
    }
  }
  await q.add('reconciliation', data, { jobId });
}

export interface TimelineMomentPresentationJobData {
  teamId: string;
  userId: string;
  rawEventIds: string[];
  cacheKey: {
    teamId: string;
    momentKey: string;
    visibilityScopeHash: string;
    visibleSourceEventIdsHash: string;
    visibleSourceContentHash: string;
    impactHydrationHash: string;
    artifactClusterHash: string;
    promptVersion: string;
    model: string;
  };
}

const timelineMomentPresentationQueue = defineQueue<TimelineMomentPresentationJobData>(
  QUEUE_NAMES.timelineMomentPresentation,
  {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  },
);

export const getTimelineMomentPresentationQueue = timelineMomentPresentationQueue.get;

export async function enqueueTimelineMomentPresentationJob(
  data: TimelineMomentPresentationJobData,
  opts: { delayMs?: number } = {},
): Promise<{ enqueued: boolean; jobId: string }> {
  const jobId = bullmqCustomJobId([
    'timeline-moment-presentation',
    data.teamId,
    data.cacheKey.momentKey,
    data.cacheKey.visibleSourceEventIdsHash,
    data.cacheKey.visibleSourceContentHash,
    data.cacheKey.visibilityScopeHash,
    data.cacheKey.promptVersion,
    data.cacheKey.model,
  ]);
  const q = getTimelineMomentPresentationQueue();
  const existing = (await q.getJob(jobId)) as ExistingJobLike | null;
  if (existing) {
    const state = await existing.getState?.().catch(() => null);
    if (!state || SUGGESTION_JOB_DEDUPE_STATES.has(state)) {
      return { enqueued: false, jobId };
    }
    if (SUGGESTION_JOB_REPLACEABLE_STATES.has(state) && existing.remove) {
      await existing.remove().catch(() => undefined);
    } else {
      return { enqueued: false, jobId };
    }
  }
  await q.add('timeline-moment-presentation', data, {
    jobId,
    ...(opts.delayMs ? { delay: opts.delayMs } : {}),
  });
  return { enqueued: true, jobId };
}

export type TimelineMomentsJobData =
  | { type: 'drain' }
  // `requestedAt` (ISO) is the request this job delivers; absent on older jobs.
  | { type: 'headline'; teamId: string; momentId: string; requestedAt?: string };

const timelineMomentsQueue = defineQueue<TimelineMomentsJobData>(QUEUE_NAMES.timelineMoments, {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000 },
  removeOnComplete: { age: 3600, count: 1000 },
  removeOnFail: { age: 24 * 3600 },
});

export const getTimelineMomentsQueue = timelineMomentsQueue.get;

/** Catches every team's projection up between reads. */
export async function scheduleTimelineMomentDrain(): Promise<void> {
  await getTimelineMomentsQueue().upsertJobScheduler(
    'timeline-moments-drain',
    { every: 5000 },
    { name: 'drain', data: { type: 'drain' }, opts: { removeOnComplete: true, removeOnFail: 20 } },
  );
}

/**
 * Queues one moment's headline. A pending job for the same moment restarts
 * its delay, so a busy conversation is titled once it goes quiet.
 */
export async function enqueueTimelineMomentHeadlineJob(
  data: { teamId: string; momentId: string; requestedAt?: string },
  opts: { delayMs: number },
): Promise<{ enqueued: boolean; jobId: string }> {
  const jobId = bullmqCustomJobId(['timeline-moment-headline', data.teamId, data.momentId]);
  const q = getTimelineMomentsQueue();
  const existing = (await q.getJob(jobId)) as ExistingJobLike | null;
  if (existing) {
    const state = await existing.getState?.().catch(() => null);
    if (state === 'active' || !existing.remove) return { enqueued: false, jobId };
    // BullMQ ignores an add whose job id still exists, so a failed removal
    // means nothing was queued; the caller keeps its request and retries.
    const removed = await existing.remove().then(
      () => true,
      () => false,
    );
    if (!removed) return { enqueued: false, jobId };
  }
  await q.add('headline', { type: 'headline', ...data }, { jobId, delay: opts.delayMs });
  return { enqueued: true, jobId };
}

export interface ConversationAgentJobData {
  turnId: string;
  teamId: string;
  userId: string;
}

const conversationAgentQueue = defineQueue<ConversationAgentJobData>(
  QUEUE_NAMES.conversationAgent,
  {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  },
);

export const getConversationAgentQueue = conversationAgentQueue.get;

export async function enqueueConversationAgentJob(
  data: ConversationAgentJobData,
): Promise<{ enqueued: boolean; jobId: string }> {
  const queue = getConversationAgentQueue();
  const existing = (await queue.getJob(data.turnId)) as ExistingJobLike | null;
  if (existing) {
    const state = await existing.getState?.().catch(() => null);
    if (state !== 'failed' || !existing.remove) {
      return { enqueued: false, jobId: data.turnId };
    }
    const removed = await existing.remove().then(
      () => true,
      () => false,
    );
    if (!removed) return { enqueued: false, jobId: data.turnId };
  }
  await queue.add('conversation-agent', data, { jobId: data.turnId });
  return { enqueued: true, jobId: data.turnId };
}

export interface ChatDeliveryJobData {
  teamId?: string;
  userId?: string;
  ciphertext: string;
  iv: string;
  tag: string;
}
const chatDeliveryQueue = defineQueue<ChatDeliveryJobData>(QUEUE_NAMES.chatDelivery, {
  attempts: 1,
  removeOnComplete: true,
  removeOnFail: { age: 24 * 3600 },
});

export const getChatDeliveryQueue = chatDeliveryQueue.get;

/** IDs only: content, recipients and signed URLs never enter Redis jobs. */
export interface EmailInboundJobData {
  emailId: string;
}

export interface SlackInboundJobData {
  eventKey: string;
}
const slackInboundQueue = defineQueue<SlackInboundJobData>(QUEUE_NAMES.slackInbound, {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
  // Keep receipts through Slack's delivery retry window.
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 24 * 3600 },
});

export const getSlackInboundQueue = slackInboundQueue.get;
const emailInboundQueue = defineQueue<EmailInboundJobData>(QUEUE_NAMES.emailInbound, {
  attempts: 8,
  backoff: { type: 'exponential', delay: 30_000 },
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
});

export const getEmailInboundQueue = emailInboundQueue.get;
export async function enqueueEmailInboundJob(data: EmailInboundJobData): Promise<void> {
  await getEmailInboundQueue().add('receive', data, { jobId: `resend-${data.emailId}` });
}

/** Team and actor IDs only: crawled page text never enters Redis jobs. */
export interface WebsiteScanJobData {
  platformOperatorSessionId?: string;
  teamId: string;
  userId: string;
  scanId: string;
}

const websiteScanQueue = defineQueue<WebsiteScanJobData>(QUEUE_NAMES.websiteScan, {
  attempts: 4,
  backoff: { type: 'website-retry', delay: 5_000 },
  removeOnComplete: { age: 24 * 3600 },
  removeOnFail: { age: 7 * 24 * 3600 },
});

export const getWebsiteScanQueue = websiteScanQueue.get;

export async function enqueueWebsiteScanJob(data: WebsiteScanJobData): Promise<void> {
  const queue = getWebsiteScanQueue();
  const jobId = `website-scan-${data.teamId}-${data.scanId}`;
  const existing = await queue.getJob(jobId);
  if (existing) {
    const state = await existing.getState();
    // BullMQ retry() retains deferredFailure from an exhausted stalled job. Replace
    // terminal receipts; durable run state prevents restarting completed work.
    if (state === 'failed' || state === 'completed') await existing.remove();
    else if (state !== 'unknown') return;
  }
  await queue.add('scan', data, {
    jobId,
    // Completion notifications must be able to resume a previously admitted run.
    removeOnComplete: true,
  });
}

const websiteSchedulerQueue = defineQueue<Record<string, never>>(QUEUE_NAMES.websiteScheduler, {
  removeOnComplete: true,
  removeOnFail: { age: 86400 },
});

export const getWebsiteSchedulerQueue = websiteSchedulerQueue.get;
export async function scheduleWebsiteScheduler(): Promise<void> {
  await getWebsiteSchedulerQueue().upsertJobScheduler(
    'website-scheduler-minute',
    { every: 60_000 },
    { name: 'tick', data: {} },
  );
}

const boardQualificationQueue = defineQueue<Record<string, never>>(
  QUEUE_NAMES.boardQualification,
  {},
);

export async function scheduleBoardQualification(): Promise<void> {
  await boardQualificationQueue
    .get()
    .upsertJobScheduler(
      'board-qualification-poll',
      { every: 5000 },
      { name: 'poll', data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
    );
}

const teamLifecycleQueue = defineQueue<Record<string, never>>(QUEUE_NAMES.teamLifecycle, {});

export async function scheduleTeamLifecycle(): Promise<void> {
  await teamLifecycleQueue
    .get()
    .upsertJobScheduler(
      'team-lifecycle-poll',
      { every: 60000 },
      { name: 'poll', data: {}, opts: { removeOnComplete: true, removeOnFail: 20 } },
    );
}
