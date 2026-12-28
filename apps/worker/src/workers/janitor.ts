import {
  type Db,
  documentVersions,
  entities,
  meetings,
  boardQualificationRequests,
  mcpOutboundOAuthGrants,
  taskCategoryProjectInvalidations,
  userPins,
} from '@timeline/db';
import type { DocumentProcessingStatus } from '@timeline/db/contracts/document-kinds';
import { childLogger, llm, queue } from '@timeline/shared';
import { pruneAgentCredentials } from '@timeline/shared/agent-provisioning';
import {
  createCostBearingPauseReader,
  runBillingMaintenanceTick,
  teamCostBearingPaused,
  type CostBearingPauseReader,
} from '@timeline/shared/billing';
import { pruneDiagnosticReports } from '@timeline/shared/diagnostics/operator';
import { flushDeferredEmailEnrichment } from '@timeline/shared/email';
import { pruneEvaluationTraces } from '@timeline/shared/evaluation-tracing/runtime';
import { NIL_UUID } from '@timeline/shared/identifiers';
import {
  flushDeferredAcceptedSourceEnrichment,
  flushDeferredAudioTranscription,
} from '@timeline/shared/integrations';
import { RECOVERY_STALE_AFTER_MS } from '@timeline/shared/job-recovery/policy';
import { MCP_TEAM_ACTOR_USER_ID } from '@timeline/shared/mcp-server';
import { prunePlatformAdminRecords } from '@timeline/shared/platform-admin/retention';
import {
  activeWorkspaceCondition,
  isInactiveWorkspaceError,
} from '@timeline/shared/platform-admin/runtime';
import { listTeamsWithInterruptedTaskCreateAcceptances } from '@timeline/shared/suggestions';
import { withTeam } from '@timeline/shared/team-scope';
import {
  expireTimelineMomentHeadlineRequests,
  listTeamsWithHeadlineRequestsBefore,
} from '@timeline/shared/timeline-moments/headlines';
import type { Job, Worker } from 'bullmq';
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';

import { sweepOrphanDriveTransientExtracts } from '#src/integrations/drive-extract-runtime.js';
import { startQueueWorker } from '#src/job-runner.js';
import { captureWorkerException } from '#src/monitoring.js';
import { deleteExpiredTeamExportArchives } from '#src/workers/teamExport.js';

// Keyset paging by id keeps memory bounded on a backlog that hasn't been
// swept in a while. UUIDs sort lexicographically — total + stable, which
// is all keyset needs.
const PAGE_SIZE = 500;
// Per-tick work cap. Each candidate can require a Redis write (not a single
// SQL upsert like overdue's notification insert), so we cap lower than overdue.
// A cap hit just rolls to the next tick — workers are idempotent.
const MAX_REQUEUES_PER_KIND = 5_000;

const PENDING_TASK_CATEGORY_MIN_AGE_MS = 5 * 60 * 1000;
// A request that waited this long on paused usage is given up, so a workspace
// that never resumes does not keep its backlog forever.
const PAUSED_TASK_CATEGORY_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
// The same bound for other derived work that can be asked for again: board
// suggestions and moment headlines. Captured sources are never given up.
const PAUSED_DERIVED_WORK_MAX_AGE_MS = PAUSED_TASK_CATEGORY_MAX_AGE_MS;

const log = childLogger('worker:janitor');

interface JanitorDeps {
  db: Db;
  // Injectable for tests so we can assert what got re-enqueued without
  // touching Redis. Production binds these to the real queue helpers.
  enqueueDocumentExtractJob?: (data: queue.DocumentExtractJobData) => Promise<void>;
  enqueueMeetingFinalizeJob?: (data: queue.MeetingFinalizeJobData) => Promise<void>;
  enqueueTaskCategoryJob?: (data: queue.TaskCategoryJobData) => Promise<unknown>;
  taskCategoryAttemptLimit?: number;
  sweepOrphanDriveTransientExtracts?: (input: {
    db: Db;
    now?: Date;
    limit?: number;
  }) => Promise<number>;
}

export interface JanitorTickResult {
  documentVersionsRequeued: number;
  meetingsRequeued: number;
  taskCategoriesRequeued: number;
  taskCategoryFanoutsRequeued: number;
  taskAcceptancesRecovered: number;
  timelineMomentPinsDeleted: number;
  mcpOAuthAuthorizationCodesDeleted: number;
  mcpOAuthTokensDeleted: number;
  mcpOAuthGrantsDeleted: number;
  driveTransientExtractsCleared: number;
}

/**
 * Single janitor tick. Walks recovery tables in bounded pages and re-enqueues
 * work that is still pending past a sanity threshold.
 *
 * Why this exists: `finalizeDocumentVersionAction` (apps/web) commits the
 * DB row at `pending`, then `enqueueDocumentExtractJob` writes to Redis as
 * a separate step. If the Redis call throws after the DB commit, the row
 * is stuck — no scan, no retry. Same shape on the meeting finalize path.
 *
 * The downstream workers are already idempotent: they take an advisory
 * lock on the row id and re-check status under the lock before doing work,
 * so a duplicate enqueue is a cheap no-op. That lets us re-enqueue freely
 * without coordinating with whatever job may already be in Redis.
 */
export async function processJanitorTick(deps: JanitorDeps): Promise<JanitorTickResult> {
  const enqueueDoc = deps.enqueueDocumentExtractJob ?? queue.enqueueDocumentExtractJob;
  const enqueueMeeting = deps.enqueueMeetingFinalizeJob ?? queue.enqueueMeetingFinalizeJob;
  const enqueueTaskCategory = deps.enqueueTaskCategoryJob ?? queue.enqueueTaskCategoryJob;

  const usage = createCostBearingPauseReader(deps.db);
  const documentVersionsRequeued = await sweepDocumentVersions(deps.db, enqueueDoc);
  const meetingsRequeued = await sweepMeetings(deps.db, enqueueMeeting, usage);
  const taskCategoriesRequeued = await sweepTaskCategories(
    deps.db,
    enqueueTaskCategory,
    deps.taskCategoryAttemptLimit ?? MAX_REQUEUES_PER_KIND,
  );
  const taskCategoryFanoutsRequeued = await sweepTaskCategoryProjectInvalidations(
    deps.db,
    enqueueTaskCategory,
  );
  await expirePausedDerivedWork(deps.db, usage);
  const taskAcceptancesRecovered = await sweepInterruptedTaskAcceptances(deps.db);
  const timelineMomentPinsDeleted = await sweepDeletedTimelineMomentPins(deps.db);
  const mcpOAuthDeleted = await sweepExpiredMcpOAuthCredentials(deps.db);
  const sweepDriveExtracts =
    deps.sweepOrphanDriveTransientExtracts ?? sweepOrphanDriveTransientExtracts;
  const driveTransientExtractsCleared = await sweepDriveExtracts({
    db: deps.db,
    limit: PAGE_SIZE,
  });

  return {
    documentVersionsRequeued,
    meetingsRequeued,
    taskCategoriesRequeued,
    taskCategoryFanoutsRequeued,
    taskAcceptancesRecovered,
    timelineMomentPinsDeleted,
    mcpOAuthAuthorizationCodesDeleted: mcpOAuthDeleted.authorizationCodesDeleted,
    mcpOAuthTokensDeleted: mcpOAuthDeleted.tokensDeleted,
    mcpOAuthGrantsDeleted: mcpOAuthDeleted.grantsDeleted,
    driveTransientExtractsCleared,
  };
}

export function janitorTickIsIdle(result: JanitorTickResult): boolean {
  return Object.values(result).every((count) => count === 0);
}

async function sweepExpiredMcpOAuthCredentials(db: Db) {
  const teamsWithGrants = await db
    .select({ teamId: mcpOutboundOAuthGrants.teamId })
    .from(mcpOutboundOAuthGrants)
    .groupBy(mcpOutboundOAuthGrants.teamId)
    .orderBy(asc(mcpOutboundOAuthGrants.teamId));
  const total = {
    authorizationCodesDeleted: 0,
    tokensDeleted: 0,
    grantsDeleted: 0,
  };
  for (const row of teamsWithGrants) {
    const result = await withTeam(db, row.teamId, MCP_TEAM_ACTOR_USER_ID, {
      skipMembershipCheck: true,
    }).mcpOAuth.pruneExpiredCredentials();
    total.authorizationCodesDeleted += result.authorizationCodesDeleted;
    total.tokensDeleted += result.tokensDeleted;
    total.grantsDeleted += result.grantsDeleted;
  }
  return total;
}

async function sweepInterruptedTaskAcceptances(db: Db): Promise<number> {
  let recovered = 0;
  for (const teamId of await listTeamsWithInterruptedTaskCreateAcceptances(db)) {
    const scope = withTeam(db, teamId, MCP_TEAM_ACTOR_USER_ID, { skipMembershipCheck: true });
    try {
      recovered += await scope.suggestions.recoverInterruptedTaskCreateAcceptances();
    } catch (error) {
      if (!isInactiveWorkspaceError(error)) throw error;
    }
  }
  return recovered;
}

async function sweepDeletedTimelineMomentPins(db: Db): Promise<number> {
  const teamsWithPins = await db
    .select({ teamId: userPins.teamId })
    .from(userPins)
    .where(
      and(eq(userPins.targetKind, 'timeline_moment'), activeWorkspaceCondition(userPins.teamId)),
    )
    .groupBy(userPins.teamId)
    .orderBy(asc(userPins.teamId));
  let deleted = 0;
  for (const row of teamsWithPins) {
    const scope = withTeam(db, row.teamId, MCP_TEAM_ACTOR_USER_ID, {
      skipMembershipCheck: true,
    });
    try {
      deleted += await scope.pins.pruneDeletedTimelineMomentPins(PAGE_SIZE);
    } catch (error) {
      if (!isInactiveWorkspaceError(error)) throw error;
    }
  }
  return deleted;
}

async function sweepTaskCategoryProjectInvalidations(
  db: Db,
  enqueue: (data: queue.TaskCategoryJobData) => Promise<unknown>,
): Promise<number> {
  const rows = await db
    .select()
    .from(taskCategoryProjectInvalidations)
    .where(activeWorkspaceCondition(taskCategoryProjectInvalidations.teamId))
    .orderBy(
      asc(taskCategoryProjectInvalidations.createdAt),
      asc(taskCategoryProjectInvalidations.id),
    )
    .limit(MAX_REQUEUES_PER_KIND);
  let total = 0;
  for (const row of rows) {
    try {
      await enqueue({
        kind: 'project_fanout',
        teamId: row.teamId,
        projectId: row.projectId,
        projectVersion: row.projectVersion,
        afterTaskId: row.afterTaskId,
      });
      total += 1;
    } catch (err: unknown) {
      log.warn(
        { err, projectId: row.projectId },
        'janitor: failed to re-enqueue task category project fanout',
      );
      captureWorkerException(err, {
        component: 'worker_handoff',
        queueName: queue.QUEUE_NAMES.taskCategory,
        operation: 'janitor_reenqueue_task_category_project_fanout',
      });
    }
  }
  return total;
}

async function sweepTaskCategories(
  db: Db,
  enqueue: (data: queue.TaskCategoryJobData) => Promise<unknown>,
  attemptLimit: number,
): Promise<number> {
  const pendingTasks = alias(entities, 'pending_tasks');
  // Billing refuses these jobs outright and leaves the task pending, so
  // re-queueing them every tick only repeats the refusal. They wait here and
  // are picked up on the first tick after usage resumes.
  const pausedByTeam = new Map<string, boolean>();
  const pausedTeamIds = () => [...pausedByTeam].filter(([, paused]) => paused).map(([id]) => id);
  const isPaused = async (teamId: string): Promise<boolean> => {
    let teamPaused = pausedByTeam.get(teamId);
    if (teamPaused === undefined) {
      try {
        teamPaused = await teamCostBearingPaused(db, teamId);
      } catch (err: unknown) {
        // An unreadable billing state must not strand the task; the job is still gated.
        log.warn({ err, teamId }, 'janitor: could not read billing state');
        teamPaused = false;
      }
      pausedByTeam.set(teamId, teamPaused);
    }
    return teamPaused;
  };
  let cursor: string | null = null;
  // Redis outages must not turn this bounded sweep into a full-backlog scan.
  let attempts = 0;
  let total = 0;
  while (attempts < attemptLimit) {
    const paused = pausedTeamIds();
    const rows = await db
      .select({
        id: pendingTasks.id,
        teamId: pendingTasks.teamId,
        inputHash: pendingTasks.taskCategoryRequestedInputHash,
      })
      .from(pendingTasks)
      .where(
        and(
          activeWorkspaceCondition(pendingTasks.teamId),
          eq(pendingTasks.type, 'task'),
          eq(pendingTasks.taskCategoryMode, 'automatic'),
          eq(pendingTasks.taskCategoryStatus, 'pending'),
          isNotNull(pendingTasks.taskCategoryRequestedInputHash),
          isNull(pendingTasks.archivedAt),
          isNull(pendingTasks.mergedIntoId),
          sql`${pendingTasks.taskCategoryUpdatedAt} < now() - make_interval(secs => ${PENDING_TASK_CATEGORY_MIN_AGE_MS / 1000})`,
          paused.length > 0 ? notInArray(pendingTasks.teamId, paused) : undefined,
          cursor ? gt(pendingTasks.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(pendingTasks.id))
      .limit(PAGE_SIZE);
    if (rows.length === 0) break;
    cursor = rows[rows.length - 1]?.id ?? null;
    for (const row of rows) {
      if (attempts >= attemptLimit || !row.inputHash) break;
      if (await isPaused(row.teamId)) continue;
      attempts += 1;
      try {
        await enqueue({
          teamId: row.teamId,
          taskId: row.id,
          inputHash: row.inputHash,
          trigger: 'retry',
        });
        total += 1;
      } catch (err: unknown) {
        log.warn({ err, taskId: row.id }, 'janitor: failed to re-enqueue task category');
        captureWorkerException(err, {
          component: 'worker_handoff',
          queueName: queue.QUEUE_NAMES.taskCategory,
          operation: 'janitor_reenqueue_task_category',
        });
      }
    }
    if (rows.length < PAGE_SIZE) break;
  }
  // Looked up on its own so a sweep that stops at its cap still reaches them.
  const overdue = await db
    .selectDistinct({ teamId: entities.teamId })
    .from(entities)
    .where(and(activeWorkspaceCondition(entities.teamId), overduePausedTaskCategory));
  for (const { teamId } of overdue) {
    if (await isPaused(teamId)) await expirePausedTaskCategories(db, teamId);
  }
  return total;
}

const overduePausedTaskCategory = and(
  eq(entities.type, 'task'),
  eq(entities.taskCategoryMode, 'automatic'),
  eq(entities.taskCategoryStatus, 'pending'),
  isNotNull(entities.taskCategoryRequestedInputHash),
  isNull(entities.archivedAt),
  isNull(entities.mergedIntoId),
  sql`${entities.taskCategoryUpdatedAt} < now() - make_interval(secs => ${PAUSED_TASK_CATEGORY_MAX_AGE_MS / 1000})`,
);

async function expirePausedTaskCategories(db: Db, teamId: string): Promise<void> {
  const rows = await db
    .select({ id: entities.id, inputHash: entities.taskCategoryRequestedInputHash })
    .from(entities)
    .where(and(eq(entities.teamId, teamId), overduePausedTaskCategory))
    .orderBy(asc(entities.id))
    .limit(PAGE_SIZE);
  if (rows.length === 0) return;
  const scope = withTeam(db, teamId, NIL_UUID, { skipMembershipCheck: true });
  try {
    for (const row of rows) {
      if (!row.inputHash) continue;
      await scope.objects.failTaskCategoryClassification({
        taskId: row.id,
        inputHash: row.inputHash,
        model: llm.TIMELINE_MODELS.taskCategorization.id,
        failureCode: 'usage_paused',
        latencyMs: 0,
      });
    }
    log.info({ teamId, count: rows.length }, 'janitor: gave up task categories paused too long');
  } catch (err: unknown) {
    if (!isInactiveWorkspaceError(err)) throw err;
  }
}

async function sweepDocumentVersions(
  db: Db,
  enqueue: (data: queue.DocumentExtractJobData) => Promise<void>,
): Promise<number> {
  let cursor: string | null = null;
  let total = 0;

  while (total < MAX_REQUEUES_PER_KIND) {
    // Two stuck-state predicates OR'd:
    //  - pending older than 5min  → enqueue almost certainly dropped
    //  - extracting older than 30min → worker died mid-job; lock is gone
    // `byteSize IS NOT NULL` filters out abandoned pre-finalize rows
    // (rows allocated by requestDocumentUploadAction whose user never
    // PUT bytes). Those have no object to extract; re-enqueuing them
    // would just stamp 'failed' on the RustFS HEAD miss — wasted work.
    const rows: {
      id: string;
      teamId: string;
      status: DocumentProcessingStatus;
    }[] = await db
      .select({
        id: documentVersions.id,
        teamId: documentVersions.teamId,
        status: documentVersions.processingStatus,
      })
      .from(documentVersions)
      .where(
        and(
          activeWorkspaceCondition(documentVersions.teamId),
          isNotNull(documentVersions.byteSize),
          or(
            and(
              eq(documentVersions.processingStatus, 'pending'),
              sql`${documentVersions.createdAt} < now() - make_interval(secs => ${RECOVERY_STALE_AFTER_MS.documentPending / 1000})`,
            ),
            and(
              eq(documentVersions.processingStatus, 'extracting'),
              sql`${documentVersions.createdAt} < now() - make_interval(secs => ${RECOVERY_STALE_AFTER_MS.documentExtracting / 1000})`,
            ),
          ),
          cursor ? gt(documentVersions.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(documentVersions.id))
      .limit(PAGE_SIZE);

    if (rows.length === 0) break;
    cursor = rows[rows.length - 1]?.id ?? null;

    // Stuck `extracting` rows need a CAS flip back to `pending` BEFORE the
    // re-enqueue, otherwise the worker's under-lock status re-check sees
    // status='extracting' and bails as `already_processed`
    // (documentExtract.ts:196). The `WHERE status='extracting'` guard on
    // the UPDATE is the CAS: if a worker legitimately just finished
    // (status now 'chunked' or 'failed'), the UPDATE skips that row and
    // the subsequent enqueue is a cheap no-op via the same gate.
    const extractingIds = rows.filter((r) => r.status === 'extracting').map((r) => r.id);
    if (extractingIds.length > 0) {
      await db
        .update(documentVersions)
        .set({ processingStatus: 'pending', processingError: null })
        .where(
          and(
            activeWorkspaceCondition(documentVersions.teamId),
            inArray(documentVersions.id, extractingIds),
            eq(documentVersions.processingStatus, 'extracting'),
          ),
        );
    }

    for (const r of rows) {
      if (total >= MAX_REQUEUES_PER_KIND) break;
      try {
        await enqueue({ documentVersionId: r.id, teamId: r.teamId });
        total += 1;
      } catch (err: unknown) {
        // Don't let one bad enqueue abort the whole sweep — the next tick
        // will pick up whatever this one missed. Log and keep going.
        log.warn(
          { err, documentVersionId: r.id },
          'janitor: failed to re-enqueue document extract',
        );
        captureWorkerException(err, {
          component: 'worker_handoff',
          queueName: queue.QUEUE_NAMES.documentExtract,
          operation: 'janitor_reenqueue_document_extract',
        });
      }
    }

    if (rows.length < PAGE_SIZE) break;
  }

  if (total >= MAX_REQUEUES_PER_KIND) {
    log.warn({ cap: MAX_REQUEUES_PER_KIND }, 'janitor: hit document_versions per-tick cap');
  }
  return total;
}

async function sweepMeetings(
  db: Db,
  enqueue: (data: queue.MeetingFinalizeJobData) => Promise<void>,
  usage: CostBearingPauseReader,
): Promise<number> {
  let cursor: string | null = null;
  let total = 0;

  while (total < MAX_REQUEUES_PER_KIND) {
    // Only `processing` is swept. `pending`/`joining`/`active` are driven
    // by the Recall webhook lifecycle; a janitor can't make a bot join a
    // call that didn't fire. `processing` means the finalize webhook
    // arrived and our worker either started and died, or never started.
    const paused = usage.pausedTeamIds();
    const rows: { id: string; teamId: string }[] = await db
      .select({ id: meetings.id, teamId: meetings.teamId })
      .from(meetings)
      .where(
        and(
          activeWorkspaceCondition(meetings.teamId),
          eq(meetings.status, 'processing'),
          sql`${meetings.updatedAt} < now() - make_interval(secs => ${RECOVERY_STALE_AFTER_MS.meetingProcessing / 1000})`,
          paused.length > 0 ? notInArray(meetings.teamId, paused) : undefined,
          cursor ? gt(meetings.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(meetings.id))
      .limit(PAGE_SIZE);

    if (rows.length === 0) break;
    cursor = rows[rows.length - 1]?.id ?? null;

    for (const r of rows) {
      if (total >= MAX_REQUEUES_PER_KIND) break;
      // The summary is refused while usage is paused and the meeting stays
      // `processing`, so it would be re-queued on every tick. It waits here
      // and is finalized on the first tick after usage returns. No new
      // meeting can be recorded meanwhile, so nothing piles up behind it.
      if (await usage.isPaused(r.teamId)) continue;
      try {
        await enqueue({ meetingId: r.id, teamId: r.teamId });
        total += 1;
      } catch (err: unknown) {
        log.warn({ err, meetingId: r.id }, 'janitor: failed to re-enqueue meeting finalize');
        captureWorkerException(err, {
          component: 'worker_handoff',
          queueName: queue.QUEUE_NAMES.meetingFinalize,
          operation: 'janitor_reenqueue_meeting_finalize',
        });
      }
    }

    if (rows.length < PAGE_SIZE) break;
  }

  if (total >= MAX_REQUEUES_PER_KIND) {
    log.warn({ cap: MAX_REQUEUES_PER_KIND }, 'janitor: hit meetings per-tick cap');
  }
  return total;
}

/**
 * Board suggestions and moment headlines wait while usage is paused. A
 * workspace that never resumes would keep them forever, so old ones are given
 * up: a board scan or new activity on the moment asks again.
 */
async function expirePausedDerivedWork(db: Db, usage: CostBearingPauseReader): Promise<void> {
  const before = new Date(Date.now() - PAUSED_DERIVED_WORK_MAX_AGE_MS);
  const expired = { boardRequests: 0, headlineRequests: 0 };
  const boardTeams = await db
    .selectDistinct({ teamId: boardQualificationRequests.teamId })
    .from(boardQualificationRequests)
    .where(
      and(
        lt(boardQualificationRequests.requestedAt, before),
        activeWorkspaceCondition(boardQualificationRequests.teamId),
      ),
    );
  for (const { teamId } of boardTeams) {
    if (!(await usage.isPaused(teamId))) continue;
    try {
      expired.boardRequests += await withTeam(db, teamId, NIL_UUID, {
        skipMembershipCheck: true,
      }).boardQualification.expireRequests(before);
    } catch (err: unknown) {
      if (!isInactiveWorkspaceError(err)) throw err;
    }
  }
  for (const teamId of await listTeamsWithHeadlineRequestsBefore(db, before)) {
    if (!(await usage.isPaused(teamId))) continue;
    expired.headlineRequests += await expireTimelineMomentHeadlineRequests(db, teamId, before);
  }
  if (expired.boardRequests > 0 || expired.headlineRequests > 0)
    log.info(expired, 'janitor: gave up derived work paused too long');
}

/** Steps are independent: one failing must not skip the others; the next tick retries it. */
async function runMaintenanceStep(step: string, run: () => Promise<unknown>): Promise<void> {
  try {
    await run();
  } catch (err: unknown) {
    log.error({ err, step }, 'janitor: maintenance step failed; next tick will retry');
    captureWorkerException(err, { component: 'janitor', operation: step });
  }
}

async function runJanitorJob(db: Db, job: Job<queue.JanitorJobData>) {
  const startedAt = Date.now();
  await runMaintenanceStep('agent_credential_retention', () => pruneAgentCredentials(db));
  await runMaintenanceStep('platform_record_retention', async () => {
    const retention = await prunePlatformAdminRecords(db);
    if (Object.values(retention).some((count) => count > 0))
      log.info(retention, 'janitor: platform record retention completed');
  });
  await runMaintenanceStep('diagnostic_report_retention', async () => {
    const deleted = await pruneDiagnosticReports(db);
    if (deleted > 0) log.info({ deleted }, 'janitor: expired diagnostic reports removed');
  });
  await runMaintenanceStep('expired_team_export_archives', async () => {
    const deleted = await deleteExpiredTeamExportArchives({ db });
    if (deleted > 0) log.info({ deleted }, 'janitor: expired team export archives deleted');
  });
  await runMaintenanceStep('evaluation_trace_cleanup', async () => {
    const cleanup = await pruneEvaluationTraces(db);
    if (cleanup.failed) log.error(cleanup, 'janitor: evaluation trace cleanup pending');
  });
  const result = await processJanitorTick({ db });
  await runMaintenanceStep('billing_maintenance', () => runBillingMaintenanceTick(db));
  await runMaintenanceStep('accepted_source_enrichment', () =>
    flushDeferredAcceptedSourceEnrichment(db),
  );
  await runMaintenanceStep('email_enrichment', () => flushDeferredEmailEnrichment(db));
  await runMaintenanceStep('audio_transcription', () => flushDeferredAudioTranscription(db));
  const durationMs = Date.now() - startedAt;
  if (janitorTickIsIdle(result)) {
    log.info({ jobId: job.id, durationMs }, 'janitor: nothing stuck');
  } else {
    log.info({ jobId: job.id, ...result, durationMs }, 'janitor: completed maintenance');
  }
  return { ...result, durationMs };
}

export function startJanitorWorker(deps: { db: Db }): Worker<queue.JanitorJobData> {
  return startQueueWorker({
    queue: queue.QUEUE_NAMES.janitor,
    db: deps.db,
    // Concurrent sweeps would only duplicate idempotent enqueues.
    concurrency: 1,
    process: (job: Job<queue.JanitorJobData>) => runJanitorJob(deps.db, job),
  });
}
