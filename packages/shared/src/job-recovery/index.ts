import {
  calendarEvents,
  documentChunks,
  documents,
  documentVersions,
  entities,
  facts,
  integrations,
  integrationSyncState,
  jobRecoveryDismissals,
  meetings,
  rawEventExtractionPending,
  rawEvents,
  type Db,
} from '@timeline/db';
import type { TeamRole } from '@timeline/db/contracts/workspace-access';
import type { JobType } from 'bullmq';
import {
  and,
  count,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  notExists,
  or,
  sql,
} from 'drizzle-orm';

import { rawEventSourceHasEventEmbed } from '#src/embedding/raw-event-sources.js';
import { isProviderCooldownErrorMessage } from '#src/integrations/types.js';
import {
  isJobRecoveryKind,
  RECOVERY_STALE_AFTER_MS,
  type JobRecoveryKind,
} from '#src/job-recovery/policy.js';
import * as queue from '#src/queue/index.js';
import { rawEventVisibleToUser } from '#src/visibility.js';

export type { JobRecoveryKind } from '#src/job-recovery/policy.js';

export type JobRecoveryArtifactKind =
  | 'raw_event'
  | 'fact'
  | 'object'
  | 'document_version'
  | 'document_chunk'
  | 'meeting'
  | 'integration'
  | 'calendar_event';

export type JobRecoveryStatus = 'failed' | 'stuck' | 'dismissed';
export type FinishedJobStatus = 'completed' | 'failed';

export interface JobRecoveryItem {
  id: string;
  kind: JobRecoveryKind;
  artifactKind: JobRecoveryArtifactKind;
  artifactId: string;
  label: string;
  status: JobRecoveryStatus;
  error: string | null;
  retryable: boolean;
  detectedAt: Date;
  syncKind?: 'backfill' | 'incremental';
}

export const JOB_RECOVERY_ATTENTION_MS = 7 * 24 * 60 * 60 * 1000;
export const JOB_RECOVERY_ATTENTION_DAYS = 7;

export type JobRecoveryAgeWindow = 'recent' | 'older' | 'all';

export interface RecoverableJobQueue {
  items: JobRecoveryItem[];
  olderCount: number;
}

export interface DismissFailedRecoverableJobsInput {
  kind?: JobRecoveryKind;
  items: { id: string; detectedAt: Date }[];
  expectedCount: number;
  reason?: string;
}

export interface DismissMatchingRecoverableJobsInput {
  kind?: JobRecoveryKind;
  window: Exclude<JobRecoveryAgeWindow, 'all'>;
  reason?: string;
}

export interface DismissMatchingRecoverableJobsResult {
  dismissed: number;
  remaining: number;
}

export interface RetryFailedRecoverableJobsInput {
  kind?: JobRecoveryKind;
  items: { id: string; detectedAt: Date }[];
  expectedCount: number;
}

export interface RetryFailedRecoverableJobsResult {
  retried: number;
  failed: number;
  failedIds: string[];
}

export interface JobRecoveryTarget {
  kind: JobRecoveryKind;
  artifactKind: JobRecoveryArtifactKind;
  artifactId: string;
}

export function decodeJobRecoveryTarget(id: string): JobRecoveryTarget {
  const parsed = decodeRecoveryId(id);
  return {
    kind: parsed.kind,
    artifactKind: parsed.artifactKind,
    artifactId: parsed.artifactId,
  };
}

export interface FinishedJobArchiveItem {
  id: string;
  queue: string;
  name: string;
  kind: JobRecoveryKind | 'overdue_scan' | 'janitor' | 'team_export' | 'suggestions';
  artifactKind: JobRecoveryArtifactKind | 'team' | 'suggestion' | null;
  artifactId: string | null;
  label: string;
  status: FinishedJobStatus;
  attemptsMade: number;
  processedAt: Date | null;
  finishedAt: Date;
  error: string | null;
  syncKind?: 'backfill' | 'incremental';
}

export interface FinishedJobArchivePage {
  items: FinishedJobArchiveItem[];
  nextOffset: number | null;
}

interface JobRecoveryScopeDeps {
  db: Db;
  teamId: string;
  userId: string;
  ensureMember: (minRole?: TeamRole) => Promise<TeamRole>;
  queues?: RecoveryQueues;
}

interface RecoveryQueues {
  enqueueTranscribeJob?: typeof queue.enqueueTranscribeJob;
  enqueueExtractJob?: typeof queue.enqueueExtractJob;
  enqueueEmbedJob?: typeof queue.enqueueEmbedJob;
  enqueueDocumentExtractJob?: typeof queue.enqueueDocumentExtractJob;
  enqueueMeetingFinalizeJob?: typeof queue.enqueueMeetingFinalizeJob;
  enqueueIntegrationSyncJob?: typeof queue.enqueueIntegrationSyncJob;
  getEmbedQueue?: () => FailedQueueLike;
  getTranscribeQueue?: () => FinishedQueueLike;
  getExtractQueue?: () => FinishedQueueLike;
  getDocumentExtractQueue?: () => FinishedQueueLike;
  getMeetingFinalizeQueue?: () => FailedQueueLike;
  getIntegrationSyncQueue?: () => FailedQueueLike;
  getOverdueScanQueue?: () => FinishedQueueLike;
  getJanitorQueue?: () => FinishedQueueLike;
  getTeamExportQueue?: () => FinishedQueueLike;
  getSuggestionQueue?: () => FinishedQueueLike;
}

interface FailedQueueLike {
  getJobs: (types?: JobType | JobType[], start?: number, end?: number) => Promise<unknown[]>;
}

interface FinishedQueueLike extends FailedQueueLike {
  name?: string;
}

interface BullJobLike {
  attemptsMade: number;
  data: unknown;
  failedReason?: string;
  finishedOn?: number;
  id?: string | number;
  name: string;
  processedOn?: number;
}

interface RecoveryIdentity {
  kind: JobRecoveryKind;
  artifactKind: JobRecoveryArtifactKind;
  artifactId: string;
}

interface EncodedRecoveryId extends RecoveryIdentity {
  embedScope?: 'object' | 'entity';
  syncKind?: 'backfill' | 'incremental';
}

interface RetryPlan {
  clear: () => Promise<void>;
  enqueue: () => Promise<void>;
  restore?: () => Promise<void>;
  clearBeforeEnqueue?: boolean;
}

const STALE_MS = 15 * 60 * 1000;
const LIMIT = 200;
const DISMISS_OLDER_BATCH_LIMIT = 500;
const DISMISS_OLDER_MAX_BATCHES = 60;
const DISMISS_RECENT_MAX_BATCHES = 10;
const FINISHED_ARCHIVE_SCAN_BATCH = 100;

export interface RecoveryListOptions {
  window?: JobRecoveryAgeWindow;
  collectLimit?: number;
  now?: Date;
}

const KIND_LABELS: Record<JobRecoveryKind, string> = {
  transcription: 'Transcription',
  extraction: 'Extraction',
  embedding: 'Embedding',
  document_processing: 'Document processing',
  meeting_finalization: 'Meeting finalization',
  integration_sync: 'Integration sync',
};

const queuesDefault: Required<RecoveryQueues> = {
  enqueueTranscribeJob: queue.enqueueTranscribeJob,
  enqueueExtractJob: queue.enqueueExtractJob,
  enqueueEmbedJob: queue.enqueueEmbedJob,
  enqueueDocumentExtractJob: queue.enqueueDocumentExtractJob,
  enqueueMeetingFinalizeJob: queue.enqueueMeetingFinalizeJob,
  enqueueIntegrationSyncJob: queue.enqueueIntegrationSyncJob,
  getEmbedQueue: queue.getEmbedQueue,
  getMeetingFinalizeQueue: queue.getMeetingFinalizeQueue,
  getIntegrationSyncQueue: queue.getIntegrationSyncQueue,
  getTranscribeQueue: queue.getTranscribeQueue,
  getExtractQueue: queue.getExtractQueue,
  getDocumentExtractQueue: queue.getDocumentExtractQueue,
  getOverdueScanQueue: queue.getOverdueScanQueue,
  getJanitorQueue: queue.getJanitorQueue,
  getTeamExportQueue: queue.getTeamExportQueue,
  getSuggestionQueue: queue.getSuggestionQueue,
};

export function createJobRecoveryScope(deps: JobRecoveryScopeDeps) {
  const q = { ...queuesDefault, ...(deps.queues ?? {}) };

  async function requireAdmin() {
    await deps.ensureMember('admin');
  }

  async function listRecoverableJobs(opts: RecoveryListOptions = {}): Promise<JobRecoveryItem[]> {
    await requireAdmin();
    return listUndismissedJobs({ window: 'recent', ...opts });
  }

  async function getRecoverableJobQueue(
    opts: RecoveryListOptions = {},
  ): Promise<RecoverableJobQueue> {
    await requireAdmin();
    const now = opts.now ?? new Date();
    const [items, olderCount] = await Promise.all([
      listUndismissedJobs({ ...opts, window: 'recent', now }),
      countOlderUndismissedJobs(now),
    ]);
    return { items, olderCount };
  }

  async function listUndismissedJobs(opts: RecoveryListOptions = {}): Promise<JobRecoveryItem[]> {
    const now = opts.now ?? new Date();
    const window = opts.window ?? 'recent';
    const collectLimit = opts.collectLimit ?? LIMIT;
    const candidates = await collectCandidates(deps.db, deps.teamId, deps.userId, q, {
      window,
      collectLimit,
      now,
    });
    const dismissals = await deps.db
      .select({
        jobKind: jobRecoveryDismissals.jobKind,
        artifactKind: jobRecoveryDismissals.artifactKind,
        artifactId: jobRecoveryDismissals.artifactId,
        createdAt: jobRecoveryDismissals.createdAt,
      })
      .from(jobRecoveryDismissals)
      .where(eq(jobRecoveryDismissals.teamId, deps.teamId));
    const dismissedAt = new Map(
      dismissals.map((d) => [
        dismissalKey(
          d.jobKind as JobRecoveryKind,
          d.artifactKind as JobRecoveryArtifactKind,
          d.artifactId,
        ),
        d.createdAt,
      ]),
    );
    return dedupe(candidates)
      .filter((item) => inAgeWindow(item.detectedAt, window, now))
      .filter((item) => {
        const dismissalCreatedAt = dismissedAt.get(
          dismissalKey(item.kind, item.artifactKind, item.artifactId),
        );
        return !dismissalCreatedAt || dismissalCreatedAt < item.detectedAt;
      })
      .sort((a, b) => b.detectedAt.getTime() - a.detectedAt.getTime());
  }

  async function countOlderUndismissedJobs(now: Date): Promise<number> {
    const older = await listUndismissedJobs({
      window: 'older',
      collectLimit: DISMISS_OLDER_BATCH_LIMIT,
      now,
    });
    const listedExtraction = older.filter((item) => item.kind === 'extraction').length;
    const listedOther = older.length - listedExtraction;
    const extractionStuckOlder = await countStuckExtraction(deps.db, deps.teamId, {
      until: attentionCutoff(now),
    });
    return listedOther + Math.max(listedExtraction, extractionStuckOlder);
  }

  async function dismissRecoverableJob(id: string, reason?: string): Promise<JobRecoveryTarget> {
    await requireAdmin();
    const parsed = decodeRecoveryId(id);
    await assertArtifactVisible(deps.db, deps.teamId, deps.userId, parsed);
    await insertDismissals(deps.db, deps.teamId, deps.userId, [parsed], reason);
    return parsed;
  }

  async function dismissFailedRecoverableJobs(
    input: DismissFailedRecoverableJobsInput,
  ): Promise<{ dismissed: number }> {
    await requireAdmin();
    const selectedFailed = await selectCurrentFailedSnapshot(input);
    if (selectedFailed.length === 0) return { dismissed: 0 };
    const unique = selectedFailed.map((candidate) => ({
      kind: candidate.kind,
      artifactKind: candidate.artifactKind,
      artifactId: candidate.artifactId,
      detectedAt: candidate.detectedAt,
    }));
    await insertDismissals(deps.db, deps.teamId, deps.userId, unique, input.reason, {
      preserveNewerDismissals: true,
    });
    return { dismissed: unique.length };
  }

  async function dismissMatchingRecoverableJobs(
    input: DismissMatchingRecoverableJobsInput,
  ): Promise<DismissMatchingRecoverableJobsResult> {
    await requireAdmin();
    const now = new Date();
    const reason = input.reason ?? 'bulk dismiss matching jobs';
    let dismissed = 0;
    let remaining = 0;
    const maxBatches =
      input.window === 'older' ? DISMISS_OLDER_MAX_BATCHES : DISMISS_RECENT_MAX_BATCHES;
    const collectLimit = input.window === 'older' ? DISMISS_OLDER_BATCH_LIMIT : LIMIT;
    for (let batch = 0; batch < maxBatches; batch += 1) {
      const candidates = await listUndismissedJobs({
        window: input.window,
        collectLimit,
        now,
      });
      const selected = candidates.filter(
        (candidate) => !input.kind || candidate.kind === input.kind,
      );
      if (selected.length === 0) {
        remaining = 0;
        break;
      }
      // Matching dismiss only sees currently undismissed jobs, so a single
      // conflict upsert is enough. The per-row preserveNewer path is O(n)
      // statements and times out on thousands of older stuck jobs.
      await insertDismissals(
        deps.db,
        deps.teamId,
        deps.userId,
        selected.map((candidate) => ({
          kind: candidate.kind,
          artifactKind: candidate.artifactKind,
          artifactId: candidate.artifactId,
          detectedAt: candidate.detectedAt,
        })),
        reason,
      );
      dismissed += selected.length;
      if (selected.length < collectLimit) {
        remaining = 0;
        break;
      }
      remaining = selected.length;
    }
    if (remaining > 0) {
      const leftover = await listUndismissedJobs({
        window: input.window,
        collectLimit,
        now,
      });
      remaining = leftover.filter(
        (candidate) => !input.kind || candidate.kind === input.kind,
      ).length;
    }
    return { dismissed, remaining };
  }

  async function retryFailedRecoverableJobs(
    input: RetryFailedRecoverableJobsInput,
  ): Promise<RetryFailedRecoverableJobsResult> {
    await requireAdmin();
    const selectedFailed = await selectCurrentFailedSnapshot(input);
    if (selectedFailed.length === 0) return { retried: 0, failed: 0, failedIds: [] };
    const retryableFailed = selectedFailed.filter((candidate) => candidate.retryable);
    if (retryableFailed.length !== selectedFailed.length) throw new Error('not_retryable');
    const parsedJobs = retryableFailed.map((item) => decodeRecoveryId(item.id));
    for (const parsed of parsedJobs) {
      await assertArtifactVisible(deps.db, deps.teamId, deps.userId, parsed);
    }
    let retried = 0;
    const failedIds: string[] = [];
    for (let index = 0; index < parsedJobs.length; index += 1) {
      const parsed = parsedJobs[index];
      if (!parsed) throw new Error('invalid_recovery_ids');
      try {
        const retryPlan = await prepareRetryParsed(deps.db, deps.teamId, parsed, q);
        await executeRetryPlan(retryPlan);
        await clearDismissal(deps.db, deps.teamId, parsed);
        retried += 1;
      } catch {
        const item = retryableFailed[index];
        if (item) failedIds.push(item.id);
      }
    }
    return { retried, failed: failedIds.length, failedIds };
  }

  async function retryRecoverableJob(id: string): Promise<JobRecoveryTarget> {
    await requireAdmin();
    const parsed = decodeRecoveryId(id);
    await assertArtifactVisible(deps.db, deps.teamId, deps.userId, parsed);
    const retryPlan = await prepareRetryParsed(deps.db, deps.teamId, parsed, q);
    await executeRetryPlan(retryPlan);
    await clearDismissal(deps.db, deps.teamId, parsed);
    return parsed;
  }

  async function listFinishedJobs(
    input: {
      offset?: number;
      limit?: number;
    } = {},
  ): Promise<FinishedJobArchivePage> {
    await requireAdmin();
    const offset = boundedInteger(input.offset, 0, 0, Number.MAX_SAFE_INTEGER);
    const limit = boundedInteger(input.limit, 20, 1, 100);
    return collectFinishedJobs(deps.teamId, q, { offset, limit });
  }

  return {
    listRecoverableJobs,
    getRecoverableJobQueue,
    listFinishedJobs,
    dismissRecoverableJob,
    dismissFailedRecoverableJobs,
    dismissMatchingRecoverableJobs,
    retryFailedRecoverableJobs,
    retryRecoverableJob,
  };

  async function selectCurrentFailedSnapshot(input: {
    kind?: JobRecoveryKind;
    items: { id: string; detectedAt: Date }[];
    expectedCount: number;
  }): Promise<JobRecoveryItem[]> {
    const requestedIds = uniqueStrings(input.items.map((item) => item.id));
    if (requestedIds.length === 0 || requestedIds.length !== input.items.length) {
      throw new Error('invalid_recovery_ids');
    }
    if (input.items.some((item) => Number.isNaN(item.detectedAt.getTime()))) {
      throw new Error('invalid_recovery_ids');
    }
    const candidates = await listRecoverableJobs();
    const failed = candidates.filter(
      (candidate) =>
        candidate.status === 'failed' && (!input.kind || candidate.kind === input.kind),
    );
    if (failed.length !== input.expectedCount || requestedIds.length !== input.expectedCount) {
      throw new Error('stale_recovery_set');
    }
    const failedById = new Map(failed.map((candidate) => [candidate.id, candidate]));
    const selected = input.items.map((requested) => {
      const candidate = failedById.get(requested.id);
      if (candidate?.detectedAt.getTime() !== requested.detectedAt.getTime()) return undefined;
      return candidate;
    });
    if (selected.some((candidate) => !candidate)) {
      throw new Error('stale_recovery_set');
    }
    const selectedFailed = selected as JobRecoveryItem[];
    const idsMatchCurrentSet =
      selectedFailed.length === failed.length &&
      selectedFailed.every((candidate) => failedById.has(candidate.id));
    if (!idsMatchCurrentSet) {
      throw new Error('stale_recovery_set');
    }
    return selectedFailed;
  }
}

async function insertDismissals(
  db: Db,
  teamId: string,
  userId: string,
  jobs: (RecoveryIdentity & { detectedAt?: Date })[],
  reason?: string,
  opts: { preserveNewerDismissals?: boolean } = {},
): Promise<void> {
  if (jobs.length === 0) return;
  const normalizedReason = reason?.trim() ? reason.trim().slice(0, 500) : null;
  const createdAt = new Date();
  if (opts.preserveNewerDismissals) {
    for (const job of jobs) {
      await upsertDismissals(
        db,
        teamId,
        userId,
        [job],
        normalizedReason,
        createdAt,
        job.detectedAt,
      );
    }
    return;
  }
  await upsertDismissals(db, teamId, userId, jobs, normalizedReason, createdAt);
}

async function upsertDismissals(
  db: Db,
  teamId: string,
  userId: string,
  jobs: RecoveryIdentity[],
  reason: string | null,
  createdAt: Date,
  updateOnlyIfCreatedBefore?: Date,
): Promise<void> {
  const insert = db.insert(jobRecoveryDismissals).values(
    jobs.map((job) => ({
      teamId,
      jobKind: job.kind,
      artifactKind: job.artifactKind,
      artifactId: job.artifactId,
      dismissedByUserId: userId,
      reason,
      createdAt,
    })),
  );
  await insert.onConflictDoUpdate({
    target: [
      jobRecoveryDismissals.teamId,
      jobRecoveryDismissals.jobKind,
      jobRecoveryDismissals.artifactKind,
      jobRecoveryDismissals.artifactId,
    ],
    set: {
      dismissedByUserId: userId,
      reason,
      createdAt,
    },
    ...(updateOnlyIfCreatedBefore
      ? { setWhere: lt(jobRecoveryDismissals.createdAt, updateOnlyIfCreatedBefore) }
      : {}),
  });
}

async function collectCandidates(
  db: Db,
  teamId: string,
  userId: string,
  q: Required<RecoveryQueues>,
  opts: { window: JobRecoveryAgeWindow; collectLimit: number; now: Date },
): Promise<JobRecoveryItem[]> {
  const staleCutoff = new Date(opts.now.getTime() - STALE_MS);
  const [raw, docs, meetingRows, integrationRows, queueRows] = await Promise.all([
    collectRawEventCandidates(db, teamId, userId, staleCutoff, opts),
    collectDocumentCandidates(db, teamId, opts.window, opts.now, opts.collectLimit),
    collectMeetingCandidates(db, teamId, userId, opts.window, opts.now, opts.collectLimit),
    collectIntegrationCandidates(db, teamId, opts.window, opts.now, opts.collectLimit),
    collectQueueCandidates(db, teamId, userId, q),
  ]);
  return [...raw, ...docs, ...meetingRows, ...integrationRows, ...queueRows];
}

async function collectFinishedJobs(
  teamId: string,
  q: Required<RecoveryQueues>,
  page: { offset: number; limit: number },
): Promise<FinishedJobArchivePage> {
  const minimumItems = page.offset + page.limit + 1;
  const queueEntries: FinishedQueueLike[] = [
    q.getTranscribeQueue(),
    q.getExtractQueue(),
    q.getEmbedQueue(),
    q.getDocumentExtractQueue(),
    q.getMeetingFinalizeQueue(),
    q.getIntegrationSyncQueue(),
    q.getOverdueScanQueue(),
    q.getJanitorQueue(),
    q.getTeamExportQueue(),
    q.getSuggestionQueue(),
  ];
  const jobsByQueue = await Promise.all(
    queueEntries.map((queueLike) => collectFinishedQueueItems(queueLike, teamId, minimumItems)),
  );
  const items = jobsByQueue.flat().sort((a, b) => b.finishedAt.getTime() - a.finishedAt.getTime());
  return {
    items: items.slice(page.offset, page.offset + page.limit),
    nextOffset: items.length > page.offset + page.limit ? page.offset + page.limit : null,
  };
}

async function collectFinishedQueueItems(
  queueLike: FinishedQueueLike,
  teamId: string,
  minimumItems: number,
): Promise<FinishedJobArchiveItem[]> {
  const queueName = queueLike.name ?? 'background';
  const items: FinishedJobArchiveItem[] = [];
  for (let start = 0; items.length < minimumItems; start += FINISHED_ARCHIVE_SCAN_BATCH) {
    const end = start + FINISHED_ARCHIVE_SCAN_BATCH - 1;
    const jobs = await queueLike.getJobs(['completed', 'failed'], start, end).catch(() => []);
    if (jobs.length === 0) break;
    items.push(...jobs.flatMap((job) => finishedJobToArchiveItem(queueName, teamId, job)));
    if (jobs.length < FINISHED_ARCHIVE_SCAN_BATCH) break;
  }
  return items;
}

function finishedJobToArchiveItem(
  queueName: string,
  teamId: string,
  job: unknown,
): FinishedJobArchiveItem[] {
  if (!isBullJob(job)) return [];
  const data = objectMeta(job.data);
  if (data.teamId !== teamId) return [];
  if (queue.isGlobalTickJob(data)) return [];
  const finishedOn = typeof job.finishedOn === 'number' ? job.finishedOn : null;
  if (!finishedOn) return [];
  const status = job.failedReason ? 'failed' : 'completed';
  const identity = archiveIdentity(queueName, data);
  return [
    {
      id: `${queueName}:${String(job.id ?? finishedOn)}`,
      queue: queueName,
      name: job.name,
      kind: identity.kind,
      artifactKind: identity.artifactKind,
      artifactId: identity.artifactId,
      label: identity.label,
      status,
      attemptsMade: job.attemptsMade,
      processedAt: typeof job.processedOn === 'number' ? new Date(job.processedOn) : null,
      finishedAt: new Date(finishedOn),
      error: job.failedReason ?? null,
      ...(identity.syncKind ? { syncKind: identity.syncKind } : {}),
    },
  ];
}

function isBullJob(job: unknown): job is BullJobLike {
  return typeof job === 'object' && job !== null && 'data' in job && 'name' in job;
}

function archiveIdentity(
  queueName: string,
  data: Record<string, unknown>,
): Pick<FinishedJobArchiveItem, 'artifactId' | 'artifactKind' | 'kind' | 'label' | 'syncKind'> {
  if (queueName === queue.QUEUE_NAMES.transcribe && typeof data.rawEventId === 'string') {
    return archiveItemIdentity('transcription', 'raw_event', data.rawEventId, 'Transcription');
  }
  if (queueName === queue.QUEUE_NAMES.extract && typeof data.rawEventId === 'string') {
    return archiveItemIdentity('extraction', 'raw_event', data.rawEventId, 'Extraction');
  }
  if (queueName === queue.QUEUE_NAMES.embed) {
    return archiveEmbedIdentity(data);
  }
  if (
    queueName === queue.QUEUE_NAMES.documentExtract &&
    typeof data.documentVersionId === 'string'
  ) {
    return archiveItemIdentity(
      'document_processing',
      'document_version',
      data.documentVersionId,
      'Document processing',
    );
  }
  if (queueName === queue.QUEUE_NAMES.meetingFinalize && typeof data.meetingId === 'string') {
    return archiveItemIdentity(
      'meeting_finalization',
      'meeting',
      data.meetingId,
      'Meeting finalization',
    );
  }
  if (queueName === queue.QUEUE_NAMES.integrationSync && typeof data.integrationId === 'string') {
    return {
      ...archiveItemIdentity(
        'integration_sync',
        'integration',
        data.integrationId,
        'Integration sync',
      ),
      syncKind: data.kind === 'backfill' ? 'backfill' : 'incremental',
    };
  }
  if (queueName === queue.QUEUE_NAMES.teamExport && typeof data.teamExportId === 'string') {
    return archiveItemIdentity('team_export', 'team', data.teamExportId, 'Team export');
  }
  if (queueName === queue.QUEUE_NAMES.suggestions) {
    const id =
      typeof data.rawEventId === 'string'
        ? data.rawEventId
        : typeof data.conversationReviewId === 'string'
          ? data.conversationReviewId
          : null;
    return {
      kind: 'suggestions',
      artifactKind: id ? 'suggestion' : null,
      artifactId: id,
      label: 'Suggestions',
    };
  }
  if (queueName === queue.QUEUE_NAMES.overdueScan) {
    return { kind: 'overdue_scan', artifactKind: null, artifactId: null, label: 'Overdue scan' };
  }
  if (queueName === queue.QUEUE_NAMES.janitor) {
    return { kind: 'janitor', artifactKind: null, artifactId: null, label: 'Janitor sweep' };
  }
  return { kind: 'janitor', artifactKind: null, artifactId: null, label: queueName };
}

function archiveEmbedIdentity(
  data: Record<string, unknown>,
): Pick<FinishedJobArchiveItem, 'artifactId' | 'artifactKind' | 'kind' | 'label' | 'syncKind'> {
  if (typeof data.factId === 'string') {
    return archiveItemIdentity('embedding', 'fact', data.factId, 'Embedding');
  }
  if (typeof data.rawEventId === 'string') {
    return archiveItemIdentity('embedding', 'raw_event', data.rawEventId, 'Embedding');
  }
  if (typeof data.objectId === 'string') {
    return archiveItemIdentity('embedding', 'object', data.objectId, 'Embedding');
  }
  if (typeof data.entityId === 'string') {
    return archiveItemIdentity('embedding', 'object', data.entityId, 'Embedding');
  }
  if (typeof data.documentChunkId === 'string') {
    return archiveItemIdentity('embedding', 'document_chunk', data.documentChunkId, 'Embedding');
  }
  if (typeof data.meetingChunkId === 'string') {
    return archiveItemIdentity('embedding', 'meeting', data.meetingChunkId, 'Embedding');
  }
  if (typeof data.calendarEventId === 'string') {
    return archiveItemIdentity('embedding', 'calendar_event', data.calendarEventId, 'Embedding');
  }
  return { kind: 'embedding', artifactKind: null, artifactId: null, label: 'Embedding' };
}

function archiveItemIdentity(
  kind: FinishedJobArchiveItem['kind'],
  artifactKind: FinishedJobArchiveItem['artifactKind'],
  artifactId: string,
  label: string,
): Pick<FinishedJobArchiveItem, 'artifactId' | 'artifactKind' | 'kind' | 'label'> {
  return { kind, artifactKind, artifactId, label };
}

function notDismissedExtractionStuck(db: Db, teamId: string) {
  return notExists(
    db
      .select({ one: sql`1` })
      .from(jobRecoveryDismissals)
      .where(
        and(
          eq(jobRecoveryDismissals.teamId, teamId),
          eq(jobRecoveryDismissals.jobKind, 'extraction'),
          eq(jobRecoveryDismissals.artifactKind, 'raw_event'),
          eq(jobRecoveryDismissals.artifactId, rawEvents.id),
          sql`${jobRecoveryDismissals.createdAt} >= ${rawEvents.createdAt}`,
        ),
      ),
  );
}

/** The source_metadata keys collectRawEventCandidates reads. */
const RAW_EVENT_CANDIDATE_METADATA_KEYS = [
  'billing_enrichment_deferred',
  'transcription_deferred',
  'transcription_failed_at',
  'transcription_error',
  'reconcile_giveup_transcribe',
  'extraction_failed_at',
  'extraction_error',
  'reconcile_giveup_extract',
  'embedding_failed_at',
  'embedding_error',
  'embedded_at',
  'reconcile_giveup_embed',
] as const;

async function collectRawEventCandidates(
  db: Db,
  teamId: string,
  userId: string,
  staleCutoff: Date,
  opts: { window: JobRecoveryAgeWindow; collectLimit: number; now: Date },
): Promise<JobRecoveryItem[]> {
  const createdAtFilter = timestampAgeFilter(rawEvents.createdAt, opts.window, opts.now);
  // Captured text and metadata can be large (transcripts, provider payloads),
  // and only their presence and a few status keys decide a candidate.
  const rows = await db
    .select({
      id: rawEvents.id,
      source: rawEvents.source,
      hasContentText: sql<boolean>`(${rawEvents.contentText} IS NOT NULL AND ${rawEvents.contentText} <> '')`,
      contentAudioUrl: rawEvents.contentAudioUrl,
      occurredAt: rawEvents.occurredAt,
      createdAt: rawEvents.createdAt,
      sourceMetadata: sql`jsonb_strip_nulls(jsonb_build_object(${sql.join(
        RAW_EVENT_CANDIDATE_METADATA_KEYS.map(
          (key) => sql`${key}::text, ${rawEvents.sourceMetadata} -> ${key}::text`,
        ),
        sql`, `,
      )}))`.mapWith(rawEvents.sourceMetadata),
      visibility: rawEvents.visibility,
    })
    .from(rawEvents)
    .where(
      and(eq(rawEvents.teamId, teamId), visibleRawEvent(userId), activeRawEvent(), createdAtFilter),
    )
    .orderBy(desc(rawEvents.createdAt))
    .limit(opts.collectLimit * 2);

  const items: JobRecoveryItem[] = [];
  for (const row of rows) {
    const meta = objectMeta(row.sourceMetadata);
    const label = rawEventLabel(row);
    const billingDeferred = metadataFlagIsTrue(meta, 'billing_enrichment_deferred');
    const transcriptionDeferred =
      billingDeferred || metadataFlagIsTrue(meta, 'transcription_deferred');
    if (
      !transcriptionDeferred &&
      row.contentAudioUrl &&
      !row.hasContentText &&
      (meta.transcription_failed_at ||
        meta.reconcile_giveup_transcribe ||
        row.createdAt < staleCutoff)
    ) {
      items.push(
        item('transcription', 'raw_event', row.id, label, {
          status:
            meta.transcription_failed_at || meta.reconcile_giveup_transcribe ? 'failed' : 'stuck',
          error: textValue(meta.transcription_error) ?? textValue(meta.reconcile_giveup_transcribe),
          detectedAt: dateValue(meta.transcription_failed_at) ?? row.createdAt,
        }),
      );
    }
    if (
      !billingDeferred &&
      row.visibility === 'team' &&
      row.hasContentText &&
      (meta.extraction_failed_at || meta.reconcile_giveup_extract)
    ) {
      items.push(
        item('extraction', 'raw_event', row.id, label, {
          error: textValue(meta.extraction_error) ?? textValue(meta.reconcile_giveup_extract),
          detectedAt: dateValue(meta.extraction_failed_at) ?? row.createdAt,
        }),
      );
    }
    if (
      !billingDeferred &&
      row.visibility === 'team' &&
      row.hasContentText &&
      rawEventSourceHasEventEmbed(row.source) &&
      (meta.embedding_failed_at ||
        meta.reconcile_giveup_embed ||
        (!meta.embedded_at && row.createdAt < staleCutoff))
    ) {
      items.push(
        item('embedding', 'raw_event', row.id, label, {
          status: meta.embedding_failed_at || meta.reconcile_giveup_embed ? 'failed' : 'stuck',
          error: textValue(meta.embedding_error) ?? textValue(meta.reconcile_giveup_embed),
          detectedAt: dateValue(meta.embedding_failed_at) ?? row.createdAt,
        }),
      );
    }
  }

  const extractionStuck = await db
    .select({
      id: rawEvents.id,
      source: rawEvents.source,
      occurredAt: rawEvents.occurredAt,
      createdAt: rawEvents.createdAt,
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        rawEventExtractionPending(rawEvents),
        activeRawEvent(),
        lt(rawEvents.createdAt, staleCutoff),
        createdAtFilter,
        notBillingEnrichmentDeferred(),
        notExists(
          db
            .select({ one: sql`1` })
            .from(facts)
            .where(eq(facts.rawEventId, rawEvents.id)),
        ),
        notDismissedExtractionStuck(db, teamId),
      ),
    )
    .orderBy(desc(rawEvents.createdAt))
    .limit(opts.collectLimit);
  for (const row of extractionStuck) {
    items.push(
      item('extraction', 'raw_event', row.id, rawEventLabel(row), {
        status: 'stuck',
        error: null,
        detectedAt: row.createdAt,
      }),
    );
  }

  return items;
}

async function countStuckExtraction(
  db: Db,
  teamId: string,
  createdAt: { since?: Date; until?: Date },
): Promise<number> {
  const rows = await db
    .select({ count: count() })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        rawEventExtractionPending(rawEvents),
        activeRawEvent(),
        createdAt.since ? gte(rawEvents.createdAt, createdAt.since) : undefined,
        createdAt.until ? lt(rawEvents.createdAt, createdAt.until) : undefined,
        notBillingEnrichmentDeferred(),
        notExists(
          db
            .select({ one: sql`1` })
            .from(facts)
            .where(eq(facts.rawEventId, rawEvents.id)),
        ),
        notDismissedExtractionStuck(db, teamId),
      ),
    );
  return rows[0]?.count ?? 0;
}

async function collectDocumentCandidates(
  db: Db,
  teamId: string,
  window: JobRecoveryAgeWindow,
  now: Date,
  collectLimit: number,
): Promise<JobRecoveryItem[]> {
  const pendingCutoff = new Date(now.getTime() - RECOVERY_STALE_AFTER_MS.documentPending);
  const extractingCutoff = new Date(now.getTime() - RECOVERY_STALE_AFTER_MS.documentExtracting);
  const rows = await db
    .select({ version: documentVersions, document: documents })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        eq(documentVersions.teamId, teamId),
        eq(documents.visibility, 'team'),
        isNull(documents.deletedAt),
        timestampAgeFilter(documentVersions.createdAt, window, now),
        or(
          eq(documentVersions.processingStatus, 'failed'),
          and(
            eq(documentVersions.processingStatus, 'pending'),
            isNotNull(documentVersions.byteSize),
            lt(documentVersions.createdAt, pendingCutoff),
          ),
          and(
            eq(documentVersions.processingStatus, 'extracting'),
            lt(documentVersions.createdAt, extractingCutoff),
          ),
        ),
      ),
    )
    .orderBy(desc(documentVersions.createdAt))
    .limit(collectLimit);
  return rows.map(({ version, document }) =>
    item(
      'document_processing',
      'document_version',
      version.id,
      `${document.name} v${String(version.version)}`,
      {
        status: version.processingStatus === 'failed' ? 'failed' : 'stuck',
        error: version.processingError,
        detectedAt: version.createdAt,
      },
    ),
  );
}

async function collectMeetingCandidates(
  db: Db,
  teamId: string,
  userId: string,
  window: JobRecoveryAgeWindow,
  now: Date,
  collectLimit: number,
): Promise<JobRecoveryItem[]> {
  const cutoff = new Date(now.getTime() - RECOVERY_STALE_AFTER_MS.meetingProcessing);
  const rows = await db
    .select()
    .from(meetings)
    .where(
      and(
        eq(meetings.teamId, teamId),
        visibleMeeting(userId),
        eq(meetings.status, 'processing'),
        lt(meetings.updatedAt, cutoff),
        timestampAgeFilter(meetings.updatedAt, window, now),
      ),
    )
    .orderBy(desc(meetings.updatedAt))
    .limit(collectLimit);
  return rows.map((m) =>
    item('meeting_finalization', 'meeting', m.id, m.title ?? `${m.platform} meeting`, {
      status: 'stuck',
      error: textValue(objectMeta(m.metadata).failure_code),
      detectedAt: m.updatedAt,
    }),
  );
}

async function collectIntegrationCandidates(
  db: Db,
  teamId: string,
  window: JobRecoveryAgeWindow,
  now: Date,
  collectLimit: number,
): Promise<JobRecoveryItem[]> {
  const rows = await db
    .select({
      integration: integrations,
      stateError: integrationSyncState.lastError,
      stateStatus: integrationSyncState.lastStatus,
      stateUpdatedAt: integrationSyncState.updatedAt,
    })
    .from(integrations)
    .leftJoin(integrationSyncState, eq(integrationSyncState.integrationId, integrations.id))
    .where(
      and(
        eq(integrations.teamId, teamId),
        ne(integrations.provider, 'mcp'),
        or(isNotNull(integrations.lastError), isNotNull(integrationSyncState.lastError)),
      ),
    )
    .orderBy(desc(integrations.updatedAt))
    .limit(collectLimit);

  const byId = new Map<string, JobRecoveryItem>();
  for (const row of rows) {
    const error = row.integration.lastError ?? row.stateError;
    if (row.stateStatus === 'rate_limited' || isProviderCooldownErrorMessage(error)) continue;
    const detectedAt = row.stateUpdatedAt ?? row.integration.updatedAt;
    if (!inAgeWindow(detectedAt, window, now)) continue;
    const existing = byId.get(row.integration.id);
    if (existing && existing.detectedAt >= detectedAt) continue;
    byId.set(
      row.integration.id,
      item('integration_sync', 'integration', row.integration.id, row.integration.displayName, {
        error,
        detectedAt,
      }),
    );
  }
  return [...byId.values()];
}

async function collectQueueCandidates(
  db: Db,
  teamId: string,
  userId: string,
  q: Required<RecoveryQueues>,
): Promise<JobRecoveryItem[]> {
  const [
    embed,
    meetingsFailed,
    integrationsFailed,
    embedCompleted,
    meetingsCompleted,
    integrationsCompleted,
  ] = await Promise.all([
    failedJobs(q.getEmbedQueue).catch(() => []),
    failedJobs(q.getMeetingFinalizeQueue).catch(() => []),
    failedJobs(q.getIntegrationSyncQueue).catch(() => []),
    completedJobRecoveryTimes(q.getEmbedQueue, teamId, completedEmbedJobRecoveryId).catch(
      () => new Map(),
    ),
    completedJobRecoveryTimes(
      q.getMeetingFinalizeQueue,
      teamId,
      completedMeetingJobRecoveryId,
    ).catch(() => new Map()),
    completedJobRecoveryTimes(
      q.getIntegrationSyncQueue,
      teamId,
      completedIntegrationJobRecoveryId,
    ).catch(() => new Map()),
  ]);

  const [embedItems, meetingItems, integrationItems] = await Promise.all([
    embedJobsToItems(db, teamId, userId, embed),
    meetingJobsToItems(db, teamId, userId, meetingsFailed),
    integrationJobsToItems(db, teamId, integrationsFailed),
  ]);
  return [
    ...filterSupersededQueueFailures(embedItems, embedCompleted),
    ...filterSupersededQueueFailures(meetingItems, meetingsCompleted),
    ...filterSupersededQueueFailures(integrationItems, integrationsCompleted),
  ];
}

async function embedJobsToItems(
  db: Db,
  teamId: string,
  userId: string,
  jobs: FailedJob[],
): Promise<JobRecoveryItem[]> {
  const rawEventJobs: FailedJobSeed[] = [];
  const factJobs: FailedJobSeed[] = [];
  const objectJobs: (FailedJobSeed & { embedScope: 'object' | 'entity' })[] = [];
  const documentChunkJobs: FailedJobSeed[] = [];
  const calendarEventJobs: FailedJobSeed[] = [];

  for (const job of jobs) {
    const meta = objectMeta(job.data);
    if (meta.teamId !== teamId) continue;
    const seed = failedJobSeed(job);
    if (
      (meta.scope === undefined || meta.scope === 'raw_event') &&
      typeof meta.rawEventId === 'string'
    ) {
      rawEventJobs.push({ ...seed, artifactId: meta.rawEventId });
    } else if (meta.scope === 'fact' && typeof meta.factId === 'string') {
      factJobs.push({ ...seed, artifactId: meta.factId });
    } else if (
      (meta.scope === 'object' || meta.scope === 'entity') &&
      typeof (meta.objectId ?? meta.entityId) === 'string'
    ) {
      objectJobs.push({
        ...seed,
        artifactId: String(meta.objectId ?? meta.entityId),
        embedScope: meta.scope,
      });
    } else if (meta.scope === 'doc_chunk' && typeof meta.documentChunkId === 'string') {
      documentChunkJobs.push({ ...seed, artifactId: meta.documentChunkId });
    } else if (meta.scope === 'calendar_event' && typeof meta.calendarEventId === 'string') {
      calendarEventJobs.push({ ...seed, artifactId: meta.calendarEventId });
    }
  }

  const [rawLabels, factLabels, objectLabels, documentChunkLabels, calendarLabels] =
    await Promise.all([
      visibleRawEventLabelsByIds(
        db,
        teamId,
        userId,
        rawEventJobs.map((job) => job.artifactId),
        true,
      ),
      visibleFactLabelsByIds(
        db,
        teamId,
        userId,
        factJobs.map((job) => job.artifactId),
      ),
      visibleObjectLabelsByIds(
        db,
        teamId,
        objectJobs.map((job) => job.artifactId),
      ),
      visibleDocumentChunkLabelsByIds(
        db,
        teamId,
        documentChunkJobs.map((job) => job.artifactId),
      ),
      visibleCalendarLabelsByIds(
        db,
        teamId,
        userId,
        calendarEventJobs.map((job) => job.artifactId),
        true,
      ),
    ]);

  return [
    ...rawEventJobs.flatMap((job) => itemFromLabel('raw_event', job, rawLabels)),
    ...factJobs.flatMap((job) => itemFromLabel('fact', job, factLabels)),
    ...objectJobs.flatMap((job) =>
      itemFromLabel('object', job, objectLabels, { embedScope: job.embedScope }),
    ),
    ...documentChunkJobs.flatMap((job) =>
      itemFromLabel('document_chunk', job, documentChunkLabels),
    ),
    ...calendarEventJobs.flatMap((job) => itemFromLabel('calendar_event', job, calendarLabels)),
  ];
}

async function meetingJobsToItems(
  db: Db,
  teamId: string,
  userId: string,
  jobs: FailedJob[],
): Promise<JobRecoveryItem[]> {
  const seeds = jobs.flatMap((job): FailedJobSeed[] => {
    const data = objectMeta(job.data);
    if (data.teamId !== teamId || typeof data.meetingId !== 'string') return [];
    return [{ ...failedJobSeed(job), artifactId: data.meetingId }];
  });
  const labels = await visibleMeetingLabelsByIds(
    db,
    teamId,
    userId,
    seeds.map((seed) => seed.artifactId),
  );
  return seeds.flatMap((seed) => {
    const label = labels.get(seed.artifactId);
    return label
      ? [
          item('meeting_finalization', 'meeting', seed.artifactId, label, {
            error: seed.error,
            detectedAt: seed.detectedAt,
          }),
        ]
      : [];
  });
}

async function integrationJobsToItems(
  db: Db,
  teamId: string,
  jobs: FailedJob[],
): Promise<JobRecoveryItem[]> {
  const seeds = jobs.flatMap(
    (job): (FailedJobSeed & { syncKind: 'backfill' | 'incremental' })[] => {
      const data = objectMeta(job.data);
      if (
        data.teamId !== teamId ||
        queue.isGlobalTickJob(data) ||
        typeof data.integrationId !== 'string'
      ) {
        return [];
      }
      return [
        {
          ...failedJobSeed(job),
          artifactId: data.integrationId,
          syncKind: data.kind === 'backfill' ? 'backfill' : 'incremental',
        },
      ];
    },
  );
  const labels = await integrationLabelsByIds(
    db,
    teamId,
    seeds.map((seed) => seed.artifactId),
  );
  return seeds.flatMap((seed) => {
    const label = labels.get(seed.artifactId);
    return label
      ? [
          item('integration_sync', 'integration', seed.artifactId, label, {
            error: seed.error,
            detectedAt: seed.detectedAt,
            syncKind: seed.syncKind,
          }),
        ]
      : [];
  });
}

function filterSupersededQueueFailures(
  items: JobRecoveryItem[],
  completedAtByRecoveryId: Map<string, Date>,
): JobRecoveryItem[] {
  return items.filter((item) => {
    const completedAt = completedAtByRecoveryId.get(item.id);
    return !completedAt || completedAt <= item.detectedAt;
  });
}

function completedEmbedJobRecoveryId(data: Record<string, unknown>): string | null {
  if (typeof data.teamId !== 'string') return null;
  if (
    (data.scope === undefined || data.scope === 'raw_event') &&
    typeof data.rawEventId === 'string'
  ) {
    return encodeRecoveryId({
      kind: 'embedding',
      artifactKind: 'raw_event',
      artifactId: data.rawEventId,
    });
  }
  if (data.scope === 'fact' && typeof data.factId === 'string') {
    return encodeRecoveryId({
      kind: 'embedding',
      artifactKind: 'fact',
      artifactId: data.factId,
    });
  }
  if (data.scope === 'object' && typeof data.objectId === 'string') {
    return encodeRecoveryId({
      kind: 'embedding',
      artifactKind: 'object',
      artifactId: data.objectId,
      embedScope: 'object',
    });
  }
  if (data.scope === 'entity' && typeof data.entityId === 'string') {
    return encodeRecoveryId({
      kind: 'embedding',
      artifactKind: 'object',
      artifactId: data.entityId,
      embedScope: 'entity',
    });
  }
  if (data.scope === 'doc_chunk' && typeof data.documentChunkId === 'string') {
    return encodeRecoveryId({
      kind: 'embedding',
      artifactKind: 'document_chunk',
      artifactId: data.documentChunkId,
    });
  }
  if (data.scope === 'calendar_event' && typeof data.calendarEventId === 'string') {
    return encodeRecoveryId({
      kind: 'embedding',
      artifactKind: 'calendar_event',
      artifactId: data.calendarEventId,
    });
  }
  return null;
}

function completedMeetingJobRecoveryId(data: Record<string, unknown>): string | null {
  if (typeof data.teamId !== 'string' || typeof data.meetingId !== 'string') return null;
  return encodeRecoveryId({
    kind: 'meeting_finalization',
    artifactKind: 'meeting',
    artifactId: data.meetingId,
  });
}

function completedIntegrationJobRecoveryId(data: Record<string, unknown>): string | null {
  if (
    typeof data.teamId !== 'string' ||
    queue.isGlobalTickJob(data) ||
    typeof data.integrationId !== 'string'
  ) {
    return null;
  }
  return encodeRecoveryId({
    kind: 'integration_sync',
    artifactKind: 'integration',
    artifactId: data.integrationId,
    syncKind: data.kind === 'backfill' ? 'backfill' : 'incremental',
  });
}

interface FailedJobSeed {
  artifactId: string;
  error: string | null;
  detectedAt: Date;
}

function failedJobSeed(job: FailedJob): Omit<FailedJobSeed, 'artifactId'> {
  return {
    error: job.failedReason ?? null,
    detectedAt: job.finishedOn ? new Date(job.finishedOn) : new Date(),
  };
}

function itemFromLabel(
  artifactKind: JobRecoveryArtifactKind,
  seed: FailedJobSeed,
  labels: Map<string, string>,
  opts: { embedScope?: 'object' | 'entity' } = {},
): JobRecoveryItem[] {
  const label = labels.get(seed.artifactId);
  return label
    ? [
        item('embedding', artifactKind, seed.artifactId, label, {
          error: seed.error,
          detectedAt: seed.detectedAt,
          ...(opts.embedScope ? { embedScope: opts.embedScope } : {}),
        }),
      ]
    : [];
}

async function prepareRetryParsed(
  db: Db,
  teamId: string,
  parsed: EncodedRecoveryId,
  q: Required<RecoveryQueues>,
): Promise<RetryPlan> {
  if (parsed.kind === 'transcription' && parsed.artifactKind === 'raw_event') {
    const rows = await db
      .select({ audioKey: rawEvents.contentAudioUrl, sourceMetadata: rawEvents.sourceMetadata })
      .from(rawEvents)
      .where(and(eq(rawEvents.teamId, teamId), eq(rawEvents.id, parsed.artifactId)))
      .limit(1);
    const row = rows[0];
    const audioKey = row?.audioKey;
    if (!row || !audioKey) throw new Error('not_retryable');
    const meta = objectMeta(row.sourceMetadata);
    if (
      metadataFlagIsTrue(meta, 'billing_enrichment_deferred') ||
      metadataFlagIsTrue(meta, 'transcription_deferred')
    ) {
      throw new Error('not_retryable');
    }
    return {
      clear: () => clearRawEventStage(db, parsed.artifactId, 'transcription'),
      enqueue: () => q.enqueueTranscribeJob({ rawEventId: parsed.artifactId, teamId, audioKey }),
    };
  }
  if (parsed.kind === 'extraction' && parsed.artifactKind === 'raw_event') {
    await assertRawEventEnrichmentAdmitted(db, teamId, parsed.artifactId);
    return {
      clear: () => clearRawEventStage(db, parsed.artifactId, 'extraction'),
      enqueue: () => q.enqueueExtractJob({ rawEventId: parsed.artifactId, teamId }),
    };
  }
  if (parsed.kind === 'embedding') {
    return prepareRetryEmbedding(db, teamId, parsed, q);
  }
  if (parsed.kind === 'document_processing' && parsed.artifactKind === 'document_version') {
    const rows = await db
      .select({
        processingStatus: documentVersions.processingStatus,
        processingError: documentVersions.processingError,
      })
      .from(documentVersions)
      .where(and(eq(documentVersions.teamId, teamId), eq(documentVersions.id, parsed.artifactId)))
      .limit(1);
    const previous = rows[0];
    if (!previous) throw new Error('not_found');
    return {
      clear: () =>
        db
          .update(documentVersions)
          .set({ processingStatus: 'pending', processingError: null })
          .where(
            and(eq(documentVersions.teamId, teamId), eq(documentVersions.id, parsed.artifactId)),
          )
          .then(() => undefined),
      enqueue: () => q.enqueueDocumentExtractJob({ documentVersionId: parsed.artifactId, teamId }),
      restore: () =>
        db
          .update(documentVersions)
          .set({
            processingStatus: previous.processingStatus,
            processingError: previous.processingError,
          })
          .where(
            and(eq(documentVersions.teamId, teamId), eq(documentVersions.id, parsed.artifactId)),
          )
          .then(() => undefined),
      clearBeforeEnqueue: true,
    };
  }
  if (parsed.kind === 'meeting_finalization' && parsed.artifactKind === 'meeting') {
    return {
      clear: () => Promise.resolve(),
      enqueue: () => q.enqueueMeetingFinalizeJob({ meetingId: parsed.artifactId, teamId }),
    };
  }
  if (parsed.kind === 'integration_sync' && parsed.artifactKind === 'integration') {
    return {
      clear: async () => {
        await db
          .update(integrations)
          .set({ lastError: null, updatedAt: new Date() })
          .where(and(eq(integrations.teamId, teamId), eq(integrations.id, parsed.artifactId)));
        await db
          .update(integrationSyncState)
          .set({ lastError: null, updatedAt: new Date() })
          .where(eq(integrationSyncState.integrationId, parsed.artifactId));
      },
      enqueue: () =>
        q.enqueueIntegrationSyncJob({
          kind: parsed.syncKind ?? 'incremental',
          integrationId: parsed.artifactId,
          teamId,
        }),
    };
  }
  throw new Error('not_retryable');
}

async function executeRetryPlan(plan: RetryPlan): Promise<void> {
  if (plan.clearBeforeEnqueue) {
    await plan.clear();
    try {
      await plan.enqueue();
    } catch (err) {
      await plan.restore?.().catch(() => undefined);
      throw err;
    }
    return;
  }
  await plan.enqueue();
  await plan.clear();
}

async function prepareRetryEmbedding(
  db: Db,
  teamId: string,
  parsed: EncodedRecoveryId,
  q: Required<RecoveryQueues>,
): Promise<RetryPlan> {
  if (parsed.artifactKind === 'raw_event') {
    await assertRawEventEnrichmentAdmitted(db, teamId, parsed.artifactId);
    return {
      clear: () => clearRawEventStage(db, parsed.artifactId, 'embedding'),
      enqueue: () => q.enqueueEmbedJob({ rawEventId: parsed.artifactId, teamId }),
    };
  } else if (parsed.artifactKind === 'fact') {
    const rows = await db
      .select({ rawEventId: facts.rawEventId })
      .from(facts)
      .where(and(eq(facts.teamId, teamId), eq(facts.id, parsed.artifactId)))
      .limit(1);
    const rawEventId = rows[0]?.rawEventId;
    if (!rawEventId) throw new Error('not_found');
    return {
      clear: () => Promise.resolve(),
      enqueue: () =>
        q.enqueueEmbedJob({ scope: 'fact', rawEventId, factId: parsed.artifactId, teamId }),
    };
  } else if (parsed.artifactKind === 'object') {
    if (parsed.embedScope === 'object') {
      return {
        clear: () => Promise.resolve(),
        enqueue: () => q.enqueueEmbedJob({ scope: 'object', objectId: parsed.artifactId, teamId }),
      };
    } else {
      return {
        clear: () => Promise.resolve(),
        enqueue: () => q.enqueueEmbedJob({ scope: 'entity', entityId: parsed.artifactId, teamId }),
      };
    }
  } else if (parsed.artifactKind === 'document_chunk') {
    return {
      clear: () => Promise.resolve(),
      enqueue: () =>
        q.enqueueEmbedJob({ scope: 'doc_chunk', documentChunkId: parsed.artifactId, teamId }),
    };
  } else if (parsed.artifactKind === 'calendar_event') {
    return {
      clear: () => Promise.resolve(),
      enqueue: () =>
        q.enqueueEmbedJob({
          scope: 'calendar_event',
          calendarEventId: parsed.artifactId,
          teamId,
        }),
    };
  } else {
    throw new Error('not_retryable');
  }
}

async function assertArtifactVisible(
  db: Db,
  teamId: string,
  userId: string,
  parsed: RecoveryIdentity,
): Promise<void> {
  if (parsed.artifactKind === 'raw_event') {
    const needsTeamVisibility = parsed.kind === 'extraction' || parsed.kind === 'embedding';
    const label = await visibleRawEventLabelById(
      db,
      teamId,
      userId,
      parsed.artifactId,
      needsTeamVisibility,
    );
    if (!label) throw new Error('not_found');
    return;
  }
  if (parsed.artifactKind === 'fact') {
    const rows = await db
      .select({ id: facts.id })
      .from(facts)
      .innerJoin(rawEvents, eq(rawEvents.id, facts.rawEventId))
      .where(
        and(
          eq(facts.teamId, teamId),
          eq(facts.id, parsed.artifactId),
          visibleRawEvent(userId),
          eq(rawEvents.visibility, 'team'),
        ),
      )
      .limit(1);
    if (!rows[0]) throw new Error('not_found');
    return;
  }
  if (parsed.artifactKind === 'object') {
    const rows = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.teamId, teamId), eq(entities.id, parsed.artifactId)))
      .limit(1);
    if (!rows[0]) throw new Error('not_found');
    return;
  }
  if (parsed.artifactKind === 'document_version') {
    const rows = await db
      .select({ id: documentVersions.id })
      .from(documentVersions)
      .innerJoin(documents, eq(documents.id, documentVersions.documentId))
      .where(
        and(
          eq(documentVersions.teamId, teamId),
          eq(documentVersions.id, parsed.artifactId),
          eq(documents.visibility, 'team'),
          isNull(documents.deletedAt),
        ),
      )
      .limit(1);
    if (!rows[0]) throw new Error('not_found');
    return;
  }
  if (parsed.artifactKind === 'document_chunk') {
    if (!(await visibleDocumentChunkLabelById(db, teamId, parsed.artifactId)))
      throw new Error('not_found');
    return;
  }
  if (parsed.artifactKind === 'meeting') {
    if (!(await visibleMeetingById(db, teamId, userId, parsed.artifactId)))
      throw new Error('not_found');
    return;
  }
  if (parsed.artifactKind === 'integration') {
    const rows = await db
      .select({ id: integrations.id })
      .from(integrations)
      .where(
        and(
          eq(integrations.teamId, teamId),
          ne(integrations.provider, 'mcp'),
          eq(integrations.id, parsed.artifactId),
        ),
      )
      .limit(1);
    if (!rows[0]) throw new Error('not_found');
    return;
  }
  const needsTeamVisibility = parsed.kind === 'embedding';
  if (
    !(await visibleCalendarLabelById(db, teamId, userId, parsed.artifactId, needsTeamVisibility))
  ) {
    throw new Error('not_found');
  }
}

async function clearDismissal(db: Db, teamId: string, parsed: RecoveryIdentity): Promise<void> {
  await db
    .delete(jobRecoveryDismissals)
    .where(
      and(
        eq(jobRecoveryDismissals.teamId, teamId),
        eq(jobRecoveryDismissals.jobKind, parsed.kind),
        eq(jobRecoveryDismissals.artifactKind, parsed.artifactKind),
        eq(jobRecoveryDismissals.artifactId, parsed.artifactId),
      ),
    );
}

async function clearRawEventStage(
  db: Db,
  rawEventId: string,
  stage: 'transcription' | 'extraction' | 'embedding',
): Promise<void> {
  const map: Record<'transcription' | 'extraction' | 'embedding', string[]> = {
    transcription: [
      'transcription_failed_at',
      'transcription_error',
      'reconcile_attempts_transcribe',
      'reconcile_giveup_transcribe',
    ],
    extraction: [
      'extraction_failed_at',
      'extraction_error',
      'reconcile_attempts_extract',
      'reconcile_giveup_extract',
    ],
    embedding: [
      'embedding_failed_at',
      'embedding_error',
      'reconcile_attempts_embed',
      'reconcile_giveup_embed',
    ],
  } satisfies Record<typeof stage, string[]>;
  const keys = map[stage];
  await db
    .update(rawEvents)
    .set({
      sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) - ${keys[0]} - ${keys[1]} - ${keys[2]} - ${keys[3]}`,
    })
    .where(eq(rawEvents.id, rawEventId));
}

function attentionCutoff(now: Date): Date {
  return new Date(now.getTime() - JOB_RECOVERY_ATTENTION_MS);
}

function inAgeWindow(detectedAt: Date, window: JobRecoveryAgeWindow, now: Date): boolean {
  if (window === 'all') return true;
  const cutoff = attentionCutoff(now).getTime();
  const detected = detectedAt.getTime();
  return window === 'recent' ? detected >= cutoff : detected < cutoff;
}

function timestampAgeFilter(
  column: Parameters<typeof gte>[0],
  window: JobRecoveryAgeWindow,
  now: Date,
) {
  if (window === 'all') return undefined;
  const cutoff = attentionCutoff(now);
  return window === 'recent' ? gte(column, cutoff) : lt(column, cutoff);
}

function item(
  kind: JobRecoveryKind,
  artifactKind: JobRecoveryArtifactKind,
  artifactId: string,
  label: string,
  opts: {
    status?: JobRecoveryStatus;
    error?: string | null;
    detectedAt: Date;
    embedScope?: 'object' | 'entity';
    syncKind?: 'backfill' | 'incremental';
  },
): JobRecoveryItem {
  return {
    id: encodeRecoveryId({
      kind,
      artifactKind,
      artifactId,
      ...(opts.embedScope ? { embedScope: opts.embedScope } : {}),
      ...(opts.syncKind ? { syncKind: opts.syncKind } : {}),
    }),
    kind,
    artifactKind,
    artifactId,
    label: `${KIND_LABELS[kind]} · ${label}`,
    status: opts.status ?? 'failed',
    error: opts.error ?? null,
    retryable: true,
    detectedAt: opts.detectedAt,
    ...(opts.syncKind ? { syncKind: opts.syncKind } : {}),
  };
}

function encodeRecoveryId(input: EncodedRecoveryId): string {
  return Buffer.from(JSON.stringify(input), 'utf8').toString('base64url');
}

function decodeRecoveryId(id: string): EncodedRecoveryId {
  const parsed = JSON.parse(
    Buffer.from(id, 'base64url').toString('utf8'),
  ) as Partial<EncodedRecoveryId>;
  if (
    !isJobRecoveryKind(parsed.kind) ||
    !isArtifactKind(parsed.artifactKind) ||
    typeof parsed.artifactId !== 'string'
  ) {
    throw new Error('invalid_recovery_id');
  }
  return {
    kind: parsed.kind,
    artifactKind: parsed.artifactKind,
    artifactId: parsed.artifactId,
    ...(parsed.embedScope === 'object' || parsed.embedScope === 'entity'
      ? { embedScope: parsed.embedScope }
      : {}),
    ...(parsed.syncKind === 'backfill' || parsed.syncKind === 'incremental'
      ? { syncKind: parsed.syncKind }
      : {}),
  };
}

function isArtifactKind(v: unknown): v is JobRecoveryArtifactKind {
  return (
    v === 'raw_event' ||
    v === 'fact' ||
    v === 'object' ||
    v === 'document_version' ||
    v === 'document_chunk' ||
    v === 'meeting' ||
    v === 'integration' ||
    v === 'calendar_event'
  );
}

function dedupe(items: JobRecoveryItem[]): JobRecoveryItem[] {
  const byKey = new Map<string, JobRecoveryItem>();
  for (const item of items) {
    const key = dismissalKey(item.kind, item.artifactKind, item.artifactId);
    const existing = byKey.get(key);
    if (!existing || shouldReplaceDedupedItem(existing, item)) byKey.set(key, item);
  }
  return [...byKey.values()];
}

function shouldReplaceDedupedItem(existing: JobRecoveryItem, candidate: JobRecoveryItem): boolean {
  const existingSyncKind = syncKindFromItem(existing);
  const candidateSyncKind = syncKindFromItem(candidate);
  if (candidateSyncKind && !existingSyncKind) return true;
  if (existingSyncKind && !candidateSyncKind) return false;
  return candidate.detectedAt > existing.detectedAt;
}

function syncKindFromItem(item: JobRecoveryItem): 'backfill' | 'incremental' | null {
  if (item.kind !== 'integration_sync') return null;
  const parsed = decodeRecoveryId(item.id);
  return parsed.syncKind ?? null;
}

function dismissalKey(
  kind: JobRecoveryKind,
  artifactKind: JobRecoveryArtifactKind,
  artifactId: string,
): string {
  return `${kind}:${artifactKind}:${artifactId}`;
}

function visibleRawEvent(userId: string) {
  return rawEventVisibleToUser(userId);
}

function visibleMeeting(userId: string) {
  return or(
    eq(meetings.defaultVisibility, 'team'),
    and(eq(meetings.defaultVisibility, 'private'), eq(meetings.createdByUserId, userId)),
    and(
      eq(meetings.defaultVisibility, 'specific_users'),
      sql`${userId}::uuid = ANY(${meetings.visibilityUserIds})`,
    ),
  );
}

function visibleCalendar(userId: string) {
  return or(
    eq(calendarEvents.visibility, 'team'),
    and(eq(calendarEvents.visibility, 'private'), eq(calendarEvents.createdByUserId, userId)),
    and(
      eq(calendarEvents.visibility, 'specific_users'),
      sql`${userId}::uuid = ANY(${calendarEvents.visibilityUserIds})`,
    ),
  );
}

function activeRawEvent() {
  return sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`;
}

function notBillingEnrichmentDeferred() {
  return sql`COALESCE(${rawEvents.sourceMetadata} ->> 'billing_enrichment_deferred', '') <> 'true'`;
}

async function assertRawEventEnrichmentAdmitted(
  db: Db,
  teamId: string,
  rawEventId: string,
): Promise<void> {
  const rows = await db
    .select({ sourceMetadata: rawEvents.sourceMetadata })
    .from(rawEvents)
    .where(and(eq(rawEvents.teamId, teamId), eq(rawEvents.id, rawEventId)))
    .limit(1);
  if (metadataFlagIsTrue(objectMeta(rows[0]?.sourceMetadata), 'billing_enrichment_deferred')) {
    throw new Error('not_retryable');
  }
}

async function visibleRawEventLabelsByIds(
  db: Db,
  teamId: string,
  userId: string,
  ids: string[],
  requireTeamVisibility: boolean,
): Promise<Map<string, string>> {
  const uniqueIds = uniqueStrings(ids);
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: rawEvents.id,
      source: rawEvents.source,
      occurredAt: rawEvents.occurredAt,
      visibility: rawEvents.visibility,
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        inArray(rawEvents.id, uniqueIds),
        activeRawEvent(),
        requireTeamVisibility ? eq(rawEvents.visibility, 'team') : visibleRawEvent(userId),
      ),
    );
  return new Map(rows.map((row) => [row.id, rawEventLabel(row)]));
}

async function visibleRawEventLabelById(
  db: Db,
  teamId: string,
  userId: string,
  id: string,
  requireTeamVisibility: boolean,
): Promise<string | null> {
  const rows = await db
    .select({
      id: rawEvents.id,
      source: rawEvents.source,
      occurredAt: rawEvents.occurredAt,
      visibility: rawEvents.visibility,
    })
    .from(rawEvents)
    .where(
      and(
        eq(rawEvents.teamId, teamId),
        eq(rawEvents.id, id),
        activeRawEvent(),
        requireTeamVisibility ? eq(rawEvents.visibility, 'team') : visibleRawEvent(userId),
      ),
    )
    .limit(1);
  return rows[0] ? rawEventLabel(rows[0]) : null;
}

async function visibleFactLabelsByIds(
  db: Db,
  teamId: string,
  userId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const uniqueIds = uniqueStrings(ids);
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({ id: facts.id, statement: facts.statement })
    .from(facts)
    .innerJoin(rawEvents, eq(rawEvents.id, facts.rawEventId))
    .where(
      and(
        eq(facts.teamId, teamId),
        inArray(facts.id, uniqueIds),
        visibleRawEvent(userId),
        eq(rawEvents.visibility, 'team'),
      ),
    );
  return new Map(rows.map((row) => [row.id, `Fact: ${row.statement}`]));
}

async function visibleObjectLabelsByIds(
  db: Db,
  teamId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const uniqueIds = uniqueStrings(ids);
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({ id: entities.id, name: entities.canonicalName })
    .from(entities)
    .where(
      and(
        eq(entities.teamId, teamId),
        inArray(entities.id, uniqueIds),
        isNull(entities.mergedIntoId),
      ),
    );
  return new Map(rows.map((row) => [row.id, `Object: ${row.name}`]));
}

async function visibleDocumentChunkLabelsByIds(
  db: Db,
  teamId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const uniqueIds = uniqueStrings(ids);
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({
      id: documentChunks.id,
      name: documents.name,
      chunkIndex: documentChunks.chunkIndex,
    })
    .from(documentChunks)
    .innerJoin(documents, eq(documents.id, documentChunks.documentId))
    .where(
      and(
        eq(documentChunks.teamId, teamId),
        inArray(documentChunks.id, uniqueIds),
        eq(documents.visibility, 'team'),
        isNull(documents.deletedAt),
      ),
    );
  return new Map(rows.map((row) => [row.id, `${row.name} chunk ${String(row.chunkIndex + 1)}`]));
}

async function visibleDocumentChunkLabelById(
  db: Db,
  teamId: string,
  id: string,
): Promise<string | null> {
  const rows = await db
    .select({ name: documents.name, chunkIndex: documentChunks.chunkIndex })
    .from(documentChunks)
    .innerJoin(documents, eq(documents.id, documentChunks.documentId))
    .where(
      and(
        eq(documentChunks.teamId, teamId),
        eq(documentChunks.id, id),
        eq(documents.visibility, 'team'),
        isNull(documents.deletedAt),
      ),
    )
    .limit(1);
  const row = rows[0];
  return row ? `${row.name} chunk ${String(row.chunkIndex + 1)}` : null;
}

async function visibleMeetingLabelsByIds(
  db: Db,
  teamId: string,
  userId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const uniqueIds = uniqueStrings(ids);
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({ id: meetings.id, title: meetings.title, platform: meetings.platform })
    .from(meetings)
    .where(
      and(eq(meetings.teamId, teamId), inArray(meetings.id, uniqueIds), visibleMeeting(userId)),
    );
  return new Map(rows.map((row) => [row.id, row.title ?? `${row.platform} meeting`]));
}

async function visibleMeetingById(
  db: Db,
  teamId: string,
  userId: string,
  id: string,
): Promise<string | null> {
  const rows = await db
    .select({ title: meetings.title, platform: meetings.platform })
    .from(meetings)
    .where(and(eq(meetings.teamId, teamId), eq(meetings.id, id), visibleMeeting(userId)))
    .limit(1);
  const row = rows[0];
  return row ? (row.title ?? `${row.platform} meeting`) : null;
}

async function visibleCalendarLabelsByIds(
  db: Db,
  teamId: string,
  userId: string,
  ids: string[],
  requireTeamVisibility: boolean,
): Promise<Map<string, string>> {
  const uniqueIds = uniqueStrings(ids);
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({ id: calendarEvents.id, title: calendarEvents.title })
    .from(calendarEvents)
    .where(
      and(
        eq(calendarEvents.teamId, teamId),
        inArray(calendarEvents.id, uniqueIds),
        isNull(calendarEvents.deletedAt),
        requireTeamVisibility ? eq(calendarEvents.visibility, 'team') : visibleCalendar(userId),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.title]));
}

async function visibleCalendarLabelById(
  db: Db,
  teamId: string,
  userId: string,
  id: string,
  requireTeamVisibility: boolean,
): Promise<string | null> {
  const rows = await db
    .select({ title: calendarEvents.title })
    .from(calendarEvents)
    .where(
      and(
        eq(calendarEvents.teamId, teamId),
        eq(calendarEvents.id, id),
        isNull(calendarEvents.deletedAt),
        requireTeamVisibility ? eq(calendarEvents.visibility, 'team') : visibleCalendar(userId),
      ),
    )
    .limit(1);
  return rows[0]?.title ?? null;
}

async function integrationLabelsByIds(
  db: Db,
  teamId: string,
  ids: string[],
): Promise<Map<string, string>> {
  const uniqueIds = uniqueStrings(ids);
  if (uniqueIds.length === 0) return new Map();
  const rows = await db
    .select({ id: integrations.id, displayName: integrations.displayName })
    .from(integrations)
    .where(
      and(
        eq(integrations.teamId, teamId),
        ne(integrations.provider, 'mcp'),
        inArray(integrations.id, uniqueIds),
      ),
    );
  return new Map(rows.map((row) => [row.id, row.displayName]));
}

async function failedJobs(getQueue: () => FailedQueueLike): Promise<FailedJob[]> {
  const q = getQueue();
  const jobs = await q.getJobs(['failed'], 0, LIMIT);
  return jobs
    .map((job) => objectMeta(job))
    .map((job) => ({
      data: job.data,
      failedReason: typeof job.failedReason === 'string' ? job.failedReason : undefined,
      finishedOn: typeof job.finishedOn === 'number' ? job.finishedOn : undefined,
    }));
}

async function completedJobRecoveryTimes(
  getQueue: () => FailedQueueLike,
  teamId: string,
  recoveryIdForData: (data: Record<string, unknown>) => string | null,
): Promise<Map<string, Date>> {
  const q = getQueue();
  const jobs = await q.getJobs(['completed'], 0, LIMIT);
  const completedAtByRecoveryId = new Map<string, Date>();
  for (const raw of jobs) {
    const job = objectMeta(raw);
    if (typeof job.failedReason === 'string') continue;
    const finishedOn = typeof job.finishedOn === 'number' ? job.finishedOn : null;
    if (!finishedOn) continue;
    const data = objectMeta(job.data);
    if (data.teamId !== teamId) continue;
    const recoveryId = recoveryIdForData(data);
    if (!recoveryId) continue;
    const completedAt = new Date(finishedOn);
    const existing = completedAtByRecoveryId.get(recoveryId);
    if (!existing || completedAt > existing) {
      completedAtByRecoveryId.set(recoveryId, completedAt);
    }
  }
  return completedAtByRecoveryId;
}

interface FailedJob {
  data: unknown;
  failedReason: string | undefined;
  finishedOn: number | undefined;
}

function rawEventLabel(row: { source: string; occurredAt: Date }): string {
  return `${row.source} event from ${row.occurredAt.toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short' })}`;
}

function objectMeta(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function metadataFlagIsTrue(meta: Record<string, unknown>, key: string): boolean {
  const value = meta[key];
  return value === true || value === 'true';
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values)];
}

function boundedInteger(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

function textValue(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}

function dateValue(v: unknown): Date | null {
  if (typeof v !== 'string') return null;
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? null : d;
}
