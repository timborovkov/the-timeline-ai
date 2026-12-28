import { createHash } from 'node:crypto';

import { type Db, documents as documentsTable, getDbClient } from '@timeline/db';
import {
  childLogger,
  getDocumentsBucket,
  getS3Client,
  integrations as integrationsLib,
  putObject,
  queue,
  withTeam,
} from '@timeline/shared';
import { NIL_UUID } from '@timeline/shared/identifiers';
import {
  DEFAULT_GITHUB_HISTORY_DAYS,
  githubHistoryCursorSchema,
  historyResource,
} from '@timeline/shared/integrations/github-history';
import {
  driveSyncIntentKind,
  driveTargetCompletesFeedRecovery,
} from '@timeline/shared/integrations/google-drive-scheduling';
import { assertActivePrincipal } from '@timeline/shared/platform-admin/runtime';
import {
  payloadDigestFromMetadata,
  sourcePayloadRefFromMetadata,
} from '@timeline/shared/reconciliation';
import type { Worker } from 'bullmq';
import { and, eq, sql } from 'drizzle-orm';

import { createDriveCaptureServices } from '#src/integrations/drive-capture-services.js';
import { startQueueWorker } from '#src/job-runner.js';
import { captureWorkerException } from '#src/monitoring.js';

// Phase 11 — Integration sync worker.
//
// Two job kinds:
//   - `backfill`: full walk of selected resources for one integration.
//     Enqueued from the settings UI or admin script.
//   - `incremental`: delta sync from the per-resource cursor. The 5-min
//     repeatable tick fans this out to every enabled integration via a
//     synthetic tick job (integrationId='__tick__').

const log = childLogger('worker:integration-sync');
type NativeSyncProvider = integrationsLib.NativeProviderId;
const HARVESTED_DOCUMENT_SOURCE_SNAPSHOT_VERSION = 'integration-document-source-snapshot-2026-07';
const BUSY_RETRY_DELAY_MS = 30_000;
const HEALTH_PAUSE_RETRY_DELAY_MS = 60_000;
const FAILED_RECOVERY_RETRY_MS = 5 * 60_000;

type TargetedIntegrationSyncJob = Extract<queue.IntegrationSyncJobData, { kind: 'targeted' }>;
interface ContinuationJob {
  data: TargetedIntegrationSyncJob;
  /** Absolute retry boundary; recalculated at handoff so retries never shorten it. */
  retryAt?: Date;
  /** Its continuation was atomically staged with this run's cursor checkpoint. */
  staged?: boolean;
  /** Lease that owns this durable Postgres-to-BullMQ handoff. */
  handoff?: Pick<integrationsLib.ClaimedIntegrationSyncContinuation, 'handoffId' | 'claimToken'>;
}

function delayUntil(retryAt: Date): number | undefined {
  const delayMs = retryAt.getTime() - Date.now();
  return delayMs > 0 ? delayMs : undefined;
}

function isProviderPaginationContinuation(
  target: TargetedIntegrationSyncJob | undefined,
): target is TargetedIntegrationSyncJob {
  return target?.reason === 'provider_pagination_continuation';
}

function isNotionWebhookTarget(target: { resourceType: string; surface?: string } | undefined) {
  return (
    (target?.resourceType === 'notion.changed_page' ||
      target?.resourceType === 'notion.data_source') &&
    target.surface?.startsWith('notion.webhook/') === true
  );
}

function isRetainedWebhookTarget(
  target: TargetedIntegrationSyncJob | undefined,
): target is TargetedIntegrationSyncJob {
  return driveSyncIntentKind(target) !== null || isNotionWebhookTarget(target);
}

function isMatchingContinuation(
  target: TargetedIntegrationSyncJob,
  continuation: integrationsLib.SyncContinuation,
): boolean {
  return (
    target.resourceType === continuation.resourceType &&
    target.externalId === continuation.externalId &&
    target.surface === continuation.surface
  );
}

function includeCurrentContinuationWhenMissing(
  continuations: integrationsLib.SyncContinuation[],
  target: TargetedIntegrationSyncJob | undefined,
): void {
  if (
    (isProviderPaginationContinuation(target) || isRetainedWebhookTarget(target)) &&
    !continuations.some((continuation) => isMatchingContinuation(target, continuation))
  ) {
    continuations.push({
      resourceType: target.resourceType,
      externalId: target.externalId,
      ...(target.surface ? { surface: target.surface } : {}),
    });
  }
}

function continuationJob(
  integration: Pick<integrationsLib.IntegrationRow, 'id' | 'teamId'>,
  continuation: integrationsLib.SyncContinuation,
  retryAt = continuation.retryAt,
  handoff?: Pick<integrationsLib.ClaimedIntegrationSyncContinuation, 'handoffId' | 'claimToken'>,
): ContinuationJob {
  return {
    data: {
      kind: 'targeted',
      integrationId: integration.id,
      teamId: integration.teamId,
      triggeredBy: isNotionWebhookTarget(continuation) ? 'webhook' : 'reconcile',
      resourceType: continuation.resourceType,
      externalId: continuation.externalId,
      ...(continuation.surface ? { surface: continuation.surface } : {}),
      reason: 'provider_pagination_continuation',
      ...(continuation.continuationAttempt
        ? { continuationAttempt: continuation.continuationAttempt }
        : {}),
      ...(handoff ? { continuationHandoffId: handoff.handoffId } : {}),
    },
    ...(retryAt ? { retryAt } : {}),
    ...(handoff ? { handoff } : {}),
  };
}

function retainPausedMondayTarget(
  integration: Pick<integrationsLib.IntegrationRow, 'id' | 'teamId' | 'provider'>,
  target: TargetedIntegrationSyncJob | undefined,
  continuationJobs: ContinuationJob[],
  retryAt?: Date,
): void {
  if (integration.provider !== 'monday' || !target) return;
  continuationJobs.push(
    continuationJob(
      integration,
      {
        resourceType: target.resourceType,
        externalId: target.externalId,
        ...(target.surface ? { surface: target.surface } : {}),
      },
      retryAt,
    ),
  );
}

function retainPausedWebhookTarget(
  integration: Pick<integrationsLib.IntegrationRow, 'id' | 'teamId' | 'provider'>,
  target: TargetedIntegrationSyncJob | undefined,
  continuationJobs: ContinuationJob[],
  retryAt?: Date,
): void {
  if (
    !target ||
    !(
      (integration.provider === 'google_drive' && driveSyncIntentKind(target) !== null) ||
      (integration.provider === 'notion' && isNotionWebhookTarget(target))
    )
  )
    return;
  if (
    continuationJobs.some(
      (job) =>
        job.data.resourceType === target.resourceType &&
        job.data.externalId === target.externalId &&
        (integration.provider !== 'notion' || job.data.surface === target.surface),
    )
  ) {
    return;
  }
  continuationJobs.push({
    data: {
      kind: 'targeted',
      integrationId: integration.id,
      teamId: integration.teamId,
      resourceType: target.resourceType,
      externalId: target.externalId,
      ...(target.triggeredBy ? { triggeredBy: target.triggeredBy } : {}),
      ...(target.surface ? { surface: target.surface } : {}),
      ...(target.reason ? { reason: target.reason } : {}),
    },
    ...(retryAt ? { retryAt } : {}),
  });
}

async function retainPausedBackfill(
  db: Db,
  integration: Pick<integrationsLib.IntegrationRow, 'id' | 'teamId' | 'provider'>,
  kind: 'backfill' | 'incremental' | 'targeted',
  continuationJobs: ContinuationJob[],
  retryAt?: Date,
): Promise<void> {
  if (kind !== 'backfill') return;
  const selections = await integrationsLib.adminListSelections(db, integration.id);
  for (const selection of selections) {
    if (
      integration.provider === 'monday' &&
      selection.kind !== 'monday.board' &&
      selection.kind !== 'monday.doc'
    )
      continue;
    continuationJobs.push(
      continuationJob(
        integration,
        {
          resourceType: selection.kind,
          externalId: selection.externalId,
          surface: 'backfill_restart',
        },
        retryAt,
      ),
    );
  }
}

function latestRetryAt(...retryAts: (Date | undefined)[]): Date | undefined {
  return retryAts.reduce<Date | undefined>(
    (latest, retryAt) => (!latest || (retryAt && retryAt > latest) ? retryAt : latest),
    undefined,
  );
}

function continuationFromJob(job: ContinuationJob): integrationsLib.SyncContinuation {
  return {
    resourceType: job.data.resourceType,
    externalId: job.data.externalId,
    ...(job.data.surface ? { surface: job.data.surface } : {}),
    ...(job.retryAt ? { retryAt: job.retryAt } : {}),
    ...(job.data.continuationAttempt ? { continuationAttempt: job.data.continuationAttempt } : {}),
  };
}

async function handoffClaimedContinuations(
  db: Db,
  continuationJobs: readonly ContinuationJob[],
): Promise<void> {
  let handoffError: unknown;
  for (const continuationJob of continuationJobs) {
    const handoff = continuationJob.handoff;
    if (!handoff) continue;
    try {
      const delayMs = continuationJob.retryAt ? delayUntil(continuationJob.retryAt) : undefined;
      if (delayMs) {
        await queue.enqueueIntegrationSyncJob(continuationJob.data, { delayMs });
      } else {
        await queue.enqueueIntegrationSyncJob(continuationJob.data);
      }
      const acknowledged = await integrationsLib.adminAcknowledgePendingIntegrationSyncContinuation(
        db,
        handoff.handoffId,
        handoff.claimToken,
      );
      if (!acknowledged) {
        throw new Error(
          'provider pagination continuation handoff lease was lost before acknowledgement',
        );
      }
    } catch (err) {
      try {
        await integrationsLib.adminReleasePendingIntegrationSyncContinuation(
          db,
          handoff.handoffId,
          handoff.claimToken,
        );
      } catch (releaseErr) {
        log.error(
          { releaseErr, integrationId: continuationJob.data.integrationId, continuationJob },
          'failed to release rejected provider pagination continuation handoff',
        );
      }
      handoffError ??= err;
    }
  }
  if (handoffError) {
    if (handoffError instanceof Error) throw handoffError;
    throw new Error('Provider pagination continuation handoff failed with a non-Error value', {
      cause: handoffError,
    });
  }
}

interface IntegrationSyncDeps {
  db: Db;
}

export interface IntegrationDocumentHarvestIO {
  getDocumentsBucket: () => string;
  putDocumentObject: (input: {
    bucket: string;
    key: string;
    body: Buffer;
    contentType: string;
  }) => Promise<void>;
  enqueueDocumentExtractJob: (data: queue.DocumentExtractJobData) => Promise<void>;
}

const defaultDocumentHarvestIO: IntegrationDocumentHarvestIO = {
  getDocumentsBucket,
  async putDocumentObject(input) {
    await putObject(getS3Client(), input);
  },
  enqueueDocumentExtractJob: queue.enqueueDocumentExtractJob,
};

export async function harvestIntegrationDocument(input: {
  db: Db;
  integration: Pick<integrationsLib.IntegrationRow, 'id' | 'teamId' | 'provider'>;
  harvestUserId: string;
  document: integrationsLib.HarvestDocumentInput;
  io?: IntegrationDocumentHarvestIO;
}): Promise<{ documentId: string; versionId: string }> {
  const io = input.io ?? defaultDocumentHarvestIO;
  const scope = withTeam(input.db, input.integration.teamId, input.harvestUserId);
  const documentMetadata = {
    ...(input.document.metadata ?? {}),
    integration_id: input.integration.id,
    integration_provider: input.integration.provider,
    integration_external_id: input.document.externalId,
  };
  const existing = await input.db
    .select()
    .from(documentsTable)
    .where(
      and(
        eq(documentsTable.teamId, input.integration.teamId),
        sql`(${documentsTable.metadata} ->> 'integration_external_id') = ${input.document.externalId}`,
        sql`(${documentsTable.metadata} ->> 'integration_provider') = ${input.integration.provider}`,
      ),
    )
    .limit(1);
  let documentId: string;
  let versionId: string;
  let objectKey: string;
  let contentType: string;
  if (existing.length > 0 && existing[0]) {
    const doc = existing[0];
    const version = await scope.documents.addDocumentVersion({
      documentId: doc.id,
      filename: input.document.filename,
      contentType: input.document.contentType,
    });
    documentId = doc.id;
    versionId = version.id;
    objectKey = version.objectKey;
    contentType = version.contentType ?? input.document.contentType;
  } else {
    const created = await scope.documents.createDocument({
      name: input.document.filename,
      filename: input.document.filename,
      contentType: input.document.contentType,
      metadata: documentMetadata,
    });
    documentId = created.document.id;
    versionId = created.version.id;
    objectKey = created.version.objectKey;
    contentType = created.version.contentType ?? input.document.contentType;
  }
  const bucket = io.getDocumentsBucket();
  const checksumSha256 = createHash('sha256').update(input.document.body).digest('hex');
  await io.putDocumentObject({
    bucket,
    key: objectKey,
    body: input.document.body,
    contentType,
  });
  await scope.documents.finalizeDocumentVersion({
    versionId,
    contentType,
    byteSize: input.document.body.byteLength,
    checksumSha256,
    sourceMetadata: harvestedDocumentSourceMetadata({
      bucket,
      checksumSha256,
      contentType,
      document: input.document,
      documentMetadata,
      integration: input.integration,
      objectKey,
    }),
  });
  await io.enqueueDocumentExtractJob({
    documentVersionId: versionId,
    teamId: input.integration.teamId,
  });
  return { documentId, versionId };
}

function harvestedDocumentSourceMetadata(input: {
  bucket: string;
  checksumSha256: string;
  contentType: string;
  document: integrationsLib.HarvestDocumentInput;
  documentMetadata: Record<string, unknown>;
  integration: Pick<integrationsLib.IntegrationRow, 'id' | 'provider'>;
  objectKey: string;
}): Record<string, unknown> {
  const payloadRef =
    sourcePayloadRefFromMetadata(input.document.metadata) ??
    `s3://${input.bucket}/${input.objectKey}`;
  const digest =
    payloadDigestFromMetadata(input.document.metadata) ?? `sha256:${input.checksumSha256}`;
  return {
    ...withoutReplayMetadataAliases(input.documentMetadata),
    source_payload_ref: payloadRef,
    payload_digest: digest,
    source_snapshot_kind: 'integration_harvest_document',
    source_snapshot_version: HARVESTED_DOCUMENT_SOURCE_SNAPSHOT_VERSION,
    source_snapshot: {
      provider: input.integration.provider,
      integrationId: input.integration.id,
      externalObjectId: input.document.externalId,
      filename: input.document.filename,
      contentType: input.contentType,
      byteSize: input.document.body.byteLength,
      checksumSha256: input.checksumSha256,
      objectKey: input.objectKey,
      metadata: input.document.metadata ?? {},
    },
  };
}

function withoutReplayMetadataAliases(metadata: Record<string, unknown>): Record<string, unknown> {
  const result = { ...metadata };
  delete result.source_payload_ref;
  delete result.sourcePayloadRef;
  delete result.payload_ref;
  delete result.raw_payload_ref;
  delete result.source_snapshot_ref;
  delete result.payload_digest;
  delete result.source_payload_digest;
  delete result.raw_payload_digest;
  return result;
}

function countedHealthKind(message: string): integrationsLib.IntegrationHealthPauseKind | null {
  const classified = integrationsLib.classifyIntegrationHealthFailure(message);
  return classified.counted ? classified.kind : null;
}

function syncPartialFailures(
  result?: integrationsLib.SyncResult,
): integrationsLib.SyncPartialFailure[] {
  if (!result || !Array.isArray(result.partialFailures)) return [];
  return result.partialFailures.filter(
    (failure) => typeof failure.error === 'string' && failure.error.length > 0,
  );
}

function summarizeSyncPartialFailures(failures: integrationsLib.SyncPartialFailure[]): string {
  return failures
    .map((failure) => {
      const location = [failure.resource, failure.surface, failure.area]
        .filter((part) => typeof part === 'string' && part.length > 0)
        .join(':');
      return `${location || 'resource'} (${failure.error})`;
    })
    .join('; ')
    .slice(0, 500);
}

function isAuthOrAccessPartialFailure(failure: integrationsLib.SyncPartialFailure): boolean {
  const kind = countedHealthKind(summarizeSyncPartialFailures([failure]));
  return kind === 'access_revoked' || kind === 'auth';
}

function healthCause(error: string): string {
  return error.replace(/\s+/g, ' ').slice(0, 200);
}

async function recordCountedHealthFailure(input: {
  db: Db;
  integration: integrationsLib.IntegrationRow;
  kind: integrationsLib.IntegrationHealthPauseKind;
  error: string;
}): Promise<{ newlyPaused: boolean }> {
  const attentionCategory = integrationsLib.attentionCategoryForHealthKind(input.kind);
  if (attentionCategory) {
    await integrationsLib.adminRecordConnectionAttention(input.db, input.integration.teamId, {
      providerConnectionId: input.integration.providerConnectionId,
      integrationId: input.integration.id,
      category: attentionCategory,
      summary: input.error.slice(0, 500),
    });
  }
  const health = await integrationsLib.adminRecordCountedHealthFailure(
    input.db,
    input.integration.id,
    { kind: input.kind, error: input.error.slice(0, 500) },
  );
  if (health.newlyPaused) {
    const cause = healthCause(input.error);
    await integrationsLib.adminRecordAudit(
      input.db,
      input.integration.teamId,
      'sync_paused:health',
      {
        provider: input.integration.provider,
        pauseKind: health.pauseKind,
        consecutiveFailures: health.consecutiveFailures,
        firstFailedAt: health.firstFailedAt.toISOString(),
        cause,
        providerConnectionId: input.integration.providerConnectionId,
      },
      { integrationId: input.integration.id },
    );
    log.warn(
      {
        integrationId: input.integration.id,
        teamId: input.integration.teamId,
        provider: input.integration.provider,
        providerConnectionId: input.integration.providerConnectionId,
        pauseKind: health.pauseKind,
        consecutiveFailures: health.consecutiveFailures,
      },
      `integration health paused after sustained ${health.pauseKind} failures integrationId=${input.integration.id} provider=${input.integration.provider} providerConnectionId=${input.integration.providerConnectionId ?? 'none'} cause=${cause}`,
    );
  }
  return { newlyPaused: health.newlyPaused };
}

function providerRateLimitPause(err: unknown): {
  retryAt: Date;
  message: string;
  reason: string;
  provider?: NativeSyncProvider;
  scope?: string;
  externalAccountId?: string;
} | null {
  const isProviderRateLimit =
    integrationsLib.isProviderRateLimitError(err) ||
    (typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code?: unknown }).code === 'github_rate_limited');
  if (!isProviderRateLimit) {
    return null;
  }
  const retryAtValue = (err as { retryAt?: unknown }).retryAt;
  const retryAt =
    retryAtValue instanceof Date
      ? retryAtValue
      : typeof retryAtValue === 'string'
        ? new Date(retryAtValue)
        : null;
  if (!retryAt || Number.isNaN(retryAt.getTime())) return null;
  const record = err as {
    code?: unknown;
    provider?: unknown;
    rateLimitKind?: unknown;
    reason?: unknown;
    scope?: unknown;
    externalAccountId?: unknown;
  };
  const reason =
    typeof record.reason === 'string'
      ? record.reason
      : typeof record.code === 'string'
        ? record.code
        : 'provider_rate_limited';
  const provider =
    typeof record.provider === 'string' && integrationsLib.isNativeProviderId(record.provider)
      ? record.provider
      : typeof record.code === 'string' && record.code === 'github_rate_limited'
        ? 'github'
        : undefined;
  const scope =
    typeof record.scope === 'string'
      ? record.scope
      : typeof record.rateLimitKind === 'string'
        ? record.rateLimitKind
        : undefined;
  return {
    retryAt,
    reason,
    message: err instanceof Error ? err.message : reason,
    ...(provider ? { provider } : {}),
    ...(scope ? { scope } : {}),
    ...(typeof record.externalAccountId === 'string' && record.externalAccountId.length > 0
      ? { externalAccountId: record.externalAccountId }
      : {}),
  };
}

function providerBudgetKey(
  integration: integrationsLib.IntegrationRow,
  scope: string,
  externalAccountId?: string,
): integrationsLib.ProviderBudgetKey | null {
  return integrationsLib.providerBudgetKeyForIntegration(integration, scope, externalAccountId);
}

function missingRequiredScopeSummary(
  provider: NativeSyncProvider,
  missingScopes: string[],
): string {
  return `${provider} connection is missing required OAuth scopes (${missingScopes.join(
    ', ',
  )}); reconnect to enable webhook provisioning and account-scoped provider budgets.`;
}

async function loadFirstProviderBudgetPause(
  db: Db,
  integration: integrationsLib.IntegrationRow,
  tokens: Record<string, unknown> | null,
): Promise<{ retryAt: Date; reason: string; scope: string } | null> {
  if (!integrationsLib.isNativeProviderId(integration.provider)) return null;
  for (const scope of integrationsLib.providerSyncPolicy(integration.provider).budgetScopes) {
    const budgetKeys = integrationsLib.providerBudgetKeysForIntegration(integration, scope, tokens);
    for (const budgetKey of budgetKeys) {
      const pause = await integrationsLib.adminLoadProviderBudgetPause(db, budgetKey);
      if (pause) return pause;
    }
  }
  return null;
}

/**
 * Sync one integration. Returns when the same job must run again because this
 * call could not do its work, or null when the work is done or safely handed on.
 */
export async function runOneIntegration(
  db: Db,
  integrationId: string,
  kind: 'backfill' | 'incremental' | 'targeted',
  target?: TargetedIntegrationSyncJob,
  triggeredBy = 'reconcile',
): Promise<Date | null> {
  // Per-integration session-scoped advisory lock: two runs would walk the same
  // cursor and burn provider API quota in parallel. A scheduled reconciliation
  // that finds the lock held is covered by the next tick. Any other job carries
  // work the running sync may already have read past, so it waits its turn.
  //
  // Session locks live on the connection that acquired them. Drizzle's
  // pooled client picks a different connection per query, so a naive
  // `db.execute(pg_advisory_unlock)` would no-op on a different
  // connection and strand the lock until the original was recycled.
  // Pin one connection across both acquire + release via
  // `postgres.reserve()`. The actual sync uses normal pooled
  // connections — only the two lock statements need pinning.
  const reserved = await getDbClient().reserve();
  const lockRows =
    (await reserved`SELECT pg_try_advisory_lock(hashtextextended(${integrationId}::text, 0)) AS locked`) as unknown as {
      locked: boolean;
    }[];
  const lockedRow = lockRows[0];
  if (!lockedRow?.locked) {
    log.info({ integrationId, kind }, 'integration sync already running');
    reserved.release();
    return kind === 'incremental' && triggeredBy === 'reconcile'
      ? null
      : new Date(Date.now() + BUSY_RETRY_DELAY_MS);
  }
  const continuationJobs: ContinuationJob[] = [];
  // Backfills and some targets are handed to the durable outbox when this run
  // cannot start. Everything else keeps its own job and runs it again later.
  const rerunUnlessRetained = (at: Date | undefined): Date | null => {
    const retained = target
      ? continuationJobs.some((job) => isMatchingContinuation(target, job.data))
      : kind === 'backfill' || triggeredBy === 'reconcile';
    return retained ? null : (at ?? new Date(Date.now() + BUSY_RETRY_DELAY_MS));
  };
  const cursorCheckpoints = new Map<string, integrationsLib.IntegrationSyncCursorCheckpoint>();
  const checkpointContinuations: integrationsLib.SyncContinuation[] = [];
  let integrationForHandoff: Pick<integrationsLib.IntegrationRow, 'id' | 'teamId'> | null = null;
  try {
    const integration = await integrationsLib.adminLoadIntegration(db, integrationId);
    if (!integration) {
      log.warn({ integrationId }, 'integration not found');
      return null;
    }
    // Older deployments may already have queued a sync for a retired integration.
    if (integration.provider === 'mcp') return null;
    await assertActivePrincipal(db, integration.teamId, integration.connectedByUserId ?? undefined);
    if (!integration.enabled) {
      log.debug({ integrationId }, 'integration disabled — skipping');
      return null;
    }
    if (integration.healthPausedAt) {
      log.info(
        {
          integrationId,
          provider: integration.provider,
          pauseKind: integration.healthPauseKind,
          providerConnectionId: integration.providerConnectionId,
        },
        `integration health paused (${integration.healthPauseKind ?? 'unknown'}) — skipping sync integrationId=${integrationId} provider=${integration.provider} providerConnectionId=${integration.providerConnectionId ?? 'none'}`,
      );
      // Health pause is not an account/budget pause row, but delayed Drive
      // watch jobs have already advanced their debounce cursor. Dropping them
      // here loses the capture until the next change. Retain the same way
      // those pause paths do, with a short retry so resume/retry can pick up.
      integrationForHandoff = integration;
      retainPausedWebhookTarget(
        integration,
        target,
        continuationJobs,
        new Date(Date.now() + HEALTH_PAUSE_RETRY_DELAY_MS),
      );
      return null;
    }
    integrationForHandoff = integration;
    const missingRequiredScopes = integrationsLib.missingRequiredProviderScopes(
      integration.provider,
      integration.scopes,
    );
    if (missingRequiredScopes.length > 0) {
      const summary = missingRequiredScopeSummary(integration.provider, missingRequiredScopes);
      await integrationsLib.adminRecordAudit(
        db,
        integration.teamId,
        'sync_degraded:missing_provider_scopes',
        {
          provider: integration.provider,
          missingScopes: missingRequiredScopes,
        },
        { integrationId },
      );
      await integrationsLib.adminRecordConnectionAttention(db, integration.teamId, {
        providerConnectionId: integration.providerConnectionId,
        integrationId,
        category: 'needs_reconnect',
        summary,
      });
    }
    if (integration.connectedByUserId) {
      const ownerStillMember = await integrationsLib.adminVerifyTeamMember(
        db,
        integration.teamId,
        integration.connectedByUserId,
      );
      if (!ownerStillMember) {
        const msg = 'Connection owner left team — choose a replacement connection';
        await integrationsLib.adminRecordError(db, integrationId, msg);
        await integrationsLib.adminRecordConnectionAttention(db, integration.teamId, {
          providerConnectionId: integration.providerConnectionId,
          integrationId,
          category: 'needs_new_owner',
          summary: msg,
        });
        return null;
      }
    }
    const tokens = await integrationsLib.adminDecryptIntegrationTokens(db, integration);
    if (!tokens) {
      const msg = 'No tokens — reconnect required';
      await integrationsLib.adminRecordError(db, integrationId, msg);
      await recordCountedHealthFailure({
        db,
        integration,
        kind: 'auth',
        error: msg,
      });
      return null;
    }
    const pause = await integrationsLib.adminLoadIntegrationSyncPause(db, integrationId);
    const providerBudgetPause = await loadFirstProviderBudgetPause(db, integration, tokens);
    const pendingContinuations =
      await integrationsLib.adminClaimPendingIntegrationSyncContinuations(db, integrationId);
    if (pendingContinuations.length > 0) {
      log.info(
        { integrationId, kind, continuationCount: pendingContinuations.length },
        'restoring pending provider pagination continuations',
      );
      for (const pendingContinuation of pendingContinuations) {
        continuationJobs.push(
          continuationJob(
            integration,
            pendingContinuation.continuation,
            latestRetryAt(
              pendingContinuation.continuation.retryAt,
              pause?.retryAt,
              providerBudgetPause?.retryAt,
            ),
            pendingContinuation,
          ),
        );
      }
      if (
        target &&
        !pendingContinuations.some((pending) =>
          isMatchingContinuation(target, pending.continuation),
        )
      ) {
        retainPausedMondayTarget(
          integration,
          target,
          continuationJobs,
          latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt),
        );
        retainPausedWebhookTarget(
          integration,
          target,
          continuationJobs,
          latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt),
        );
      }
      await retainPausedBackfill(
        db,
        integration,
        kind,
        continuationJobs,
        latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt),
      );
      return rerunUnlessRetained(latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt));
    }
    if (await integrationsLib.adminHasPendingIntegrationSyncContinuations(db, integrationId)) {
      log.info(
        { integrationId, kind },
        'provider pagination continuation is leased by another worker — skipping provider sync',
      );
      retainPausedMondayTarget(
        integration,
        target,
        continuationJobs,
        latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt),
      );
      retainPausedWebhookTarget(
        integration,
        target,
        continuationJobs,
        latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt),
      );
      await retainPausedBackfill(
        db,
        integration,
        kind,
        continuationJobs,
        latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt),
      );
      return rerunUnlessRetained(latestRetryAt(pause?.retryAt, providerBudgetPause?.retryAt));
    }
    if (pause) {
      log.info({ integrationId, kind, retryAt: pause.retryAt }, 'integration sync paused');
      await integrationsLib.adminRecordAudit(
        db,
        integration.teamId,
        `sync_skipped:${kind}`,
        {
          provider: integration.provider,
          reason: pause.reason,
          retryAt: pause.retryAt.toISOString(),
        },
        { integrationId },
      );
      if (integration.provider === 'monday') {
        retainPausedMondayTarget(integration, target, continuationJobs, pause.retryAt);
        await retainPausedBackfill(db, integration, kind, continuationJobs, pause.retryAt);
      } else if (kind === 'backfill') {
        await retainPausedBackfill(db, integration, kind, continuationJobs, pause.retryAt);
      } else if (isProviderPaginationContinuation(target)) {
        continuationJobs.push({
          data: target,
          retryAt: pause.retryAt,
        });
      }
      retainPausedWebhookTarget(integration, target, continuationJobs, pause.retryAt);
      return rerunUnlessRetained(pause.retryAt);
    }
    if (providerBudgetPause) {
      log.info(
        { integrationId, kind, retryAt: providerBudgetPause.retryAt },
        'integration provider budget paused',
      );
      await integrationsLib.adminRecordAudit(
        db,
        integration.teamId,
        `sync_skipped:${kind}`,
        {
          provider: integration.provider,
          reason: providerBudgetPause.reason,
          scope: providerBudgetPause.scope,
          retryAt: providerBudgetPause.retryAt.toISOString(),
        },
        { integrationId },
      );
      if (integration.provider === 'monday') {
        retainPausedMondayTarget(
          integration,
          target,
          continuationJobs,
          providerBudgetPause.retryAt,
        );
        await retainPausedBackfill(
          db,
          integration,
          kind,
          continuationJobs,
          providerBudgetPause.retryAt,
        );
      } else if (kind === 'backfill') {
        await retainPausedBackfill(
          db,
          integration,
          kind,
          continuationJobs,
          providerBudgetPause.retryAt,
        );
      } else if (isProviderPaginationContinuation(target)) {
        continuationJobs.push({
          data: target,
          retryAt: providerBudgetPause.retryAt,
        });
      }
      retainPausedWebhookTarget(integration, target, continuationJobs, providerBudgetPause.retryAt);
      return rerunUnlessRetained(providerBudgetPause.retryAt);
    }
    if (integration.provider === 'slack') {
      const readiness = (await integrationsLib.adminLoadCursor(
        db,
        integration.id,
        'slack.webhook',
      )) as { verified_at?: string; app_id?: string };
      if (!readiness.verified_at || !readiness.app_id || readiness.app_id !== tokens.app_id) {
        await integrationsLib.adminRecordError(
          db,
          integration.id,
          'Slack setup required: enable message and reaction events, reconnect with required permissions, and send a test message in a selected channel.',
        );
        return null;
      }
    }
    const provider = integrationsLib.getProvider(integration.provider);
    if (target?.resourceType === 'drive.changes' && target.externalId !== integrationId)
      throw new Error('drive_continuation_integration_mismatch');
    const allSelections = await integrationsLib.adminListSelections(db, integrationId);
    let selections =
      kind === 'targeted' && target
        ? provider.syncSelectionPolicy.resolveTarget(allSelections, target)
        : allSelections;
    if (kind === 'targeted' && selections.length === 0) {
      await integrationsLib.adminRecordAudit(
        db,
        integration.teamId,
        'sync_skipped:targeted',
        {
          provider: integration.provider,
          resourceType: target?.resourceType,
          externalId: target?.externalId,
          reason: 'resource_not_selected',
        },
        { integrationId },
      );
      return null;
    }

    // Document harvest is opt-in per provider and requires the integration
    // to have a connected user we can attribute uploads to. For
    // headless / system integrations (no connectedByUserId) we skip the
    // hook entirely — the integration_event row still lands.
    const harvestableUserId = integration.connectedByUserId;
    // Verify the connector is still a team member before mounting the
    // harvest hook. If they've left, withTeam would throw on
    // createDocument / addDocumentVersion and abort the whole sync —
    // not just harvest. Dropping the hook keeps integration_event
    // writes flowing; only document-body harvest pauses until an admin
    // reconnects under a current member's identity.
    const harvestUserStillMember =
      harvestableUserId !== null
        ? await integrationsLib.adminVerifyTeamMember(db, integration.teamId, harvestableUserId)
        : false;
    const providerSupportsDocumentHarvest = integrationsLib.harvestsProviderDocuments(
      integration.provider,
    );
    if (providerSupportsDocumentHarvest && harvestableUserId !== null && !harvestUserStillMember) {
      await integrationsLib.adminRecordAudit(
        db,
        integration.teamId,
        'harvest_skipped_connector_left',
        { connectedByUserId: harvestableUserId },
        { integrationId },
      );
    }
    const harvestEnabled =
      providerSupportsDocumentHarvest && harvestableUserId !== null && harvestUserStillMember;
    const teamScope = withTeam(db, integration.teamId, NIL_UUID, { skipMembershipCheck: true });

    const scheduleTargetedSync: NonNullable<
      integrationsLib.SyncContext['scheduleTargetedSync']
    > = async (task, opts) => {
      await queue.enqueueIntegrationSyncJob(
        {
          kind: 'targeted',
          integrationId: task.integrationId,
          teamId: task.teamId,
          triggeredBy: task.triggeredBy,
          resourceType: task.resourceType,
          externalId: task.externalId,
          ...(task.surface ? { surface: task.surface } : {}),
          ...(task.reason ? { reason: task.reason } : {}),
        },
        opts,
      );
    };

    const boundedHistory =
      integration.provider !== 'github' &&
      integrationsLib.supportsTeamHistory(integration.provider);
    const history = boundedHistory
      ? githubHistoryCursorSchema.safeParse(
          await integrationsLib.adminLoadCursor(
            db,
            integrationId,
            historyResource(integration.provider),
          ),
        ).data
      : undefined;
    const legacyHistory =
      boundedHistory && !history
        ? githubHistoryCursorSchema.safeParse(
            await integrationsLib.adminLoadCursor(db, integrationId, 'sync.initial_history'),
          ).data
        : undefined;
    const historySince = boundedHistory
      ? (history?.since ??
        legacyHistory?.since ??
        new Date(Date.now() - DEFAULT_GITHUB_HISTORY_DAYS * 86_400_000).toISOString())
      : undefined;
    const selectionBounds = new Map<string, string>();
    const days = history?.days ?? legacyHistory?.days ?? DEFAULT_GITHUB_HISTORY_DAYS;
    for (const selection of allSelections) {
      if (!selection.selectedAt || !historySince) continue;
      const floor = new Date(selection.selectedAt.getTime() - days * 86_400_000).toISOString();
      selectionBounds.set(
        selection.kind + ':' + selection.externalId,
        floor > historySince ? floor : historySince,
      );
    }
    const ctx: integrationsLib.SyncContext = {
      forSource(kind, externalId) {
        let floor = selectionBounds.get(kind + ':' + externalId);
        if (kind === 'sentry.project') {
          const org = selectionBounds.get('sentry.org:' + (externalId.split('/')[0] ?? ''));
          if (org && (!floor || org < floor)) floor = org;
        }
        if (!floor || floor === historySince) return ctx;
        const since = Date.parse(floor);
        return {
          ...ctx,
          historySince: floor,
          writeEvents: (events) =>
            ctx.writeEvents(events.filter((event) => event.occurredAt.getTime() >= since)),
        };
      },
      ...(historySince && { historySince }),
      async writeEvents(events) {
        return integrationsLib.writeIntegrationEvents({
          db,
          integration,
          events: historySince
            ? events.filter((event) => event.occurredAt.getTime() >= Date.parse(historySince))
            : events,
        });
      },
      async recordAudit(auditKind, payload) {
        await integrationsLib.adminRecordAudit(db, integration.teamId, auditKind, payload, {
          integrationId,
        });
      },
      saveCursor(resourceType, cursor, status) {
        // Providers can checkpoint a page before they know whether another
        // surface will need a continuation. Hold the final value for each
        // resource until the run's cursor/outbox transaction commits.
        cursorCheckpoints.set(resourceType, {
          resourceType,
          cursor,
          ...(status ? { status } : {}),
        });
        return Promise.resolve();
      },
      saveCursorWithContinuations(resourceType, cursor, continuations, status) {
        cursorCheckpoints.set(resourceType, {
          resourceType,
          cursor,
          ...(status ? { status } : {}),
        });
        checkpointContinuations.push(...continuations);
        return Promise.resolve();
      },
      async loadCursor(resourceType) {
        if (resourceType.startsWith('drive.')) {
          return teamScope.integrations.loadCursor(integrationId, resourceType);
        }
        return integrationsLib.adminLoadCursor(db, integrationId, resourceType);
      },
      refreshTokens: (refresh) =>
        integrationsLib.adminRefreshIntegrationTokens(db, integrationId, refresh),
      async persistTokens(tokens) {
        // Provider refreshed an access token in-memory (Drive
        // `ensureAccessToken`, Linear refresh path). Write the new
        // ciphertext back so the next sync starts from current state
        // rather than re-refreshing every tick. AES-256-GCM at rest.
        await integrationsLib.adminPersistTokens(db, integrationId, tokens);
      },
      scheduleTargetedSync,
      ...(harvestEnabled && harvestableUserId
        ? {
            async harvestDocument(input) {
              return harvestIntegrationDocument({
                db,
                integration,
                harvestUserId: harvestableUserId,
                document: input,
              });
            },
          }
        : {}),
    };
    if (boundedHistory && !history && !legacyHistory && historySince) {
      await ctx.saveCursor('sync.initial_history', {
        days: DEFAULT_GITHUB_HISTORY_DAYS,
        since: historySince,
      });
    }
    if (integration.provider === 'google_drive') {
      ctx.drive = createDriveCaptureServices({
        integrations: teamScope.integrations,
        teamId: integration.teamId,
        integrationId,
        scheduleTargetedSync,
      });
    }
    // Completed selections remain quiet while larger selections finish their pages.
    const recovery = (await ctx.loadCursor('sync.recovery')) as {
      completed?: Record<string, string>;
    } & FailedRecovery;
    const completed = { ...recovery.completed };
    // Counted for scheduled runs only, so the tick backs off instead of retrying
    // a resource that keeps failing every five minutes.
    const isReconciliation = kind === 'incremental' && triggeredBy === 'reconcile';
    const saveRecovery = (outcome: 'failed' | 'clean' | 'unchanged') => {
      const failure =
        outcome === 'failed' && isReconciliation
          ? { failures: (recovery.failures ?? 0) + 1, failedAt: new Date().toISOString() }
          : { failures: recovery.failures, failedAt: recovery.failedAt };
      return ctx.saveCursor('sync.recovery', {
        completed,
        ...(outcome !== 'clean' && failure.failures ? failure : {}),
      });
    };
    const resourceKey = (selection: (typeof selections)[number]) =>
      `${selection.kind}:${selection.externalId}`;
    const selectedCount = selections.length;
    if (isReconciliation && provider.syncSelectionPolicy.recovery !== 'all') {
      const { reconciliationIntervalMs } = integrationsLib.providerSyncPolicy(integration.provider);
      const dueSelections = selections.filter((selection) => {
        const at = completed[resourceKey(selection)];
        return (
          !at ||
          !Number.isFinite(Date.parse(at)) ||
          Date.now() - Date.parse(at) >= reconciliationIntervalMs
        );
      });
      // These providers advance a shared feed/collection cursor. Filtering only
      // some selections would consume changes for selections omitted from this run.
      const sharedCursor = provider.syncSelectionPolicy.recovery === 'shared_cursor';
      if (!sharedCursor || dueSelections.length === 0) selections = dueSelections;
    }
    if (kind !== 'targeted' && selections.length > 1) {
      const rotation = (await ctx.loadCursor('sync.rotation')) as { offset?: number };
      const offset = Math.max(0, rotation.offset ?? 0) % selections.length;
      selections.push(...selections.splice(0, offset));
      await ctx.saveCursor('sync.rotation', { offset: (offset + 1) % selections.length });
    }
    await integrationsLib.adminRecordAudit(
      db,
      integration.teamId,
      `sync_started:${kind}`,
      { provider: integration.provider },
      { integrationId },
    );
    try {
      let syncResult: integrationsLib.SyncResult | undefined;
      if (
        kind === 'targeted' &&
        (integration.provider === 'monday' || integration.provider === 'google_drive') &&
        target?.resourceType === `${integration.provider}.webhook`
      ) {
        if (target.externalId !== integration.id) {
          throw new Error('monday_webhook_continuation_integration_mismatch');
        }
        await integrationsLib.adminReconcileIntegrationWebhookSubscriptions(db, integration.id);
        await integrationsLib.adminResolveConnectionAttention(db, integration.teamId, {
          providerConnectionId: integration.providerConnectionId,
          integrationId,
          categories: ['webhook_degraded'],
        });
      } else if (
        kind === 'backfill' ||
        (integration.provider !== 'monday' && target?.surface === 'backfill_restart')
      ) {
        syncResult = await provider.backfill({
          integration,
          tokens,
          selections,
          ctx,
          purpose: triggeredBy === 'manual' ? 'resync' : 'backfill',
        });
      } else if (selectedCount === 0 || selections.length > 0) {
        syncResult = await provider.incrementalSync({
          purpose:
            triggeredBy === 'webhook' || target?.triggeredBy === 'webhook' ? 'webhook' : 'recovery',
          integration,
          tokens,
          selections,
          ctx,
          ...(kind === 'targeted' && target
            ? {
                target: {
                  resourceType: target.resourceType,
                  externalId: target.externalId,
                  ...(target.surface ? { surface: target.surface } : {}),
                  ...(target.reason ? { reason: target.reason } : {}),
                  ...(target.triggeredBy ? { triggeredBy: target.triggeredBy } : {}),
                },
              }
            : {}),
        });
      }
      const partialFailures = syncPartialFailures(syncResult);
      const partialSummary =
        partialFailures.length > 0 ? summarizeSyncPartialFailures(partialFailures) : null;
      const continuations = [...checkpointContinuations, ...(syncResult?.continuations ?? [])].map(
        (continuation) =>
          integration.provider !== 'monday' &&
          (kind === 'backfill' || target?.surface === 'backfill_restart')
            ? { ...continuation, surface: 'backfill_restart' }
            : continuation,
      );
      const isRecovery =
        isReconciliation ||
        (kind === 'targeted' &&
          target?.triggeredBy !== 'webhook' &&
          target?.surface !== 'backfill_restart');
      const failed = (selection: (typeof selections)[number]) =>
        partialFailures.filter(
          ({ resource }) =>
            resource === selection.externalId ||
            resource === resourceKey(selection) ||
            resource.startsWith(`${selection.externalId}/`),
        );
      // Healthy selections stay done while one keeps failing, provided every
      // failure names its own selection and they do not share a feed.
      const attributed =
        partialFailures.length === 0 ||
        (provider.syncSelectionPolicy.recovery === 'per_resource' &&
          new Set(selections.flatMap(failed)).size === partialFailures.length);
      if (
        isRecovery &&
        attributed &&
        recordsFeedRecoveryCompletion(integration.provider, kind, target)
      ) {
        let completedAny = false;
        for (const selection of selections) {
          const pending = continuations.some(
            (continuation) =>
              provider.syncSelectionPolicy.recovery === 'shared_cursor' ||
              (continuation.resourceType === selection.kind &&
                continuation.externalId === selection.externalId),
          );
          if (!pending && failed(selection).length === 0) {
            completed[resourceKey(selection)] = new Date().toISOString();
            completedAny = true;
          }
        }
        if (completedAny) await saveRecovery('unchanged');
      }
      if (partialFailures.length > 0 && isReconciliation) await saveRecovery('failed');
      else if (partialFailures.length === 0 && kind !== 'targeted' && recovery.failures)
        await saveRecovery('clean');
      // A targeted job proves only one provider surface is healthy. Preserve
      // integration-wide transient state until an uninterrupted full sync has
      // completed without leaving any durable page checkpoint behind.
      const clearsIntegrationHealth =
        kind !== 'targeted' && partialFailures.length === 0 && continuations.length === 0;
      await integrationsLib.adminCommitIntegrationSyncCheckpoint(db, {
        integrationId,
        ...(integration.provider === 'granola'
          ? { expectedCaptureGeneration: integration.captureGeneration }
          : {}),
        cursors: [...cursorCheckpoints.values()],
        continuations,
        ...(clearsIntegrationHealth ? { markSynced: {} } : {}),
      });
      if (partialSummary) {
        const authPartialFailures = partialFailures.filter(isAuthOrAccessPartialFailure);
        const transientPartialFailures = partialFailures.filter(
          (failure) => !isAuthOrAccessPartialFailure(failure),
        );
        const authSummary =
          authPartialFailures.length > 0 ? summarizeSyncPartialFailures(authPartialFailures) : null;
        const transientSummary =
          transientPartialFailures.length > 0
            ? summarizeSyncPartialFailures(transientPartialFailures)
            : null;
        await integrationsLib.adminRecordError(db, integrationId, partialSummary);
        const countedKind = integrationsLib.highestCountedHealthKind(
          partialFailures.map((failure) => failure.error),
        );
        if (countedKind) {
          const countedSummary = summarizeSyncPartialFailures(
            partialFailures.filter((failure) => countedHealthKind(failure.error) === countedKind),
          );
          await recordCountedHealthFailure({
            db,
            integration,
            kind: countedKind,
            error: countedSummary || partialSummary,
          });
        } else if (authSummary) {
          await integrationsLib.adminRecordConnectionAttention(db, integration.teamId, {
            providerConnectionId: integration.providerConnectionId,
            integrationId,
            category: 'needs_reconnect',
            summary: authSummary,
          });
        }
        if (transientSummary) {
          const transient = await integrationsLib.adminRecordTransientSyncFailure(
            db,
            integrationId,
            transientSummary,
          );
          if (transient.shouldCreateAttention) {
            await integrationsLib.adminRecordConnectionAttention(db, integration.teamId, {
              providerConnectionId: integration.providerConnectionId,
              integrationId,
              category: 'sync_error',
              summary: transientSummary,
            });
          }
        }
      } else if (clearsIntegrationHealth) {
        await integrationsLib.adminResetTransientSyncFailures(db, integrationId);
        await integrationsLib.adminResetIntegrationHealth(db, integrationId);
        await integrationsLib.adminResolveConnectionAttention(db, integration.teamId, {
          providerConnectionId: integration.providerConnectionId,
          integrationId,
          categories:
            missingRequiredScopes.length > 0
              ? ['sync_error']
              : ['needs_reconnect', 'access_revoked', 'sync_error'],
        });
      }
      for (const continuation of continuations) {
        continuationJobs.push({ ...continuationJob(integration, continuation), staged: true });
      }
      await integrationsLib.adminRecordAudit(
        db,
        integration.teamId,
        `sync_finished:${kind}`,
        { provider: integration.provider },
        { integrationId },
      );
      return null;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      log.warn({ err, integrationId }, 'integration sync failed');
      if (!(err instanceof integrationsLib.ProviderSyncDeferredError))
        await integrationsLib.adminRecordError(db, integrationId, msg);
      const rateLimit = providerRateLimitPause(err);
      if (rateLimit) {
        await integrationsLib.adminRecordIntegrationSyncPause(db, integrationId, {
          retryAt: rateLimit.retryAt,
          reason: rateLimit.reason,
          error: rateLimit.message.slice(0, 500),
        });
        const rateLimitBudgetKey = providerBudgetKey(
          integration,
          rateLimit.scope ?? rateLimit.reason,
          rateLimit.externalAccountId,
        );
        if (rateLimitBudgetKey) {
          await integrationsLib.adminRecordProviderBudgetPause(db, rateLimitBudgetKey, {
            pausedUntil: rateLimit.retryAt,
            reason: rateLimit.reason,
            resetAt: rateLimit.retryAt,
          });
        }
        await integrationsLib.adminRecordAudit(
          db,
          integration.teamId,
          `sync_paused:${kind}`,
          {
            provider: integration.provider,
            reason: rateLimit.reason,
            ...(rateLimit.scope ? { scope: rateLimit.scope } : {}),
            retryAt: rateLimit.retryAt.toISOString(),
          },
          { integrationId },
        );
        const continuations = [
          ...checkpointContinuations,
          ...integrationsLib.syncContinuationsFromError(err),
        ];
        if (integration.provider === 'monday') {
          if (target) {
            const retryTarget = {
              resourceType: target.resourceType,
              externalId: target.externalId,
              ...(target.surface ? { surface: target.surface } : {}),
            };
            if (
              !continuations.some((continuation) => isMatchingContinuation(target, continuation))
            ) {
              continuations.push(retryTarget);
            }
          } else if (
            kind !== 'backfill' ||
            integrationsLib.syncContinuationsFromError(err).length === 0
          ) {
            for (const selection of selections) {
              if (selection.kind !== 'monday.board' && selection.kind !== 'monday.doc') continue;
              if (
                continuations.some(
                  (continuation) =>
                    continuation.resourceType === selection.kind &&
                    continuation.externalId === selection.externalId,
                )
              )
                continue;
              continuations.push({
                resourceType: selection.kind,
                externalId: selection.externalId,
                ...(kind === 'incremental' && selection.kind === 'monday.board'
                  ? { surface: 'activity_recovery' }
                  : {}),
              });
            }
          }
        }
        if (
          integration.provider !== 'monday' &&
          (kind === 'backfill' || target?.surface === 'backfill_restart')
        ) {
          for (const continuation of continuations) continuation.surface = 'backfill_restart';
          for (const selection of selections) {
            if (
              !continuations.some(
                (value) =>
                  value.resourceType === selection.kind &&
                  value.externalId === selection.externalId,
              )
            )
              continuations.push({
                resourceType: selection.kind,
                externalId: selection.externalId,
                surface: 'backfill_restart',
              });
          }
        }
        includeCurrentContinuationWhenMissing(continuations, target);
        const rateLimitedContinuations = continuations.map((continuation) => {
          const retryAt = latestRetryAt(continuation.retryAt, rateLimit.retryAt);
          return { ...continuation, ...(retryAt ? { retryAt } : {}) };
        });
        await integrationsLib.adminCommitIntegrationSyncCheckpoint(db, {
          integrationId,
          ...(integration.provider === 'granola'
            ? { expectedCaptureGeneration: integration.captureGeneration }
            : {}),
          cursors: [...cursorCheckpoints.values()],
          continuations: rateLimitedContinuations,
        });
        for (const continuation of rateLimitedContinuations) {
          continuationJobs.push({ ...continuationJob(integration, continuation), staged: true });
        }
        return rerunUnlessRetained(rateLimit.retryAt);
      }
      // A provider may carry pages it checkpointed before a later resource
      // fails. Persist both recovery pieces before rethrowing to BullMQ: its
      // retry budget can exhaust, whereas the durable handoff will be picked
      // up by a later scheduled sync. Do not mark the integration healthy.
      if (isReconciliation && !(err instanceof integrationsLib.ProviderSyncDeferredError))
        await saveRecovery('failed');
      const errorContinuations = [
        ...checkpointContinuations,
        ...integrationsLib.syncContinuationsFromError(err),
      ];
      if (
        integration.provider !== 'monday' &&
        (kind === 'backfill' || target?.surface === 'backfill_restart')
      ) {
        for (const continuation of errorContinuations) continuation.surface = 'backfill_restart';
      }
      includeCurrentContinuationWhenMissing(errorContinuations, target);
      await integrationsLib.adminCommitIntegrationSyncCheckpoint(db, {
        integrationId,
        ...(integration.provider === 'granola'
          ? { expectedCaptureGeneration: integration.captureGeneration }
          : {}),
        cursors: [...cursorCheckpoints.values()],
        continuations: errorContinuations,
      });
      if (err instanceof integrationsLib.ProviderSyncDeferredError) {
        for (const continuation of errorContinuations)
          continuationJobs.push({ ...continuationJob(integration, continuation), staged: true });
        return null;
      }
      const countedKind = countedHealthKind(msg);
      if (countedKind) {
        const health = await recordCountedHealthFailure({
          db,
          integration,
          kind: countedKind,
          error: msg,
        });
        await integrationsLib.adminRecordAudit(
          db,
          integration.teamId,
          `sync_failed:${kind}`,
          { provider: integration.provider, error: msg, healthKind: countedKind },
          { integrationId },
        );
        if (health.newlyPaused) return null;
        if (integrationsLib.isReconnectWithoutRetryFailure(msg)) {
          log.warn(
            { err, integrationId, countedKind },
            'integration sync needs reconnect; skipping retries',
          );
          return null;
        }
        throw err;
      }
      const transient = await integrationsLib.adminRecordTransientSyncFailure(
        db,
        integrationId,
        msg.slice(0, 500),
      );
      if (transient.shouldCreateAttention) {
        await integrationsLib.adminRecordConnectionAttention(db, integration.teamId, {
          providerConnectionId: integration.providerConnectionId,
          integrationId,
          category: 'sync_error',
          summary: msg.slice(0, 500),
        });
      }
      await integrationsLib.adminRecordAudit(
        db,
        integration.teamId,
        `sync_failed:${kind}`,
        { provider: integration.provider, error: msg },
        { integrationId },
      );
      throw err;
    }
  } finally {
    let handoffError: unknown;
    // Stage fallback continuations while this integration still owns its
    // advisory lock. Sync-result continuations were already staged with their
    // cursor checkpoint; these cover pause and lock-contention paths that do
    // not have a provider cursor to commit.
    if (integrationForHandoff) {
      const unstagedContinuations = continuationJobs
        .filter((continuationJob) => !continuationJob.handoff && !continuationJob.staged)
        .map(continuationFromJob);
      const needsClaim = continuationJobs.some((continuationJob) => !continuationJob.handoff);
      if (needsClaim) {
        try {
          if (unstagedContinuations.length > 0) {
            await integrationsLib.adminRecordPendingIntegrationSyncContinuations(
              db,
              integrationId,
              unstagedContinuations,
            );
          }
          const claimed = await integrationsLib.adminClaimPendingIntegrationSyncContinuations(
            db,
            integrationId,
          );
          for (const pendingContinuation of claimed) {
            continuationJobs.push(
              continuationJob(
                integrationForHandoff,
                pendingContinuation.continuation,
                pendingContinuation.continuation.retryAt,
                pendingContinuation,
              ),
            );
          }
        } catch (err) {
          log.error(
            { err, integrationId, unstagedContinuations },
            'failed to stage provider pagination continuations before handoff',
          );
          handoffError ??= err;
        }
      }
    }
    // Release the session lock on the SAME connection that acquired it
    // (see `reserved` above), then return that connection to the pool.
    try {
      await reserved`SELECT pg_advisory_unlock(hashtextextended(${integrationId}::text, 0))`;
    } catch {
      // Swallow — the connection may have died mid-sync, in which case
      // the lock is auto-released by Postgres anyway.
    }
    reserved.release();
    if (!handoffError) {
      try {
        await handoffClaimedContinuations(db, continuationJobs);
      } catch (err) {
        log.warn({ err, integrationId }, 'failed to enqueue provider pagination continuation');
        handoffError ??= err;
      }
    }
    if (handoffError) {
      throw handoffError instanceof Error
        ? handoffError
        : new Error('failed to enqueue provider pagination continuation');
    }
  }
}

function recordsFeedRecoveryCompletion(
  provider: NativeSyncProvider,
  kind: 'backfill' | 'incremental' | 'targeted',
  target: TargetedIntegrationSyncJob | undefined,
): boolean {
  if (provider === 'monday' || target?.resourceType === 'hubspot.deal') return false;
  if (provider === 'github' && kind === 'targeted' && target?.surface) return false;
  if (provider === 'google_drive' && kind === 'targeted') {
    return driveTargetCompletesFeedRecovery(target);
  }
  return true;
}

function reconciliationDue(
  integration: {
    provider: NativeSyncProvider;
    lastSyncedAt?: Date | string | null;
    accountKey?: string;
  },
  now = Date.now(),
): boolean {
  const policy = integrationsLib.providerSyncPolicy(integration.provider);
  if (!integration.lastSyncedAt) return true;
  const lastSyncedAt =
    integration.lastSyncedAt instanceof Date
      ? integration.lastSyncedAt
      : new Date(integration.lastSyncedAt);
  if (Number.isNaN(lastSyncedAt.getTime())) return true;
  const stagger = integration.accountKey
    ? createHash('sha256').update(integration.accountKey).digest().readUInt32BE(0) % (30 * 60_000)
    : 0;
  return now - lastSyncedAt.getTime() >= policy.reconciliationIntervalMs + stagger;
}

interface FailedRecovery {
  failures?: number;
  failedAt?: string;
}

/** Doubles from the tick cadence up to the provider's normal interval. */
function recoveryBackingOff(provider: NativeSyncProvider, recovery: FailedRecovery): boolean {
  if (!recovery.failures || !recovery.failedAt) return false;
  const { reconciliationIntervalMs } = integrationsLib.providerSyncPolicy(provider);
  const waitMs = Math.min(
    FAILED_RECOVERY_RETRY_MS * 2 ** recovery.failures,
    reconciliationIntervalMs,
  );
  return Date.now() - Date.parse(recovery.failedAt) < waitMs;
}

export async function handleTick(db: Db): Promise<void> {
  try {
    const webhookSubscriptions =
      await integrationsLib.adminReconcileExpiringWebhookSubscriptions(db);
    if (webhookSubscriptions.checked > 0) {
      log.info(webhookSubscriptions, 'integration webhook subscription renewal sweep complete');
    }
  } catch (err) {
    log.warn({ err }, 'integration webhook subscription renewal sweep failed');
    captureWorkerException(err, {
      component: 'worker_handoff',
      queueName: queue.QUEUE_NAMES.integrationSync,
      operation: 'reconcile_expiring_webhook_subscriptions',
    });
  }

  const all = await integrationsLib.adminListEnabledIntegrations(db);
  for (const i of all) {
    if (!integrationsLib.isNativeProviderId(i.provider)) continue;
    const provider = i.provider;
    if (!integrationsLib.providerRecoveryEnabled(provider)) continue;
    if (i.healthPausedAt) {
      log.info(
        {
          integrationId: i.id,
          provider,
          pauseKind: i.healthPauseKind,
          providerConnectionId: i.providerConnectionId,
        },
        `integration health paused — not enqueueing tick integrationId=${i.id} provider=${provider} providerConnectionId=${i.providerConnectionId ?? 'none'} pauseKind=${i.healthPauseKind ?? 'unknown'}`,
      );
      continue;
    }
    const pause = await integrationsLib.adminLoadIntegrationSyncPause(db, i.id);
    if (pause) {
      log.info(
        { integrationId: i.id, provider, retryAt: pause.retryAt },
        'integration sync paused — not enqueueing tick',
      );
      continue;
    }
    const providerBudgetPause = await loadFirstProviderBudgetPause(db, i, null);
    if (providerBudgetPause) {
      log.info(
        {
          integrationId: i.id,
          provider,
          retryAt: providerBudgetPause.retryAt,
          scope: providerBudgetPause.scope,
        },
        'integration provider budget paused — not enqueueing tick',
      );
      continue;
    }
    const hasPendingContinuation =
      await integrationsLib.adminHasPendingIntegrationSyncContinuations(db, i.id);
    if (!hasPendingContinuation) {
      const due = reconciliationDue({
        provider,
        lastSyncedAt: i.lastSyncedAt,
        accountKey: i.externalAccountId ?? i.id,
      });
      if (
        !due ||
        recoveryBackingOff(
          provider,
          (await integrationsLib.adminLoadCursor(db, i.id, 'sync.recovery')) as FailedRecovery,
        )
      ) {
        log.debug(
          { integrationId: i.id, provider, lastSyncedAt: i.lastSyncedAt },
          'integration reconciliation not due yet',
        );
        continue;
      }
    }
    if (provider === 'monday' || provider === 'google_drive') {
      try {
        await integrationsLib.adminReconcileIntegrationWebhookSubscriptions(db, i.id);
      } catch (err) {
        log.warn({ err, integrationId: i.id }, 'provider webhook provisioning deferred');
        if (provider === 'monday') continue;
      }
    }
    try {
      await queue.enqueueIntegrationSyncJob({
        kind: 'incremental',
        integrationId: i.id,
        teamId: i.teamId,
        triggeredBy: 'reconcile',
      });
    } catch (err) {
      log.warn({ err, integrationId: i.id }, 'failed to enqueue per-integration tick');
      captureWorkerException(err, {
        component: 'worker_handoff',
        queueName: queue.QUEUE_NAMES.integrationSync,
        operation: 'enqueue_incremental_sync_tick',
      });
    }
  }
}

function isDriveCaptureJob(data: queue.IntegrationSyncJobData): boolean {
  return data.kind === 'targeted' && data.resourceType === 'drive.file';
}

export function startIntegrationSyncWorker(
  deps: IntegrationSyncDeps,
): Worker<queue.IntegrationSyncJobData> {
  return startQueueWorker<queue.IntegrationSyncJobData, unknown>({
    queue: queue.QUEUE_NAMES.integrationSync,
    db: deps.db,
    concurrency: 2,
    // Only targeted Drive captures spend AI; other syncs stay unmetered.
    billing: {
      operationClass: 'drive_capture',
      teamId: (data) => (isDriveCaptureJob(data) ? data.teamId : undefined),
    },
    process: async (job, context) => {
      const startedAt = Date.now();
      const data = job.data;
      if (queue.isGlobalTickJob(data)) {
        await handleTick(deps.db);
        return { ticked: true, durationMs: Date.now() - startedAt };
      }
      const rerunAt = await runOneIntegration(
        deps.db,
        data.integrationId,
        data.kind,
        data.kind === 'targeted' ? data : undefined,
        data.triggeredBy,
      );
      if (rerunAt) return context.defer(Math.max(1_000, rerunAt.getTime() - Date.now()));
      return {
        integrationId: data.integrationId,
        kind: data.kind,
        durationMs: Date.now() - startedAt,
      };
    },
  });
}
