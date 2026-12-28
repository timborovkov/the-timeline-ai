import { auditLog, teamExports, type Db } from '@timeline/db';
import {
  type BuildTeamExportArchiveInput,
  type BuildTeamExportArchiveResult,
  buildTeamExportArchive,
  buildTeamExportObjectKey,
  childLogger,
  deleteObject,
  getAttachmentsBucket,
  getAudioBucket,
  getDocumentsBucket,
  getExportsBucket,
  getS3Client,
  getS3PresignClient,
  getSignedGetObjectUrl,
  putObjectStream,
  queue,
} from '@timeline/shared';
import { activeWorkspaceCondition } from '@timeline/shared/platform-admin/runtime';
import type { Worker } from 'bullmq';
import { and, asc, eq, inArray, isNotNull, lt } from 'drizzle-orm';

import { startQueueWorker } from '#src/job-runner.js';

const log = childLogger('worker:team-export');

interface TeamExportWorkerDeps {
  db: Db;
  io?: TeamExportWorkerIO;
}

export interface TeamExportWorkerIO {
  buildArchive: (input: BuildTeamExportArchiveInput) => Promise<BuildTeamExportArchiveResult>;
  putArchive: (input: {
    bucket: string;
    key: string;
    body: AsyncIterable<Uint8Array>;
    contentType: string;
  }) => Promise<void>;
  deleteArchive: (input: { bucket: string; key: string }) => Promise<void>;
  getBuckets: () => { attachments: string; audio: string; documents: string; exports: string };
  signFileUrl: (input: { bucket: string; key: string; ttlSec: number }) => Promise<string>;
}

function defaultTeamExportIO(): TeamExportWorkerIO {
  return {
    buildArchive: buildTeamExportArchive,
    async putArchive(input) {
      await putObjectStream(getS3Client(), input);
    },
    async deleteArchive(input) {
      await deleteObject(getS3Client(), input.bucket, input.key);
    },
    getBuckets() {
      return {
        attachments: getAttachmentsBucket(),
        audio: getAudioBucket(),
        documents: getDocumentsBucket(),
        exports: getExportsBucket(),
      };
    },
    signFileUrl(input) {
      return getSignedGetObjectUrl(getS3PresignClient(), input.bucket, input.key, input.ttlSec);
    },
  };
}

export async function processTeamExportJob(
  deps: TeamExportWorkerDeps,
  data: queue.TeamExportJobData,
): Promise<void> {
  const io = deps.io ?? defaultTeamExportIO();
  const rows = await deps.db
    .select()
    .from(teamExports)
    .where(and(eq(teamExports.id, data.teamExportId), eq(teamExports.teamId, data.teamId)))
    .limit(1);
  const exportRow = rows[0];
  if (!exportRow || exportRow.status === 'ready' || exportRow.status === 'expired') return;

  await deps.db
    .update(teamExports)
    .set({ status: 'running', startedAt: new Date(), error: null })
    .where(eq(teamExports.id, data.teamExportId));

  const buckets = io.getBuckets();
  const objectKey = buildTeamExportObjectKey(data.teamId, data.teamExportId);
  let shouldDeleteArchive = false;
  try {
    shouldDeleteArchive = true;
    const built = await io.buildArchive({
      db: deps.db,
      teamExportId: data.teamExportId,
      teamId: data.teamId,
      requestedByUserId: data.requestedByUserId,
      buckets: {
        attachments: buckets.attachments,
        audio: buckets.audio,
        documents: buckets.documents,
      },
      signFileUrl: io.signFileUrl,
      async writeArchive(body) {
        await io.putArchive({
          bucket: buckets.exports,
          key: objectKey,
          body,
          contentType: 'application/zip',
        });
      },
    });

    const completedAt = new Date();
    const expiresAt = new Date(built.manifest.expires_at);
    await deps.db.transaction(async (tx) => {
      await tx
        .update(teamExports)
        .set({
          status: 'ready',
          objectKey,
          manifest: built.manifest,
          omissions: built.omissions,
          completedAt,
          expiresAt,
          error: null,
        })
        .where(eq(teamExports.id, data.teamExportId));
      await tx.insert(auditLog).values({
        teamId: data.teamId,
        actorUserId: data.requestedByUserId,
        action: 'team_export.file_urls_signed',
        targetType: 'team_export',
        targetId: data.teamExportId,
        metadata: {
          signed_file_count: built.signedFileCount,
          expires_at: built.manifest.expires_at,
        },
      });
      await tx.insert(auditLog).values({
        teamId: data.teamId,
        actorUserId: data.requestedByUserId,
        action: 'team_export.ready',
        targetType: 'team_export',
        targetId: data.teamExportId,
        metadata: {
          object_key: objectKey,
          archive_expires_at: expiresAt.toISOString(),
          omissions: built.omissions,
        },
      });
    });
    shouldDeleteArchive = false;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'unknown export error';
    log.error({ err, teamExportId: data.teamExportId }, 'team export failed');
    if (shouldDeleteArchive) {
      try {
        await io.deleteArchive({ bucket: buckets.exports, key: objectKey });
      } catch (deleteErr) {
        log.error(
          { err: deleteErr, teamExportId: data.teamExportId, objectKey },
          'failed to delete partial team export archive',
        );
      }
    }
    await deps.db
      .update(teamExports)
      .set({ status: 'failed', error: message.slice(0, 1000), completedAt: new Date() })
      .where(eq(teamExports.id, data.teamExportId));
    throw err;
  }
}

const EXPIRED_EXPORTS_PER_SWEEP = 500;

/**
 * Deletes the archive of each expired export, and nothing else: a row must be
 * past its expiry and hold exactly the key this worker gave that export. The key
 * stays on the row until storage confirms, so a failed delete is retried.
 */
export async function deleteExpiredTeamExportArchives(
  deps: TeamExportWorkerDeps,
  now = new Date(),
): Promise<number> {
  const io = deps.io ?? defaultTeamExportIO();
  const expired = and(
    inArray(teamExports.status, ['ready', 'expired']),
    lt(teamExports.expiresAt, now),
    isNotNull(teamExports.objectKey),
    activeWorkspaceCondition(teamExports.teamId),
  );
  const rows = await deps.db
    .select({
      id: teamExports.id,
      teamId: teamExports.teamId,
      objectKey: teamExports.objectKey,
    })
    .from(teamExports)
    .where(expired)
    .orderBy(asc(teamExports.expiresAt))
    .limit(EXPIRED_EXPORTS_PER_SWEEP);

  let deleted = 0;
  let failed = 0;
  for (const row of rows) {
    const key = buildTeamExportObjectKey(row.teamId, row.id);
    if (row.objectKey !== key) {
      log.error({ teamExportId: row.id }, 'expired team export holds an unexpected key; skipped');
      continue;
    }
    try {
      // Close downloads before the object goes away.
      await deps.db
        .update(teamExports)
        .set({ status: 'expired' })
        .where(and(eq(teamExports.id, row.id), expired));
      await io.deleteArchive({ bucket: io.getBuckets().exports, key });
      await deps.db
        .update(teamExports)
        .set({ objectKey: null })
        .where(and(eq(teamExports.id, row.id), eq(teamExports.status, 'expired')));
      deleted += 1;
    } catch (err) {
      failed += 1;
      log.error({ err, teamExportId: row.id }, 'failed to delete expired team export archive');
    }
  }
  if (failed > 0)
    throw new Error(`${String(failed)} expired team export archives could not be deleted`);
  return deleted;
}

export function startTeamExportWorker(deps: TeamExportWorkerDeps): Worker<queue.TeamExportJobData> {
  return startQueueWorker<queue.TeamExportJobData, unknown>({
    queue: queue.QUEUE_NAMES.teamExport,
    db: deps.db,
    concurrency: 1,
    process: (job) => processTeamExportJob(deps, job.data),
  });
}
