import { Queue, type JobsOptions } from 'bullmq';

import { getEnv } from '#src/env.js';
import { driveExtractResumeJobIdentity } from '#src/integrations/google-drive-scheduling.js';
import { defaultDigestWindow } from '#src/messaging/digest-window.js';
import { tagOperatorJob } from '#src/platform-admin/runtime.js';
import { getRedisConnection } from '#src/queue/connection.js';

type TimelineQueue<TData> = Queue<TData, unknown, string, TData, unknown, string>;

export const QUEUE_NAMES = {
  transcribe: 'transcribe',
  emailInbound: 'email-inbound',
  slackInbound: 'slack-inbound',
  // Phase 4/5 consumers — names reserved here so producers compile cleanly.
  // No worker process is started for these until those phases land.
  extract: 'extract',
  embed: 'embed',
  // Phase 8: hourly scan of overdue tasks + follow_ups. Produced by the
  // worker process itself (BullMQ job scheduler on startup); consumed by
  // startOverdueWorker.
  overdueScan: 'overdue-scan',
  // Phase 11 calendar recurrence materializer. Keeps a rolling window of
  // child occurrence rows warm for recurring calendar parents.
  calendarRecurrence: 'calendar-recurrence',
  googleCalendar: 'google-calendar',
  // Phase 9: document upload → text extract → chunk → embed pipeline.
  // The `documentExtract` worker fans out to many `embed` jobs (one per
  // chunk) once chunking succeeds; embed shares the existing queue.
  documentExtract: 'document-extract',
  // Phase 10: end-of-meeting finalisation — summary, action-item
  // extraction, usage recording. Triggered by the Recall status webhook
  // on `bot.call_ended` / `transcript.done`.
  meetingFinalize: 'meeting-finalize',
  // Saved meetings: 2-minute cadence that materializes upcoming saved
  // meeting occurrences and starts due scheduled captures.
  meetingScheduler: 'meeting-scheduler',
  // Hourly janitor: re-enqueues async-pipeline rows stuck in intermediate
  // states (the enqueue-after-commit pattern in the upload action isn't
  // atomic — if Redis hiccups after the DB write, the job is lost). Mirrors
  // overdueScan: BullMQ job scheduler, singleton consumer.
  janitor: 'janitor',
  // Phase 11: third-party integration backfill + incremental sync. The
  // worker walks the connected provider's API (Drive changes, Linear
  // issues, GitHub PRs/issues), writes integration events into
  // raw_events, and updates the per-resource cursor.
  integrationSync: 'integration-sync',
  // Native integration webhook delivery processing. Routes persist inbound
  // provider deliveries, then this worker normalizes per-target events and
  // schedules targeted sync work without making providers wait on that work.
  webhookDelivery: 'webhook-delivery',
  mcpHealth: 'mcp-health',
  // Phase 13.4: owner/admin initiated team data export. The web app writes a
  // team_exports row, then this worker builds the expiring archive out of band.
  teamExport: 'team-export',
  // Autonomous commitment extraction. Runs after raw-event fact extraction
  // and writes proposal-only agent_suggestions rows for the approvals queue.
  suggestions: 'suggestions',
  // Daily team digest. Tick fans out per-member generate/send plus workspace
  // bot posts for shared Slack/Telegram destinations.
  dailyDigest: 'daily-digest',
  scheduledUpdates: 'scheduled-updates',
  // Generated object briefs. Produced by canonical object-memory writes and
  // manual object-page requests; consumed by the object-summary worker.
  objectSummary: 'object-summary',
  // Derived functional category for canonical task objects.
  taskCategory: 'task-category',
  // Reconciliation replay/audit work. This makes evidence coverage repair a
  // first-class worker path instead of only an operator CLI.
  reconciliation: 'reconciliation',
  // AI-assisted presentation for timeline moments. Produced by timeline reads
  // when an eligible moment has no matching presentation cache; consumed by
  // the timeline-moment-presentation worker.
  timelineMomentPresentation: 'timeline-moment-presentation',
  // Durable direct-message agent work shared by Telegram, Slack, and future
  // conversational providers. The UUID job id matches the persisted turn.
  conversationAgent: 'conversation-agent',
  chatDelivery: 'chat-delivery',
  // Persistent website scans, including onboarding. Admission allows one active
  // run per team; Firecrawl captures public pages as cited web events.
  websiteScan: 'website-scan',
  websiteScheduler: 'website-scheduler',
} as const;

export type QueueName = (typeof QUEUE_NAMES)[keyof typeof QUEUE_NAMES];

function createTimelineQueue<TData>(
  name: QueueName,
  defaultJobOptions: JobsOptions,
): TimelineQueue<TData> {
  const queue = new Queue<TData, unknown, string, TData, unknown, string>(name, {
    connection: getRedisConnection(),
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

async function closeQueue<TData>(
  queue: TimelineQueue<TData> | undefined,
  reset: () => void,
): Promise<void> {
  if (!queue) return;
  reset();
  await queue.close().catch(() => undefined);
}

export interface TranscribeJobData {
  rawEventId: string;
  teamId: string;
  audioKey: string;
}

let _transcribeQueue: TimelineQueue<TranscribeJobData> | undefined;

export function getTranscribeQueue(): TimelineQueue<TranscribeJobData> {
  if (_transcribeQueue) return _transcribeQueue;
  _transcribeQueue = createTimelineQueue<TranscribeJobData>(QUEUE_NAMES.transcribe, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _transcribeQueue;
}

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

export async function closeTranscribeQueue(): Promise<void> {
  await closeQueue(_transcribeQueue, () => {
    _transcribeQueue = undefined;
  });
}

export interface ExtractJobData {
  rawEventId: string;
  teamId: string;
}

let _extractQueue: TimelineQueue<ExtractJobData> | undefined;

export function getExtractQueue(): TimelineQueue<ExtractJobData> {
  if (_extractQueue) return _extractQueue;
  _extractQueue = createTimelineQueue<ExtractJobData>(QUEUE_NAMES.extract, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _extractQueue;
}

export async function enqueueExtractJob(data: ExtractJobData): Promise<void> {
  // Same no-jobId-dedup rationale as transcribe: row-level idempotency lives
  // in the worker, which skips when facts for (rawEventId, modelVersion)
  // already exist. A duplicate enqueue costs at most one extra DB lookup.
  await getExtractQueue().add('extract', data);
}

export async function closeExtractQueue(): Promise<void> {
  await closeQueue(_extractQueue, () => {
    _extractQueue = undefined;
  });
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

let _suggestionQueue: TimelineQueue<SuggestionJobData> | undefined;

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

export function getSuggestionQueue(): TimelineQueue<SuggestionJobData> {
  if (_suggestionQueue) return _suggestionQueue;
  _suggestionQueue = createTimelineQueue<SuggestionJobData>(QUEUE_NAMES.suggestions, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _suggestionQueue;
}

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
    data: { scope: 'object_cleanup', teamId: '__all__', triggeredBy: 'daily' },
  });
}

export async function closeSuggestionQueue(): Promise<void> {
  await closeQueue(_suggestionQueue, () => {
    _suggestionQueue = undefined;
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

let _embedQueue: TimelineQueue<EmbedJobData> | undefined;

export function getEmbedQueue(): TimelineQueue<EmbedJobData> {
  if (_embedQueue) return _embedQueue;
  _embedQueue = createTimelineQueue<EmbedJobData>(QUEUE_NAMES.embed, {
    attempts: 6,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _embedQueue;
}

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

export async function closeEmbedQueue(): Promise<void> {
  await closeQueue(_embedQueue, () => {
    _embedQueue = undefined;
  });
}

export interface OverdueScanJobData {
  /** Empty payload: the scan walks every team's entities in one pass. */
  triggeredAt?: string;
}

let _overdueScanQueue: TimelineQueue<OverdueScanJobData> | undefined;

export function getOverdueScanQueue(): TimelineQueue<OverdueScanJobData> {
  if (_overdueScanQueue) return _overdueScanQueue;
  _overdueScanQueue = createTimelineQueue<OverdueScanJobData>(QUEUE_NAMES.overdueScan, {
    // One retry — if the scan fails, the next hourly tick will pick up
    // whatever it missed. No exponential backoff to avoid pile-up.
    attempts: 2,
    backoff: { type: 'fixed', delay: 60_000 },
    removeOnComplete: { age: 3600, count: 24 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _overdueScanQueue;
}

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

export async function closeOverdueScanQueue(): Promise<void> {
  await closeQueue(_overdueScanQueue, () => {
    _overdueScanQueue = undefined;
  });
}

export interface CalendarRecurrenceJobData {
  triggeredAt?: string;
}

let _calendarRecurrenceQueue: TimelineQueue<CalendarRecurrenceJobData> | undefined;

export function getCalendarRecurrenceQueue(): TimelineQueue<CalendarRecurrenceJobData> {
  if (_calendarRecurrenceQueue) return _calendarRecurrenceQueue;
  _calendarRecurrenceQueue = createTimelineQueue<CalendarRecurrenceJobData>(
    QUEUE_NAMES.calendarRecurrence,
    {
      attempts: 2,
      backoff: { type: 'fixed', delay: 60_000 },
      removeOnComplete: { age: 3600, count: 24 },
      removeOnFail: { age: 24 * 3600 },
    },
  );
  return _calendarRecurrenceQueue;
}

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

let _googleCalendarQueue: TimelineQueue<CalendarRecurrenceJobData> | undefined;

export function getGoogleCalendarQueue() {
  return (_googleCalendarQueue ??= createTimelineQueue<CalendarRecurrenceJobData>(
    QUEUE_NAMES.googleCalendar,
    {
      attempts: 2,
      removeOnComplete: { age: 3600, count: 24 },
      removeOnFail: { age: 24 * 3600 },
    },
  ));
}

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

export async function closeGoogleCalendarQueue(): Promise<void> {
  await closeQueue(_googleCalendarQueue, () => {
    _googleCalendarQueue = undefined;
  });
}

export async function closeCalendarRecurrenceQueue(): Promise<void> {
  await closeQueue(_calendarRecurrenceQueue, () => {
    _calendarRecurrenceQueue = undefined;
  });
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

export type DocumentExtractJobData = DocumentVersionExtractJobData | DriveTransientExtractJobData;

export function isDriveTransientExtractJob(
  data: DocumentExtractJobData,
): data is DriveTransientExtractJobData {
  return data.kind === 'drive_transient';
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

let _documentExtractQueue: TimelineQueue<DocumentExtractJobData> | undefined;

export function getDocumentExtractQueue(): TimelineQueue<DocumentExtractJobData> {
  if (_documentExtractQueue) return _documentExtractQueue;
  _documentExtractQueue = createTimelineQueue<DocumentExtractJobData>(QUEUE_NAMES.documentExtract, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _documentExtractQueue;
}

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

export async function closeDocumentExtractQueue(): Promise<void> {
  await closeQueue(_documentExtractQueue, () => {
    _documentExtractQueue = undefined;
  });
}

// Phase 10 — Meeting finalize. Triggered by the status webhook when the
// bot reports call_ended or transcript.done. Worker generates summary,
// extracts action items, records minutes.
export interface MeetingFinalizeJobData {
  meetingId: string;
  teamId: string;
}

let _meetingFinalizeQueue: TimelineQueue<MeetingFinalizeJobData> | undefined;

export function getMeetingFinalizeQueue(): TimelineQueue<MeetingFinalizeJobData> {
  if (_meetingFinalizeQueue) return _meetingFinalizeQueue;
  _meetingFinalizeQueue = createTimelineQueue<MeetingFinalizeJobData>(QUEUE_NAMES.meetingFinalize, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _meetingFinalizeQueue;
}

export async function enqueueMeetingFinalizeJob(data: MeetingFinalizeJobData): Promise<void> {
  // Worker-side idempotency: a finalised meeting is a no-op on re-run,
  // and the `meeting_usage` unique index protects minute double-counting.
  await getMeetingFinalizeQueue().add('meeting-finalize', data);
}

export async function closeMeetingFinalizeQueue(): Promise<void> {
  await closeQueue(_meetingFinalizeQueue, () => {
    _meetingFinalizeQueue = undefined;
  });
}

export interface MeetingSchedulerJobData {
  triggeredAt?: string;
}

let _meetingSchedulerQueue: TimelineQueue<MeetingSchedulerJobData> | undefined;

export function getMeetingSchedulerQueue(): TimelineQueue<MeetingSchedulerJobData> {
  if (_meetingSchedulerQueue) return _meetingSchedulerQueue;
  _meetingSchedulerQueue = createTimelineQueue<MeetingSchedulerJobData>(
    QUEUE_NAMES.meetingScheduler,
    {
      attempts: 2,
      backoff: { type: 'fixed', delay: 30_000 },
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 24 * 3600 },
    },
  );
  return _meetingSchedulerQueue;
}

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

export async function closeMeetingSchedulerQueue(): Promise<void> {
  await closeQueue(_meetingSchedulerQueue, () => {
    _meetingSchedulerQueue = undefined;
  });
}

export interface JanitorJobData {
  /** Empty payload: the sweep walks every team's stuck rows in one pass. */
  triggeredAt?: string;
}

let _janitorQueue: TimelineQueue<JanitorJobData> | undefined;

export function getJanitorQueue(): TimelineQueue<JanitorJobData> {
  if (_janitorQueue) return _janitorQueue;
  _janitorQueue = createTimelineQueue<JanitorJobData>(QUEUE_NAMES.janitor, {
    // One retry — the next hourly tick covers a missed sweep, and the
    // re-enqueue actions are themselves idempotent (worker advisory
    // locks bail under-lock).
    attempts: 2,
    backoff: { type: 'fixed', delay: 60_000 },
    removeOnComplete: { age: 3600, count: 24 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _janitorQueue;
}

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

export async function closeJanitorQueue(): Promise<void> {
  await closeQueue(_janitorQueue, () => {
    _janitorQueue = undefined;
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

let _webhookDeliveryQueue: TimelineQueue<WebhookDeliveryJobData> | undefined;

export function getWebhookDeliveryQueue(): TimelineQueue<WebhookDeliveryJobData> {
  if (_webhookDeliveryQueue) return _webhookDeliveryQueue;
  _webhookDeliveryQueue = createTimelineQueue<WebhookDeliveryJobData>(QUEUE_NAMES.webhookDelivery, {
    attempts: 5,
    backoff: { type: 'exponential', delay: 2000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _webhookDeliveryQueue;
}

export async function enqueueWebhookDeliveryJob(data: WebhookDeliveryJobData): Promise<void> {
  await getWebhookDeliveryQueue().add('webhook-delivery', data, {
    jobId: bullmqCustomJobId(['webhook-delivery', data.deliveryId]),
  });
}

export async function closeWebhookDeliveryQueue(): Promise<void> {
  await closeQueue(_webhookDeliveryQueue, () => {
    _webhookDeliveryQueue = undefined;
  });
}

let _integrationSyncQueue: TimelineQueue<IntegrationSyncJobData> | undefined;

export function getIntegrationSyncQueue(): TimelineQueue<IntegrationSyncJobData> {
  if (_integrationSyncQueue) return _integrationSyncQueue;
  _integrationSyncQueue = createTimelineQueue<IntegrationSyncJobData>(QUEUE_NAMES.integrationSync, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _integrationSyncQueue;
}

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
      data: { kind: 'incremental', integrationId: '__tick__', teamId: '__tick__' },
    },
  );
}

export async function closeIntegrationSyncQueue(): Promise<void> {
  await closeQueue(_integrationSyncQueue, () => {
    _integrationSyncQueue = undefined;
  });
}

export interface McpHealthJobData {
  triggeredAt?: string;
}

let _mcpHealthQueue: TimelineQueue<McpHealthJobData> | undefined;

export function getMcpHealthQueue(): TimelineQueue<McpHealthJobData> {
  if (_mcpHealthQueue) return _mcpHealthQueue;
  _mcpHealthQueue = createTimelineQueue<McpHealthJobData>(QUEUE_NAMES.mcpHealth, {
    attempts: 2,
    backoff: { type: 'fixed', delay: 30_000 },
    removeOnComplete: { age: 3600, count: 24 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _mcpHealthQueue;
}

// Older workers may recreate this scheduler during a rolling deployment.
export async function retireMcpHealthSchedule(): Promise<void> {
  await getMcpHealthQueue().removeJobScheduler('mcp-health-tick-5min');
}

export async function closeMcpHealthQueue(): Promise<void> {
  await closeQueue(_mcpHealthQueue, () => {
    _mcpHealthQueue = undefined;
  });
}

export interface TeamExportJobData {
  teamExportId: string;
  teamId: string;
  requestedByUserId: string;
}

let _teamExportQueue: TimelineQueue<TeamExportJobData> | undefined;

export function getTeamExportQueue(): TimelineQueue<TeamExportJobData> {
  if (_teamExportQueue) return _teamExportQueue;
  _teamExportQueue = createTimelineQueue<TeamExportJobData>(QUEUE_NAMES.teamExport, {
    attempts: 2,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _teamExportQueue;
}

export async function enqueueTeamExportJob(data: TeamExportJobData): Promise<void> {
  await getTeamExportQueue().add('team-export', data, { jobId: data.teamExportId });
}

export async function closeTeamExportQueue(): Promise<void> {
  await closeQueue(_teamExportQueue, () => {
    _teamExportQueue = undefined;
  });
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

let _dailyDigestQueue: TimelineQueue<DailyDigestJobData> | undefined;

export function getDailyDigestQueue(): TimelineQueue<DailyDigestJobData> {
  if (_dailyDigestQueue) return _dailyDigestQueue;
  _dailyDigestQueue = createTimelineQueue<DailyDigestJobData>(QUEUE_NAMES.dailyDigest, {
    attempts: 2,
    backoff: { type: 'exponential', delay: 60_000 },
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail: { age: 7 * 24 * 3600 },
  });
  return _dailyDigestQueue;
}

let scheduledUpdatesQueue: TimelineQueue<DailyDigestJobData> | undefined;

export function getScheduledUpdatesQueue(): TimelineQueue<DailyDigestJobData> {
  scheduledUpdatesQueue ??= createTimelineQueue<DailyDigestJobData>(QUEUE_NAMES.scheduledUpdates, {
    attempts: 2,
    backoff: { type: 'exponential', delay: 60_000 },
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail: { age: 7 * 24 * 3600 },
  });
  return scheduledUpdatesQueue;
}

export async function closeScheduledUpdatesQueue(): Promise<void> {
  await closeQueue(scheduledUpdatesQueue, () => {
    scheduledUpdatesQueue = undefined;
  });
}

export const DAILY_DIGEST_TICK_HEARTBEAT = 'timeline:daily-digest:last-scheduled-tick';

export const UPDATES_TICK_HEARTBEAT = 'timeline:personal-updates:last-scheduled-tick';

async function recordDigestHeartbeat(key: string, scheduledAt: number): Promise<void> {
  // A delayed retry of an older tick must not overwrite a newer heartbeat.
  await getRedisConnection().eval(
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

export async function closeDailyDigestQueue(): Promise<void> {
  await closeQueue(_dailyDigestQueue, () => {
    _dailyDigestQueue = undefined;
  });
}

export interface ObjectSummaryJobData {
  teamId: string;
  objectId: string;
  trigger?: 'manual' | 'auto' | 'retry';
}

let _objectSummaryQueue: TimelineQueue<ObjectSummaryJobData> | undefined;

export function getObjectSummaryQueue(): TimelineQueue<ObjectSummaryJobData> {
  if (_objectSummaryQueue) return _objectSummaryQueue;
  _objectSummaryQueue = createTimelineQueue<ObjectSummaryJobData>(QUEUE_NAMES.objectSummary, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 3600, count: 1000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _objectSummaryQueue;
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

export async function closeObjectSummaryQueue(): Promise<void> {
  await closeQueue(_objectSummaryQueue, () => {
    _objectSummaryQueue = undefined;
  });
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

let _taskCategoryQueue: TimelineQueue<TaskCategoryJobData> | undefined;

export function getTaskCategoryQueue(): TimelineQueue<TaskCategoryJobData> {
  if (_taskCategoryQueue) return _taskCategoryQueue;
  _taskCategoryQueue = createTimelineQueue<TaskCategoryJobData>(QUEUE_NAMES.taskCategory, {
    attempts: 3,
    backoff: { type: 'exponential', delay: 5000 },
    removeOnComplete: { age: 3600, count: 2000 },
    removeOnFail: { age: 24 * 3600 },
  });
  return _taskCategoryQueue;
}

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
  const env = getEnv();
  const isBackfill = data.kind !== 'project_fanout' && data.trigger === 'backfill';
  if (
    !env.TASK_CATEGORY_CLASSIFICATION_ENABLED ||
    (isBackfill ? !env.TASK_CATEGORY_BACKFILL_ENABLED : !env.TASK_CATEGORY_AUTO_ENQUEUE_ENABLED)
  ) {
    return { enqueued: false, jobId };
  }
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

export async function closeTaskCategoryQueue(): Promise<void> {
  await closeQueue(_taskCategoryQueue, () => {
    _taskCategoryQueue = undefined;
  });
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

let _reconciliationQueue: TimelineQueue<ReconciliationJobData> | undefined;

export function getReconciliationQueue(): TimelineQueue<ReconciliationJobData> {
  if (_reconciliationQueue) return _reconciliationQueue;
  _reconciliationQueue = createTimelineQueue<ReconciliationJobData>(QUEUE_NAMES.reconciliation, {
    attempts: 2,
    backoff: { type: 'exponential', delay: 10_000 },
    removeOnComplete: { age: 24 * 3600, count: 1000 },
    removeOnFail: { age: 7 * 24 * 3600 },
  });
  return _reconciliationQueue;
}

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

export async function closeReconciliationQueue(): Promise<void> {
  await closeQueue(_reconciliationQueue, () => {
    _reconciliationQueue = undefined;
  });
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

let _timelineMomentPresentationQueue: TimelineQueue<TimelineMomentPresentationJobData> | undefined;

export function getTimelineMomentPresentationQueue(): TimelineQueue<TimelineMomentPresentationJobData> {
  if (_timelineMomentPresentationQueue) return _timelineMomentPresentationQueue;
  _timelineMomentPresentationQueue = createTimelineQueue<TimelineMomentPresentationJobData>(
    QUEUE_NAMES.timelineMomentPresentation,
    {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 24 * 3600 },
    },
  );
  return _timelineMomentPresentationQueue;
}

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

export async function closeTimelineMomentPresentationQueue(): Promise<void> {
  await closeQueue(_timelineMomentPresentationQueue, () => {
    _timelineMomentPresentationQueue = undefined;
  });
}

export interface ConversationAgentJobData {
  turnId: string;
  teamId: string;
  userId: string;
}

let _conversationAgentQueue: TimelineQueue<ConversationAgentJobData> | undefined;

export function getConversationAgentQueue(): TimelineQueue<ConversationAgentJobData> {
  if (_conversationAgentQueue) return _conversationAgentQueue;
  _conversationAgentQueue = createTimelineQueue<ConversationAgentJobData>(
    QUEUE_NAMES.conversationAgent,
    {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 3600, count: 1000 },
      removeOnFail: { age: 24 * 3600 },
    },
  );
  return _conversationAgentQueue;
}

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

export async function closeConversationAgentQueue(): Promise<void> {
  await closeQueue(_conversationAgentQueue, () => {
    _conversationAgentQueue = undefined;
  });
}

export interface ChatDeliveryJobData {
  teamId?: string;
  userId?: string;
  ciphertext: string;
  iv: string;
  tag: string;
}
let _chatDeliveryQueue: TimelineQueue<ChatDeliveryJobData> | undefined;
export function getChatDeliveryQueue(): TimelineQueue<ChatDeliveryJobData> {
  return (_chatDeliveryQueue ??= createTimelineQueue<ChatDeliveryJobData>(
    QUEUE_NAMES.chatDelivery,
    {
      attempts: 1,
      removeOnComplete: true,
      removeOnFail: { age: 24 * 3600 },
    },
  ));
}
export async function closeChatDeliveryQueue(): Promise<void> {
  await closeQueue(_chatDeliveryQueue, () => {
    _chatDeliveryQueue = undefined;
  });
}

/** IDs only: content, recipients and signed URLs never enter Redis jobs. */
export interface EmailInboundJobData {
  emailId: string;
}

export interface SlackInboundJobData {
  eventKey: string;
}
let _slackInboundQueue: TimelineQueue<SlackInboundJobData> | undefined;
export function getSlackInboundQueue(): TimelineQueue<SlackInboundJobData> {
  return (_slackInboundQueue ??= createTimelineQueue<SlackInboundJobData>(
    QUEUE_NAMES.slackInbound,
    {
      attempts: 5,
      backoff: { type: 'exponential', delay: 5000 },
      // Keep receipts through Slack's delivery retry window.
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 24 * 3600 },
    },
  ));
}
export async function closeSlackInboundQueue(): Promise<void> {
  await closeQueue(_slackInboundQueue, () => {
    _slackInboundQueue = undefined;
  });
}
let _emailInboundQueue: TimelineQueue<EmailInboundJobData> | undefined;
export function getEmailInboundQueue(): TimelineQueue<EmailInboundJobData> {
  return (_emailInboundQueue ??= createTimelineQueue<EmailInboundJobData>(
    QUEUE_NAMES.emailInbound,
    {
      attempts: 8,
      backoff: { type: 'exponential', delay: 30_000 },
      removeOnComplete: { age: 24 * 3600 },
      removeOnFail: { age: 7 * 24 * 3600 },
    },
  ));
}
export async function enqueueEmailInboundJob(data: EmailInboundJobData): Promise<void> {
  await getEmailInboundQueue().add('receive', data, { jobId: `resend-${data.emailId}` });
}
export async function closeEmailInboundQueue(): Promise<void> {
  await closeQueue(_emailInboundQueue, () => {
    _emailInboundQueue = undefined;
  });
}

/** Team and actor IDs only: crawled page text never enters Redis jobs. */
export interface WebsiteScanJobData {
  platformOperatorSessionId?: string;
  teamId: string;
  userId: string;
  scanId: string;
}

let _websiteScanQueue: TimelineQueue<WebsiteScanJobData> | undefined;

export function getWebsiteScanQueue(): TimelineQueue<WebsiteScanJobData> {
  return (_websiteScanQueue ??= createTimelineQueue<WebsiteScanJobData>(QUEUE_NAMES.websiteScan, {
    attempts: 4,
    backoff: { type: 'website-retry', delay: 5_000 },
    removeOnComplete: { age: 24 * 3600 },
    removeOnFail: { age: 7 * 24 * 3600 },
  }));
}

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

export async function closeWebsiteScanQueue(): Promise<void> {
  await closeQueue(_websiteScanQueue, () => {
    _websiteScanQueue = undefined;
  });
}

let _websiteSchedulerQueue: TimelineQueue<Record<string, never>> | undefined;
export function getWebsiteSchedulerQueue(): TimelineQueue<Record<string, never>> {
  return (_websiteSchedulerQueue ??= createTimelineQueue<Record<string, never>>(
    QUEUE_NAMES.websiteScheduler,
    { removeOnComplete: true, removeOnFail: { age: 86400 } },
  ));
}
export async function scheduleWebsiteScheduler(): Promise<void> {
  await getWebsiteSchedulerQueue().upsertJobScheduler(
    'website-scheduler-minute',
    { every: 60_000 },
    { name: 'tick', data: {} },
  );
}
export async function closeWebsiteSchedulerQueue(): Promise<void> {
  await closeQueue(_websiteSchedulerQueue, () => {
    _websiteSchedulerQueue = undefined;
  });
}
