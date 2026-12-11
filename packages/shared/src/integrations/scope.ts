import { randomUUID } from 'node:crypto';

import {
  type Db,
  accounts,
  auditLog,
  boardImportLinks,
  boardImportRules,
  boards,
  connectionAttention,
  connectionAttentionCategory,
  entities,
  googleCalendarImports,
  integrationAuditLog,
  integrationProviderBudgets,
  integrationProvider,
  integrationSelections,
  integrationSyncContinuationHandoffs,
  integrationSyncState,
  integrationWebhookDeliveryTargets,
  integrationWebhookSubscriptions,
  integrations as integrationsTable,
  notifications,
  providerConnections,
  rawEvents,
  teamProviderResourceShares,
  teamMembers,
  teams,
  users,
} from '@timeline/db';
import type { EventVisibility, TeamRole } from '@timeline/db/contracts/workspace-access';
import {
  boardImportDefinition,
  isBoardImportProvider,
  type NativeProviderId,
} from '@timeline/db/integration-providers';
import { and, desc, eq, exists, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';

import { decryptJson, encryptJson } from '#src/crypto/secrets.js';
import { getEnv } from '#src/env.js';
import {
  DEFAULT_GITHUB_HISTORY_DAYS,
  historyResource,
  supportsTeamHistory,
  githubHistoryDaysSchema,
  githubHistoryCursorSchema,
} from '#src/integrations/github-history.js';
import { linkSelectedSoftwareProjects } from '#src/integrations/github-projects.js';
import {
  cleanupUncoveredDriveTrackedFiles,
  deleteDriveSnapshotsForFile as deleteDriveFileSnapshots,
  deleteDriveSnapshotsForIntegration,
  discardDriveTrackedFile,
  driveExtractObjectKeys,
  linkedObjectForDriveSelection as loadLinkedObjectForDriveSelection,
  listDriveExtractCursors,
  listDriveTrackedDescendantFileIds as loadListDriveTrackedDescendantFileIds,
  retainDriveExtractsForDisconnect,
  listTeamEmailDomains as loadTeamEmailDomains,
  loadLatestDriveSnapshot,
  remainingDriveExtractObjectKeys,
  saveDriveSnapshot,
  type DriveExtractTombstone,
} from '#src/integrations/google-drive-capture.js';
import {
  decideGoogleDriveTokenRevoke,
  googleOAuthTokenFromDriveSecrets,
  revokeGoogleOAuthToken,
} from '#src/integrations/google-drive-oauth-revoke.js';
import { DRIVE_FILE_KIND } from '#src/integrations/google-drive-scope.js';
import {
  formatHealthPauseNotice,
  healthPauseNotificationDedupeKey,
  INTEGRATION_HEALTH_PAUSE_MIN_FAILURES,
  integrationHealthPauseAfterMs,
  isIntegrationHealthPauseKind,
  type IntegrationHealthPauseKind,
} from '#src/integrations/health.js';
import {
  lockBoardImports,
  pauseUnavailableImports,
  readableImportSource,
} from '#src/integrations/import-sources.js';
import { getProvider } from '#src/integrations/registry.js';
import type { ResourceAccessContext } from '#src/integrations/resource-access.js';
import {
  loadIntegrationSelectionLinks,
  reconcileDriveSelectionLinkChanges,
  setIntegrationSelectionObjectLink,
  type IntegrationSelectionLinkRow,
} from '#src/integrations/selection-links.js';
import {
  ProviderAuthorizationError,
  type IntegrationRow,
  type ProviderConnectionRow,
  type SyncContinuation,
  type WebhookSubscription,
} from '#src/integrations/types.js';
import { childLogger } from '#src/logger.js';
import { sendMessage } from '#src/messaging/delivery.js';
import { ObjectNotFoundError } from '#src/mutation-errors.js';
import type { CreateObjectInput } from '#src/objects/index.js';
import { activeWorkspaceCondition } from '#src/platform-admin/runtime.js';
import { getDocumentsBucket, getS3Client } from '#src/s3/client.js';
import { deleteObject } from '#src/s3/objects.js';
import { rawEventVisibleToUser, validateVisibilityUserIds } from '#src/visibility.js';

// Phase 11 — Team-scoped integration helpers. Every read/write goes
// through `withTeam`-style membership enforcement so a forged team_id
// cannot leak another team's tokens.

const _providerValues = integrationProvider.enumValues;
export type IntegrationProviderName = (typeof _providerValues)[number];
const mondayHelperRepairFollowupResourceType = 'monday.helper_repair_followup';

export interface MondayHelperRepairFollowup {
  integrationId: string;
  helperBoardIds: string[];
  backfillQueued: boolean;
  webhooksReconciled: boolean;
}

function mondayHelperRepairFollowupFromCursor(
  integrationId: string,
  cursor: unknown,
): MondayHelperRepairFollowup {
  const value =
    cursor && typeof cursor === 'object' && !Array.isArray(cursor)
      ? (cursor as Record<string, unknown>)
      : {};
  return {
    integrationId,
    helperBoardIds: Array.isArray(value.helper_board_ids)
      ? value.helper_board_ids.filter((id): id is string => typeof id === 'string')
      : [],
    backfillQueued: value.backfill_queued === true,
    webhooksReconciled: value.webhooks_reconciled === true,
  };
}

export interface CreateIntegrationInput {
  provider: IntegrationProviderName;
  displayName: string;
  externalAccountId?: string | null;
  providerConnectionId?: string | null;
  scopes?: string[];
  tokens?: Record<string, unknown>;
  visibilityDefault?: EventVisibility;
  visibilityDefaultUserIds?: string[] | null;
}

export interface UpsertProviderConnectionInput {
  provider: NativeProviderId;
  displayName: string;
  externalAccountId: string;
  scopes?: string[];
  tokens: Record<string, unknown>;
}

export interface ConnectionAttentionInput {
  providerConnectionId?: string | null;
  integrationId?: string | null;
  resourceShareId?: string | null;
  category: (typeof connectionAttentionCategory.enumValues)[number];
  summary: string;
}

export interface ResolveConnectionAttentionInput {
  providerConnectionId?: string | null | undefined;
  integrationId?: string | null | undefined;
  resourceShareId?: string | null | undefined;
  categories?: ConnectionAttentionInput['category'][];
}

export interface ProviderBudgetKey {
  provider: NativeProviderId;
  appKey: string;
  externalAccountId: string;
  scope: string;
}

export interface ResumeIntegrationHealthResult {
  resumed: boolean;
  backfillPending: boolean;
  previousKind: IntegrationHealthPauseKind | null;
  previousError: string | null;
  firstFailedAt: Date | null;
  pausedAt: Date | null;
}

const transientSyncResourceType = 'integration.run';
const healthResumeBackfillResourceType = 'health.resume_backfill';
const transientSyncAttentionThreshold = 3;
const githubRateLimitedUntilKey = 'github_rate_limited_until';
const integrationSyncContinuationHandoffLeaseMs = 2 * 60 * 1000;
const integrationSyncContinuationHandoffClaimLimit = 100;
const log = childLogger('integrations:scope');

async function maybeRevokeGoogleDriveGrantAfterDisconnect(
  database: Db,
  connection: ProviderConnectionRow,
): Promise<void> {
  if (connection.provider !== 'google_drive') return;

  let token: string | null = null;
  try {
    const secrets = decryptJson({
      ciphertext: connection.authSecretCiphertext,
      iv: connection.authSecretIv,
      tag: connection.authSecretTag,
    }) as Record<string, unknown>;
    token = googleOAuthTokenFromDriveSecrets(secrets);
  } catch (err) {
    log.warn(
      { err, providerConnectionId: connection.id },
      'could not decrypt Drive tokens before Google revoke',
    );
  }

  const [signIn] = await database
    .select({ userId: accounts.userId })
    .from(accounts)
    .where(
      and(
        eq(accounts.provider, 'google'),
        eq(accounts.providerAccountId, connection.externalAccountId),
      ),
    )
    .limit(1);
  const [otherDrive] = await database
    .select({ id: providerConnections.id })
    .from(providerConnections)
    .where(
      and(
        eq(providerConnections.provider, 'google_drive'),
        eq(providerConnections.externalAccountId, connection.externalAccountId),
      ),
    )
    .limit(1);

  // Calendar imports do not record a Google subject. Preserve the owner's
  // potentially shared grant across all workspaces instead of breaking import.
  const [calendar] = await database
    .select({ id: googleCalendarImports.id })
    .from(googleCalendarImports)
    .where(eq(googleCalendarImports.userId, connection.ownerUserId))
    .limit(1);

  const decision = decideGoogleDriveTokenRevoke({
    token,
    googleSignInLinked: Boolean(signIn),
    otherDriveConnectionsRemain: Boolean(otherDrive),
    googleCalendarConnected: Boolean(calendar),
  });
  if (decision.action !== 'revoke') return;

  const result = await revokeGoogleOAuthToken(decision.token);
  if (result === 'failed') {
    log.warn(
      {
        providerConnectionId: connection.id,
        googleSubject: connection.externalAccountId,
      },
      'Google token revoke failed after local Drive disconnect',
    );
  }
}

async function deleteDriveTransientExtractObjects(cursor: {
  objectKey: string;
  resultObjectKey: string;
  pendingDeleteKeys?: string[];
  tombstones?: DriveExtractTombstone[];
}): Promise<string[]> {
  let client;
  try {
    client = getS3Client();
  } catch (err) {
    log.warn({ err }, 'drive transient extract cleanup skipped');
    return driveExtractObjectKeys({
      extractId: 'disconnect',
      objectKey: cursor.objectKey,
      resultObjectKey: cursor.resultObjectKey,
      contentType: 'application/octet-stream',
      filename: 'disconnect',
      enqueuedAt: new Date(0).toISOString(),
      ...(cursor.pendingDeleteKeys ? { pendingDeleteKeys: cursor.pendingDeleteKeys } : {}),
      ...(cursor.tombstones && cursor.tombstones.length > 0
        ? { tombstones: cursor.tombstones }
        : {}),
    });
  }
  const bucket = getDocumentsBucket();
  const keys = driveExtractObjectKeys({
    extractId: 'disconnect',
    objectKey: cursor.objectKey,
    resultObjectKey: cursor.resultObjectKey,
    contentType: 'application/octet-stream',
    filename: 'disconnect',
    enqueuedAt: new Date(0).toISOString(),
    ...(cursor.pendingDeleteKeys ? { pendingDeleteKeys: cursor.pendingDeleteKeys } : {}),
    ...(cursor.tombstones && cursor.tombstones.length > 0 ? { tombstones: cursor.tombstones } : {}),
  });
  const results = await Promise.allSettled(keys.map((key) => deleteObject(client, bucket, key)));
  return remainingDriveExtractObjectKeys(keys, results);
}

const integrationHealthReset = {
  healthConsecutiveFailures: 0,
  healthFirstFailedAt: null,
  healthPausedAt: null,
  healthPauseKind: null,
  healthOwnerNotifiedAt: null,
} as const;

function webhookSubscriptionKey(subscription: {
  resourceKind: string;
  externalResourceId: string;
  eventType: string;
}): string {
  return `${subscription.resourceKind}\x00${subscription.externalResourceId}\x00${subscription.eventType}`;
}

interface HealthResumeBackfillCursor {
  pending: true;
  previousKind: IntegrationHealthPauseKind | null;
  previousError: string | null;
  firstFailedAt: string | null;
  pausedAt: string | null;
}

function parseHealthResumeBackfillCursor(cursor: unknown): HealthResumeBackfillCursor | null {
  if (!cursor || typeof cursor !== 'object' || Array.isArray(cursor)) return null;
  const value = cursor as Record<string, unknown>;
  if (value.pending !== true) return null;
  const previousKind = typeof value.previousKind === 'string' ? value.previousKind : null;
  return {
    pending: true,
    previousKind: isIntegrationHealthPauseKind(previousKind) ? previousKind : null,
    previousError: typeof value.previousError === 'string' ? value.previousError : null,
    firstFailedAt: typeof value.firstFailedAt === 'string' ? value.firstFailedAt : null,
    pausedAt: typeof value.pausedAt === 'string' ? value.pausedAt : null,
  };
}

function healthResumeBackfillCursorFromResult(input: {
  previousKind: IntegrationHealthPauseKind | null;
  previousError: string | null;
  firstFailedAt: Date | null;
  pausedAt: Date | null;
}): HealthResumeBackfillCursor {
  return {
    pending: true,
    previousKind: input.previousKind,
    previousError: input.previousError,
    firstFailedAt: input.firstFailedAt?.toISOString() ?? null,
    pausedAt: input.pausedAt?.toISOString() ?? null,
  };
}

interface DriveSelectionLink {
  kind: string;
  externalId: string;
  linkedObjectId: string | null;
}

type DriveSelectionRow = IntegrationSelectionLinkRow;

export function createIntegrationScope(deps: {
  db: Db;
  teamId: string;
  userId: string;
  ensureMember: (minRole?: TeamRole) => Promise<unknown>;
  requireTeamMember?: (otherUserId: string) => Promise<void>;
  /** Creates an object as this member inside `tx`, deferring side effects until the outer commit. */
  createObjectInTransaction: (
    tx: Db,
    postCommit: { db: Db; effects: (() => void | Promise<void>)[] },
    input: CreateObjectInput,
  ) => Promise<{ id: string }>;
}) {
  const { db, teamId, userId, ensureMember } = deps;

  async function applyDriveSelectionCoverageCleanup(
    scopedDb: Db,
    input: {
      integrationId: string;
      remainingSelections: DriveSelectionLink[];
      extraTrackedFileIds?: string[];
      forceDiscardFileIds?: string[];
      droppedSelections?: DriveSelectionRow[];
      mode?: 'cancel' | 'disconnect';
    },
  ): Promise<void> {
    await reconcileDriveSelectionLinkChanges(scopedDb, {
      teamId,
      integrationId: input.integrationId,
      previous: input.droppedSelections ?? [],
      remainingSelections: input.remainingSelections,
    });
    const extraTrackedFileIds = [
      ...(input.extraTrackedFileIds ?? []),
      ...(input.droppedSelections ?? [])
        .filter((row) => row.selectionKind === DRIVE_FILE_KIND)
        .map((row) => row.externalId),
    ];
    await cleanupUncoveredDriveTrackedFiles(scopedDb, {
      teamId,
      integrationId: input.integrationId,
      remainingSelections: input.remainingSelections,
      ...(extraTrackedFileIds.length > 0 ? { extraTrackedFileIds } : {}),
      ...(input.forceDiscardFileIds ? { forceDiscardFileIds: input.forceDiscardFileIds } : {}),
      discardFile: (fileId) =>
        discardDriveTrackedFile(scopedDb, {
          teamId,
          integrationId: input.integrationId,
          fileId,
          deleteExtractObjects: deleteDriveTransientExtractObjects,
          mode: input.mode ?? 'cancel',
        }),
    });
  }

  async function applyDriveCleanupAfterSelectionMutation(
    scopedDb: Db,
    previousByIntegration: Map<string, DriveSelectionRow[]>,
    mode: 'cancel' | 'disconnect' = 'cancel',
  ): Promise<void> {
    const integrationIds = [...previousByIntegration.keys()];
    if (integrationIds.length === 0) return;
    const providers = await scopedDb
      .select({ id: integrationsTable.id, provider: integrationsTable.provider })
      .from(integrationsTable)
      .where(
        and(eq(integrationsTable.teamId, teamId), inArray(integrationsTable.id, integrationIds)),
      );
    const driveIds = new Set(
      providers.filter((row) => row.provider === 'google_drive').map((row) => row.id),
    );
    for (const integrationId of integrationIds) {
      if (!driveIds.has(integrationId)) continue;
      const remaining = await loadIntegrationSelectionLinks(scopedDb, integrationId);
      const remainingKeys = new Set(
        remaining.map((row) => `${row.selectionKind}\x00${row.externalId}`),
      );
      const previous = previousByIntegration.get(integrationId) ?? [];
      const dropped = previous.filter(
        (row) => !remainingKeys.has(`${row.selectionKind}\x00${row.externalId}`),
      );
      await applyDriveSelectionCoverageCleanup(scopedDb, {
        integrationId,
        remainingSelections: remaining.map((row) => ({
          kind: row.selectionKind,
          externalId: row.externalId,
          linkedObjectId: row.linkedObjectId ?? null,
        })),
        droppedSelections: dropped,
        mode,
      });
    }
  }

  async function snapshotSelectionsForShareIds(
    scopedDb: Db,
    shareIds: string[],
  ): Promise<Map<string, DriveSelectionRow[]>> {
    const previousByIntegration = new Map<string, DriveSelectionRow[]>();
    if (shareIds.length === 0) return previousByIntegration;
    const affected = await scopedDb
      .select({ integrationId: integrationSelections.integrationId })
      .from(integrationSelections)
      .where(inArray(integrationSelections.resourceShareId, shareIds));
    const integrationIds = [...new Set(affected.map((row) => row.integrationId))];
    for (const integrationId of integrationIds) {
      previousByIntegration.set(
        integrationId,
        await loadIntegrationSelectionLinks(scopedDb, integrationId),
      );
    }
    return previousByIntegration;
  }

  function nativeIntegrationById(id: string) {
    return and(
      eq(integrationsTable.teamId, teamId),
      eq(integrationsTable.id, id),
      ne(integrationsTable.provider, 'mcp'),
    );
  }

  async function listIntegrations(): Promise<IntegrationRow[]> {
    await ensureMember();
    return db
      .select()
      .from(integrationsTable)
      .where(and(eq(integrationsTable.teamId, teamId), ne(integrationsTable.provider, 'mcp')))
      .orderBy(desc(integrationsTable.createdAt));
  }

  async function getIntegration(id: string): Promise<IntegrationRow | null> {
    await ensureMember();
    const rows = await db
      .select()
      .from(integrationsTable)
      .where(nativeIntegrationById(id))
      .limit(1);
    return rows[0] ?? null;
  }

  async function getIntegrationTokens(id: string): Promise<Record<string, unknown> | null> {
    const row = await getIntegration(id);
    if (row?.providerConnectionId) {
      return getProviderConnectionTokens(row.providerConnectionId);
    }
    if (!row?.authSecretCiphertext || !row.authSecretIv || !row.authSecretTag) return null;
    return decryptJson({
      ciphertext: row.authSecretCiphertext,
      iv: row.authSecretIv,
      tag: row.authSecretTag,
    }) as Record<string, unknown>;
  }

  async function listOwnedProviderConnections(): Promise<ProviderConnectionRow[]> {
    await ensureMember();
    return db
      .select()
      .from(providerConnections)
      .where(eq(providerConnections.ownerUserId, userId))
      .orderBy(desc(providerConnections.updatedAt));
  }

  async function getProviderConnection(id: string): Promise<ProviderConnectionRow | null> {
    await ensureMember();
    const rows = await db
      .select()
      .from(providerConnections)
      .where(eq(providerConnections.id, id))
      .limit(1);
    return rows[0] ?? null;
  }

  async function getOwnedProviderConnection(id: string): Promise<ProviderConnectionRow | null> {
    await ensureMember();
    const rows = await db
      .select()
      .from(providerConnections)
      .where(and(eq(providerConnections.id, id), eq(providerConnections.ownerUserId, userId)))
      .limit(1);
    return rows[0] ?? null;
  }

  async function getProviderConnectionTokens(id: string): Promise<Record<string, unknown> | null> {
    const row = await getOwnedProviderConnection(id);
    if (!row) return null;
    return decryptJson({
      ciphertext: row.authSecretCiphertext,
      iv: row.authSecretIv,
      tag: row.authSecretTag,
    }) as Record<string, unknown>;
  }

  async function upsertProviderConnection(
    input: UpsertProviderConnectionInput,
  ): Promise<ProviderConnectionRow> {
    await ensureMember();
    return db.transaction(async (tx) => {
      const db = tx as unknown as Db;
      const encrypted = encryptJson(input.tokens);
      const rows = await db
        .insert(providerConnections)
        .values({
          ownerUserId: userId,
          provider: input.provider,
          displayName: input.displayName,
          externalAccountId: input.externalAccountId,
          scopes: input.scopes ?? [],
          authSecretCiphertext: encrypted.ciphertext,
          authSecretIv: encrypted.iv,
          authSecretTag: encrypted.tag,
          lastError: null,
          lastConnectedAt: new Date(),
        })
        .onConflictDoUpdate({
          target: [
            providerConnections.ownerUserId,
            providerConnections.provider,
            providerConnections.externalAccountId,
          ],
          set: {
            displayName: input.displayName,
            scopes: input.scopes ?? [],
            authSecretCiphertext: encrypted.ciphertext,
            authSecretIv: encrypted.iv,
            authSecretTag: encrypted.tag,
            lastError: null,
            lastConnectedAt: new Date(),
            updatedAt: new Date(),
          },
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to create provider connection');
      // Lock only active linked teams so reconnect cannot race their suspension.
      const activeTeams = await db
        .select({ id: teams.id })
        .from(teams)
        .where(
          and(
            or(
              inArray(
                teams.id,
                db
                  .select({ id: integrationsTable.teamId })
                  .from(integrationsTable)
                  .where(eq(integrationsTable.providerConnectionId, row.id)),
              ),
              inArray(
                teams.id,
                db
                  .select({ id: connectionAttention.teamId })
                  .from(connectionAttention)
                  .where(eq(connectionAttention.providerConnectionId, row.id)),
              ),
            ),
            isNull(teams.disabledAt),
            isNull(teams.deletionStartedAt),
            isNull(teams.deletedAt),
          ),
        )
        .orderBy(teams.id)
        .for('share');
      const teamIds = activeTeams.map((team) => team.id);
      if (!teamIds.length) return row;
      await db
        .update(integrationsTable)
        .set({
          ...(input.provider === 'granola'
            ? { enabled: false, captureGeneration: sql`${integrationsTable.captureGeneration} + 1` }
            : {}),
          displayName: input.displayName,
          externalAccountId: input.externalAccountId,
          scopes: input.scopes ?? [],
          lastError: null,
          ...integrationHealthReset,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(integrationsTable.providerConnectionId, row.id),
            inArray(integrationsTable.teamId, teamIds),
          ),
        );
      await adminResolveProviderConnectionAttention(
        db,
        row.id,
        ['needs_reconnect', 'access_revoked', 'sync_error', 'webhook_degraded'],
        teamIds,
      );
      return row;
    });
  }

  async function changeGranolaConnection(
    id: string,
    replacement?: { tokens: Record<string, unknown>; displayName: string; scopes: string[] },
  ): Promise<{
    connection: ProviderConnectionRow | null;
    deleted: boolean;
    cleanupPending: boolean;
  }> {
    await ensureMember();
    return db.transaction(async (tx) => {
      // All Granola activation and provisioning takes this lock before integration locks.
      const [owned] = await tx
        .select()
        .from(providerConnections)
        .where(
          and(
            eq(providerConnections.id, id),
            eq(providerConnections.ownerUserId, userId),
            eq(providerConnections.provider, 'granola'),
          ),
        )
        .for('update');
      if (!owned) throw new Error('Provider connection not found');
      const scope = createIntegrationScope({ ...deps, db: tx as unknown as Db });
      const cleanupPending = await scope.prepareGranolaConnectionChange(id);
      if (replacement) {
        const connection = await scope.upsertProviderConnection({
          ...replacement,
          provider: 'granola',
          externalAccountId: owned.externalAccountId,
        });
        return { connection, deleted: false, cleanupPending };
      }
      const deleted = await scope.deleteOwnedProviderConnection(id);
      return { connection: null, deleted, cleanupPending };
    });
  }

  async function prepareGranolaConnectionChange(id: string): Promise<boolean> {
    await ensureMember();
    const connection = await getOwnedProviderConnection(id);
    if (connection?.provider !== 'granola') throw new Error('Provider connection not found');
    // Credential owners may stop their own grants across teams, without reading team content.
    const affected = await db.transaction(async (tx) => {
      const [owned] = await tx
        .select({
          id: providerConnections.id,
          cleanupSetting: sql<string | null>`current_setting('timeline.lifecycle_cleanup', true)`,
        })
        .from(providerConnections)
        .where(and(eq(providerConnections.id, id), eq(providerConnections.ownerUserId, userId)))
        .for('update');
      if (!owned) throw new Error('Provider connection ownership changed');
      await tx.execute(sql`SELECT set_config('timeline.lifecycle_cleanup', 'on', true)`);
      const rows = await tx
        .update(integrationsTable)
        .set({
          enabled: false,
          captureGeneration: sql`${integrationsTable.captureGeneration} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(integrationsTable.providerConnectionId, id))
        .returning({ id: integrationsTable.id });
      await tx.execute(
        sql`SELECT set_config('timeline.lifecycle_cleanup', ${owned.cleanupSetting ?? ''}, true)`,
      );
      return rows;
    });
    let cleanupPending = false;
    for (const integration of affected) {
      try {
        await db.transaction((tx) =>
          adminDeprovisionIntegrationWebhookSubscriptions(tx as unknown as Db, integration.id),
        );
      } catch {
        cleanupPending = true;
      }
    }
    return cleanupPending;
  }

  async function deleteOwnedProviderConnection(id: string): Promise<boolean> {
    await ensureMember();
    const connection = await getOwnedProviderConnection(id);
    if (!connection) return false;
    const pendingNotifications: {
      teamId: string;
      input: ConnectionAttentionInput;
      attentionId: string;
    }[] = [];
    await db.transaction(async (tx) => {
      // Account-owned revocation can only disable integrations and remove this
      // owner's credential. It must work even when a linked workspace is paused.
      const [owned] = await tx
        .select({
          id: providerConnections.id,
          cleanupSetting: sql<string | null>`current_setting('timeline.lifecycle_cleanup', true)`,
        })
        .from(providerConnections)
        .where(and(eq(providerConnections.id, id), eq(providerConnections.ownerUserId, userId)))
        .for('update');
      if (!owned) throw new Error('Provider connection ownership changed');
      await tx.execute(sql`SELECT set_config('timeline.lifecycle_cleanup', 'on', true)`);
      const affectedTeams = isBoardImportProvider(connection.provider)
        ? await tx
            .selectDistinct({ teamId: integrationsTable.teamId })
            .from(integrationsTable)
            .where(eq(integrationsTable.providerConnectionId, id))
            .orderBy(integrationsTable.teamId)
        : [];
      for (const team of affectedTeams) await lockBoardImports(tx, team.teamId);
      const affected = await tx
        .update(integrationsTable)
        .set({
          enabled: false,
          lastError: 'Provider connection deleted — replacement required',
          updatedAt: new Date(),
        })
        .where(eq(integrationsTable.providerConnectionId, id))
        .returning({ teamId: integrationsTable.teamId, integrationId: integrationsTable.id });
      await tx.delete(providerConnections).where(eq(providerConnections.id, id));
      for (const team of affectedTeams)
        await pauseUnavailableImports(
          tx,
          team.teamId,
          connection.provider,
          connection.externalAccountId,
        );
      const attentionRecordedAt = new Date();
      for (const row of affected) {
        const [team] = await tx
          .select({
            disabledAt: teams.disabledAt,
            deleting: teams.deletionStartedAt,
            deletedAt: teams.deletedAt,
          })
          .from(teams)
          .where(eq(teams.id, row.teamId));
        if (!team || team.disabledAt || team.deleting || team.deletedAt) continue;
        const input: ConnectionAttentionInput = {
          integrationId: row.integrationId,
          category: 'needs_new_owner',
          summary: `${connection.displayName} was deleted; choose a replacement connection.`,
        };
        const targetConditions = attentionTargetConditions(
          { integrationId: row.integrationId },
          { exact: true },
        );
        const conditions = [
          eq(connectionAttention.teamId, row.teamId),
          eq(connectionAttention.category, 'needs_new_owner'),
          isNull(connectionAttention.resolvedAt),
          ...targetConditions,
        ];
        await tx
          .update(connectionAttention)
          .set({ resolvedAt: attentionRecordedAt, lastSeenAt: attentionRecordedAt })
          .where(
            and(
              eq(connectionAttention.teamId, row.teamId),
              inArray(
                connectionAttention.category,
                connectionAttentionCategory.enumValues.filter(
                  (category) => category !== 'needs_new_owner',
                ),
              ),
              isNull(connectionAttention.resolvedAt),
              ...targetConditions,
            ),
          );
        const inserted = await tx
          .insert(connectionAttention)
          .values({
            teamId: row.teamId,
            providerConnectionId: null,
            integrationId: row.integrationId,
            resourceShareId: null,
            category: input.category,
            summary: input.summary,
            firstSeenAt: attentionRecordedAt,
            lastSeenAt: attentionRecordedAt,
          })
          .onConflictDoNothing()
          .returning({ id: connectionAttention.id });
        const attentionId = inserted[0]?.id ?? null;
        if (attentionId) {
          pendingNotifications.push({ teamId: row.teamId, input, attentionId });
        } else {
          await tx
            .update(connectionAttention)
            .set({ summary: input.summary, lastSeenAt: attentionRecordedAt })
            .where(and(...conditions));
        }
      }
      await tx.execute(
        sql`SELECT set_config('timeline.lifecycle_cleanup', ${owned.cleanupSetting ?? ''}, true)`,
      );
    });
    try {
      await maybeRevokeGoogleDriveGrantAfterDisconnect(db, connection);
    } catch (err) {
      log.warn(
        { err, providerConnectionId: id },
        'Google token revoke threw after local Drive disconnect',
      );
    }
    for (const notification of pendingNotifications) {
      try {
        const shouldEmail = await shouldEmailConnectionAttention(
          db,
          notification.teamId,
          notification.input,
        );
        await notifyConnectionAttentionActors(
          db,
          notification.teamId,
          notification.input,
          notification.attentionId,
          shouldEmail,
        );
      } catch (err) {
        log.warn(
          { err, providerConnectionId: id, integrationId: notification.input.integrationId },
          'failed to notify provider connection deletion attention',
        );
      }
    }
    return true;
  }

  async function createIntegration(input: CreateIntegrationInput): Promise<IntegrationRow> {
    await ensureMember('admin');
    const encrypted = input.tokens ? encryptJson(input.tokens) : undefined;
    const externalAccountId = input.externalAccountId ?? null;
    const existingVisibility =
      externalAccountId !== null
        ? (
            await db
              .select({
                visibilityDefault: integrationsTable.visibilityDefault,
                visibilityDefaultUserIds: integrationsTable.visibilityDefaultUserIds,
              })
              .from(integrationsTable)
              .where(
                and(
                  eq(integrationsTable.teamId, teamId),
                  eq(integrationsTable.provider, input.provider),
                  eq(integrationsTable.externalAccountId, externalAccountId),
                ),
              )
              .limit(1)
          )[0]
        : null;
    const visibilityDefault =
      existingVisibility?.visibilityDefault ?? input.visibilityDefault ?? 'team';
    const visibilityDefaultUserIds =
      existingVisibility?.visibilityDefaultUserIds ??
      (await validateVisibilityUserIds(
        visibilityDefault,
        input.visibilityDefaultUserIds ?? null,
        deps.requireTeamMember,
      ));
    return db.transaction(async (tx) => {
      const rows = await tx
        .insert(integrationsTable)
        .values({
          teamId,
          connectedByUserId: userId,
          providerConnectionId: input.providerConnectionId ?? null,
          provider: input.provider,
          displayName: input.displayName,
          externalAccountId,
          scopes: input.scopes ?? [],
          authSecretCiphertext: encrypted?.ciphertext ?? null,
          authSecretIv: encrypted?.iv ?? null,
          authSecretTag: encrypted?.tag ?? null,
          visibilityDefault,
          visibilityDefaultUserIds,
        })
        .onConflictDoUpdate({
          target: [
            integrationsTable.teamId,
            integrationsTable.provider,
            integrationsTable.externalAccountId,
          ],
          targetWhere: sql`${integrationsTable.externalAccountId} IS NOT NULL`,
          // Reconnect refreshes the tokens + display name + clears the
          // last error, but does NOT silently re-enable an integration an
          // admin explicitly disabled. The admin must flip `enabled` back
          // on via the settings UI — otherwise an OAuth reconnect would
          // resume a paused sync without anyone asking.
          set: {
            // Refresh the connector to whichever admin re-authenticated —
            // otherwise downstream paths like the Drive document-harvest
            // run withTeam under the original (possibly long-gone) user
            // id, which can mis-attribute or fail on visibility checks
            // if that user has since left the team.
            connectedByUserId: userId,
            providerConnectionId: input.providerConnectionId ?? null,
            displayName: input.displayName,
            scopes: input.scopes ?? [],
            authSecretCiphertext: encrypted?.ciphertext ?? null,
            authSecretIv: encrypted?.iv ?? null,
            authSecretTag: encrypted?.tag ?? null,
            lastError: null,
            ...integrationHealthReset,
            updatedAt: new Date(),
          },
        })
        .returning();
      const row = rows[0];
      if (!row) throw new Error('Failed to create integration');
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.connect',
        targetType: 'integration',
        targetId: row.id,
        targetVisibility: 'team',
        metadata: { provider: row.provider, scope_count: row.scopes?.length ?? 0 },
      });
      return row;
    });
  }

  async function updateIntegrationTokens(
    id: string,
    tokens: Record<string, unknown>,
  ): Promise<void> {
    await ensureMember('admin');
    const encrypted = encryptJson(tokens);
    await db
      .update(integrationsTable)
      .set({
        authSecretCiphertext: encrypted.ciphertext,
        authSecretIv: encrypted.iv,
        authSecretTag: encrypted.tag,
        updatedAt: new Date(),
      })
      .where(and(eq(integrationsTable.id, id), eq(integrationsTable.teamId, teamId)));
  }

  async function setIntegrationEnabled(id: string, enabled: boolean): Promise<void> {
    await ensureMember('admin');
    await db.transaction(async (tx) => {
      await lockBoardImports(tx, teamId);
      const rows = await tx
        .update(integrationsTable)
        .set({ enabled, updatedAt: new Date() })
        .where(nativeIntegrationById(id))
        .returning({
          id: integrationsTable.id,
          provider: integrationsTable.provider,
          externalAccountId: integrationsTable.externalAccountId,
        });
      const row = rows[0];
      if (!row) return;
      if (!enabled) await pauseUnavailableImports(tx, teamId, row.provider, row.externalAccountId);
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.settings_change',
        targetType: 'integration',
        targetId: row.id,
        targetVisibility: 'team',
        metadata: { field: 'enabled', enabled },
      });
    });
  }

  async function setIntegrationVisibilityDefault(
    id: string,
    visibilityDefault: EventVisibility,
    visibilityDefaultUserIds?: string[] | null,
  ): Promise<void> {
    await ensureMember('admin');
    const normalizedUserIds = await validateVisibilityUserIds(
      visibilityDefault,
      visibilityDefaultUserIds,
      deps.requireTeamMember,
    );
    await db.transaction(async (tx) => {
      await lockBoardImports(tx, teamId);
      const rows = await tx
        .update(integrationsTable)
        .set({
          visibilityDefault,
          visibilityDefaultUserIds: normalizedUserIds,
          updatedAt: new Date(),
        })
        .where(nativeIntegrationById(id))
        .returning({
          provider: integrationsTable.provider,
          externalAccountId: integrationsTable.externalAccountId,
        });
      if (!rows[0]) throw new Error('Integration not found');
      if (visibilityDefault !== 'team')
        await pauseUnavailableImports(tx, teamId, rows[0].provider, rows[0].externalAccountId);
    });
  }

  async function deleteIntegration(id: string): Promise<void> {
    await ensureMember('admin');
    const existingRows = await db
      .select({
        id: integrationsTable.id,
        provider: integrationsTable.provider,
      })
      .from(integrationsTable)
      .where(and(eq(integrationsTable.id, id), eq(integrationsTable.teamId, teamId)))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) return;
    if (existing.provider === 'google_drive') {
      // Persist cancel tombstones before the disconnect transaction so a
      // late document-extract PUT still has cleanup tracking if disconnect
      // then fails closed on the producer wait.
      await retainDriveExtractsForDisconnect(db, {
        teamId,
        integrationId: id,
        deleteExtractObjects: deleteDriveTransientExtractObjects,
      });
    }
    await db.transaction(async (tx) => {
      if (isBoardImportProvider(existing.provider)) await lockBoardImports(tx, teamId);
      const lockedRows = await tx
        .select({
          id: integrationsTable.id,
          provider: integrationsTable.provider,
          externalAccountId: integrationsTable.externalAccountId,
        })
        .from(integrationsTable)
        .where(and(eq(integrationsTable.id, id), eq(integrationsTable.teamId, teamId)))
        .limit(1);
      const locked = lockedRows[0];
      if (!locked) return;
      await tx
        .delete(connectionAttention)
        .where(
          and(eq(connectionAttention.teamId, teamId), eq(connectionAttention.integrationId, id)),
        );
      await tx
        .delete(integrationWebhookDeliveryTargets)
        .where(
          and(
            eq(integrationWebhookDeliveryTargets.teamId, teamId),
            eq(integrationWebhookDeliveryTargets.integrationId, id),
          ),
        );
      await tx
        .delete(integrationWebhookSubscriptions)
        .where(eq(integrationWebhookSubscriptions.integrationId, id));
      await tx.delete(integrationSelections).where(eq(integrationSelections.integrationId, id));
      // Coverage-aware discard with remaining=[] deletes every snapshot and
      // extract. `disconnect` fails closed if S3 objects remain or the
      // extract producer wait has not settled; leftover `{}` cursors cannot
      // hide later objects because the helper pages extracts.
      await applyDriveSelectionCoverageCleanup(tx as unknown as Db, {
        integrationId: id,
        remainingSelections: [],
        mode: 'disconnect',
      });
      await deleteDriveSnapshotsForIntegration(tx as unknown as Db, {
        teamId,
        integrationId: id,
      });
      await tx.delete(integrationSyncState).where(eq(integrationSyncState.integrationId, id));
      await tx.delete(integrationAuditLog).where(eq(integrationAuditLog.integrationId, id));
      await tx
        .delete(integrationsTable)
        .where(and(eq(integrationsTable.id, id), eq(integrationsTable.teamId, teamId)));
      await pauseUnavailableImports(tx, teamId, locked.provider, locked.externalAccountId);
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.disconnect',
        targetType: 'integration',
        targetId: id,
        targetVisibility: 'team',
        metadata: { provider: locked.provider },
      });
    });
  }

  async function recordError(id: string, error: string | null): Promise<void> {
    await db
      .update(integrationsTable)
      .set({ lastError: error, updatedAt: new Date() })
      .where(and(eq(integrationsTable.id, id), eq(integrationsTable.teamId, teamId)));
  }

  async function markSynced(id: string): Promise<void> {
    await db
      .update(integrationsTable)
      .set({ lastSyncedAt: new Date(), lastError: null, updatedAt: new Date() })
      .where(and(eq(integrationsTable.id, id), eq(integrationsTable.teamId, teamId)));
  }

  // ---------------- provider resource sharing ----------------

  async function listTeamResourceShares() {
    await ensureMember();
    return db
      .select({
        share: teamProviderResourceShares,
        connection: providerConnections,
      })
      .from(teamProviderResourceShares)
      .innerJoin(
        providerConnections,
        eq(teamProviderResourceShares.providerConnectionId, providerConnections.id),
      )
      .where(eq(teamProviderResourceShares.teamId, teamId))
      .orderBy(desc(teamProviderResourceShares.updatedAt));
  }

  async function listOwnedTeamResourceShares() {
    await ensureMember();
    return db
      .select({
        share: teamProviderResourceShares,
        connection: providerConnections,
      })
      .from(teamProviderResourceShares)
      .innerJoin(
        providerConnections,
        eq(teamProviderResourceShares.providerConnectionId, providerConnections.id),
      )
      .where(
        and(
          eq(teamProviderResourceShares.teamId, teamId),
          eq(providerConnections.ownerUserId, userId),
        ),
      )
      .orderBy(desc(teamProviderResourceShares.updatedAt));
  }

  async function reconcileGranolaShares(connectionId: string): Promise<void> {
    const rows = await db
      .select()
      .from(integrationsTable)
      .where(
        and(
          eq(integrationsTable.teamId, teamId),
          eq(integrationsTable.providerConnectionId, connectionId),
          eq(integrationsTable.provider, 'granola'),
        ),
      );
    for (const row of rows) {
      try {
        if (row.enabled) await adminReconcileIntegrationWebhookSubscriptions(db, row.id);
        else await adminDeprovisionIntegrationWebhookSubscriptions(db, row.id);
      } catch {
        await recordConnectionAttention({
          providerConnectionId: connectionId,
          integrationId: row.id,
          category: 'webhook_degraded',
          summary:
            'Folder changes are saved. Granola webhook cleanup needs attention; remove obsolete Timeline endpoints in Granola if access was revoked.',
        });
      }
    }
  }

  async function shareProviderResources(
    providerConnectionId: string,
    resources: { kind: string; externalId: string; label?: string | null }[],
    captureHistory?: '30_days' | 'new_only',
  ): Promise<void> {
    await ensureMember();
    const connection = await getOwnedProviderConnection(providerConnectionId);
    if (!connection) throw new Error('Provider connection not found');
    if (connection.provider === 'granola' && !captureHistory && resources.length)
      throw new Error('granola_capture_consent_required');
    const revokedForAttention: (typeof teamProviderResourceShares.$inferSelect)[] = [];
    await db.transaction(async (tx) => {
      if (isBoardImportProvider(connection.provider)) await lockBoardImports(tx, teamId);
      const keepKeys = new Set(resources.map((r) => `${r.kind}\x00${r.externalId}`));
      const existing = await tx
        .select()
        .from(teamProviderResourceShares)
        .where(
          and(
            eq(teamProviderResourceShares.teamId, teamId),
            eq(teamProviderResourceShares.providerConnectionId, providerConnectionId),
          ),
        );
      const revokedShares = existing.filter(
        (share) => !keepKeys.has(`${share.resourceKind}\x00${share.externalId}`),
      );
      revokedForAttention.push(...revokedShares);
      const previousByIntegration = await snapshotSelectionsForShareIds(
        tx as unknown as Db,
        revokedShares.map((share) => share.id),
      );
      for (const share of revokedShares) {
        await tx
          .update(teamProviderResourceShares)
          .set({ revokedAt: new Date(), updatedAt: new Date() })
          .where(eq(teamProviderResourceShares.id, share.id));
        await tx
          .delete(integrationSelections)
          .where(eq(integrationSelections.resourceShareId, share.id));
      }
      await applyDriveCleanupAfterSelectionMutation(tx as unknown as Db, previousByIntegration);
      if (resources.length > 0) {
        await tx
          .insert(teamProviderResourceShares)
          .values(
            resources.map((resource) => ({
              teamId,
              providerConnectionId,
              captureHistory: captureHistory ?? null,
              resourceKind: resource.kind,
              externalId: resource.externalId,
              externalLabel: resource.label ?? null,
              revokedAt: null,
              updatedAt: new Date(),
            })),
          )
          .onConflictDoUpdate({
            target: [
              teamProviderResourceShares.teamId,
              teamProviderResourceShares.providerConnectionId,
              teamProviderResourceShares.resourceKind,
              teamProviderResourceShares.externalId,
            ],
            set: {
              captureHistory: sql`excluded.capture_history`,
              externalLabel: sql`excluded.external_label`,
              revokedAt: null,
              updatedAt: new Date(),
            },
          });
      }
      await pauseUnavailableImports(tx, teamId, connection.provider, connection.externalAccountId);
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.resource_share',
        targetType: 'provider_connection',
        targetId: providerConnectionId,
        targetVisibility: 'team',
        metadata: { provider: connection.provider, resource_count: resources.length },
      });
    });
    if (connection.provider === 'granola') await reconcileGranolaShares(providerConnectionId);
    const currentShares = await db
      .select()
      .from(teamProviderResourceShares)
      .where(
        and(
          eq(teamProviderResourceShares.teamId, teamId),
          eq(teamProviderResourceShares.providerConnectionId, providerConnectionId),
        ),
      );
    await Promise.all([
      ...revokedForAttention.map((share) =>
        recordConnectionAttention({
          providerConnectionId,
          resourceShareId: share.id,
          category: 'access_changed',
          summary: `${share.externalLabel ?? share.externalId} was revoked by ${connection.displayName}.`,
        }),
      ),
      ...currentShares
        .filter((share) =>
          resources.some((r) => r.kind === share.resourceKind && r.externalId === share.externalId),
        )
        .map((share) =>
          adminResolveConnectionAttention(db, teamId, {
            providerConnectionId,
            resourceShareId: share.id,
            categories: ['access_changed'],
          }),
        ),
    ]);
  }

  async function revokeProviderResourceShare(resourceShareId: string): Promise<void> {
    await ensureMember();
    const rows = await db
      .select({
        share: teamProviderResourceShares,
        connection: providerConnections,
      })
      .from(teamProviderResourceShares)
      .innerJoin(
        providerConnections,
        eq(teamProviderResourceShares.providerConnectionId, providerConnections.id),
      )
      .where(
        and(
          eq(teamProviderResourceShares.id, resourceShareId),
          eq(teamProviderResourceShares.teamId, teamId),
          eq(providerConnections.ownerUserId, userId),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) throw new Error('Resource share not found');
    await db.transaction(async (tx) => {
      if (isBoardImportProvider(row.connection.provider)) await lockBoardImports(tx, teamId);
      const previousByIntegration = await snapshotSelectionsForShareIds(tx as unknown as Db, [
        resourceShareId,
      ]);
      await tx
        .update(teamProviderResourceShares)
        .set({ revokedAt: new Date(), updatedAt: new Date() })
        .where(eq(teamProviderResourceShares.id, resourceShareId));
      await tx
        .delete(integrationSelections)
        .where(eq(integrationSelections.resourceShareId, resourceShareId));
      await applyDriveCleanupAfterSelectionMutation(tx as unknown as Db, previousByIntegration);
      await pauseUnavailableImports(
        tx,
        teamId,
        row.connection.provider,
        row.connection.externalAccountId,
      );
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.resource_revoke',
        targetType: 'provider_connection',
        targetId: row.connection.id,
        targetVisibility: 'team',
        metadata: {
          provider: row.connection.provider,
          resource_kind: row.share.resourceKind,
          external_id: row.share.externalId,
        },
      });
    });
    if (row.connection.provider === 'granola') await reconcileGranolaShares(row.connection.id);
    await recordConnectionAttention({
      providerConnectionId: row.connection.id,
      resourceShareId,
      category: 'access_changed',
      summary: `${row.share.externalLabel ?? row.share.externalId} was revoked by ${row.connection.displayName}.`,
    });
  }

  async function repairMondayHelperResources(input: {
    helperBoardIds: string[];
    apply: boolean;
  }): Promise<{
    applied: boolean;
    shareCount: number;
    selectionCount: number;
    cursorCount: number;
    webhookSubscriptionCount: number;
    integrationIds: string[];
  }> {
    await ensureMember('admin');
    const helperBoardIds = [
      ...new Set(input.helperBoardIds.map((id) => id.trim()).filter(Boolean)),
    ];
    const mondayIntegrations = await db
      .select({ id: integrationsTable.id })
      .from(integrationsTable)
      .where(and(eq(integrationsTable.teamId, teamId), eq(integrationsTable.provider, 'monday')));
    const integrationIds = mondayIntegrations.map((row) => row.id);
    const pendingFollowupRows =
      integrationIds.length > 0
        ? await db
            .select({
              integrationId: integrationSyncState.integrationId,
              cursor: integrationSyncState.cursor,
            })
            .from(integrationSyncState)
            .where(
              and(
                inArray(integrationSyncState.integrationId, integrationIds),
                eq(integrationSyncState.resourceType, mondayHelperRepairFollowupResourceType),
              ),
            )
        : [];
    const pendingIntegrationIds = pendingFollowupRows.map((row) => row.integrationId);
    if (helperBoardIds.length === 0) {
      return {
        applied: input.apply,
        shareCount: 0,
        selectionCount: 0,
        cursorCount: 0,
        webhookSubscriptionCount: 0,
        integrationIds: pendingIntegrationIds,
      };
    }
    const shares = await db
      .select({ id: teamProviderResourceShares.id })
      .from(teamProviderResourceShares)
      .innerJoin(
        providerConnections,
        eq(teamProviderResourceShares.providerConnectionId, providerConnections.id),
      )
      .where(
        and(
          eq(teamProviderResourceShares.teamId, teamId),
          eq(providerConnections.provider, 'monday'),
          eq(teamProviderResourceShares.resourceKind, 'monday.board'),
          inArray(teamProviderResourceShares.externalId, helperBoardIds),
          isNull(teamProviderResourceShares.revokedAt),
        ),
      );
    const selections =
      integrationIds.length > 0
        ? await db
            .select({
              id: integrationSelections.id,
              integrationId: integrationSelections.integrationId,
            })
            .from(integrationSelections)
            .where(
              and(
                inArray(integrationSelections.integrationId, integrationIds),
                eq(integrationSelections.selectionKind, 'monday.board'),
                inArray(integrationSelections.externalId, helperBoardIds),
              ),
            )
        : [];
    const resourceTypes = helperBoardIds.map((id) => `monday.board:${id}`);
    const cursors =
      integrationIds.length > 0
        ? await db
            .select({
              id: integrationSyncState.id,
              integrationId: integrationSyncState.integrationId,
              resourceType: integrationSyncState.resourceType,
              cursor: integrationSyncState.cursor,
            })
            .from(integrationSyncState)
            .where(
              and(
                inArray(integrationSyncState.integrationId, integrationIds),
                inArray(integrationSyncState.resourceType, resourceTypes),
              ),
            )
        : [];
    const webhookSubscriptions =
      integrationIds.length > 0
        ? await db
            .select({
              id: integrationWebhookSubscriptions.id,
              integrationId: integrationWebhookSubscriptions.integrationId,
              externalSubscriptionId: integrationWebhookSubscriptions.externalSubscriptionId,
              resourceKind: integrationWebhookSubscriptions.resourceKind,
              externalResourceId: integrationWebhookSubscriptions.externalResourceId,
              eventType: integrationWebhookSubscriptions.eventType,
              expiresAt: integrationWebhookSubscriptions.expiresAt,
            })
            .from(integrationWebhookSubscriptions)
            .where(
              and(
                eq(integrationWebhookSubscriptions.provider, 'monday'),
                inArray(integrationWebhookSubscriptions.integrationId, integrationIds),
                eq(integrationWebhookSubscriptions.resourceKind, 'monday.board'),
                inArray(integrationWebhookSubscriptions.externalResourceId, helperBoardIds),
                ne(integrationWebhookSubscriptions.status, 'deleted'),
              ),
            )
        : [];
    const newlyAffectedIntegrationIds = [
      ...new Set([
        ...selections.map((row) => row.integrationId),
        ...cursors.map((row) => row.integrationId),
        ...webhookSubscriptions
          .map((row) => row.integrationId)
          .filter((id): id is string => Boolean(id)),
      ]),
    ];
    const affectedIntegrationIds = [
      ...new Set([...newlyAffectedIntegrationIds, ...pendingIntegrationIds]),
    ];
    const report = {
      applied: input.apply,
      shareCount: shares.length,
      selectionCount: selections.length,
      cursorCount: cursors.length,
      webhookSubscriptionCount: webhookSubscriptions.length,
      integrationIds: affectedIntegrationIds,
    };
    if (!input.apply) return report;

    await deprovisionWebhookSubscriptionsBeforeRepair(db, webhookSubscriptions);

    await db.transaction(async (tx) => {
      const now = new Date();
      if (shares.length > 0) {
        await tx
          .update(teamProviderResourceShares)
          .set({ revokedAt: now, updatedAt: now })
          .where(
            inArray(
              teamProviderResourceShares.id,
              shares.map((row) => row.id),
            ),
          );
      }
      if (selections.length > 0) {
        await tx.delete(integrationSelections).where(
          inArray(
            integrationSelections.id,
            selections.map((row) => row.id),
          ),
        );
      }
      if (cursors.length > 0) {
        await tx.delete(integrationSyncState).where(
          inArray(
            integrationSyncState.id,
            cursors.map((row) => row.id),
          ),
        );
      }
      if (webhookSubscriptions.length > 0) {
        await tx
          .update(integrationWebhookSubscriptions)
          .set({
            status: 'deleted',
            lastError: 'removed_by_monday_helper_board_repair',
            lastVerifiedAt: now,
            updatedAt: now,
          })
          .where(
            inArray(
              integrationWebhookSubscriptions.id,
              webhookSubscriptions.map((row) => row.id),
            ),
          );
      }
      if (newlyAffectedIntegrationIds.length > 0) {
        await tx
          .insert(integrationSyncState)
          .values(
            newlyAffectedIntegrationIds.map((integrationId) => ({
              integrationId,
              resourceType: mondayHelperRepairFollowupResourceType,
              cursor: {
                helper_board_ids: helperBoardIds,
                backfill_queued: false,
                webhooks_reconciled: false,
              },
              lastRunAt: now,
              lastStatus: 'pending',
              lastError: null,
            })),
          )
          .onConflictDoUpdate({
            target: [integrationSyncState.integrationId, integrationSyncState.resourceType],
            set: {
              cursor: sql`excluded.cursor`,
              lastRunAt: now,
              lastStatus: 'pending',
              lastError: null,
              updatedAt: now,
            },
          });
        await tx.insert(integrationAuditLog).values(
          newlyAffectedIntegrationIds.map((integrationId) => ({
            teamId,
            integrationId,
            actorUserId: userId,
            kind: 'monday_helper_board_repaired',
            payload: {
              helper_board_ids: helperBoardIds,
              removed_cursor_snapshots: cursors
                .filter((cursor) => cursor.integrationId === integrationId)
                .map((cursor) => ({
                  resource_type: cursor.resourceType,
                  cursor: cursor.cursor,
                })),
            },
          })),
        );
      }
    });
    return report;
  }

  async function listMondayHelperRepairFollowups(): Promise<MondayHelperRepairFollowup[]> {
    await ensureMember('admin');
    const rows = await db
      .select({
        integrationId: integrationSyncState.integrationId,
        cursor: integrationSyncState.cursor,
      })
      .from(integrationSyncState)
      .innerJoin(integrationsTable, eq(integrationSyncState.integrationId, integrationsTable.id))
      .where(
        and(
          eq(integrationsTable.teamId, teamId),
          eq(integrationsTable.provider, 'monday'),
          eq(integrationSyncState.resourceType, mondayHelperRepairFollowupResourceType),
        ),
      )
      .orderBy(integrationSyncState.integrationId);
    return rows.map((row) => mondayHelperRepairFollowupFromCursor(row.integrationId, row.cursor));
  }

  async function markMondayHelperRepairFollowup(
    integrationId: string,
    patch: { backfillQueued?: boolean; webhooksReconciled?: boolean },
  ): Promise<void> {
    await ensureMember('admin');
    const integration = await getIntegration(integrationId);
    if (integration?.provider !== 'monday') {
      throw new Error('Monday integration not found');
    }
    const rows = await db
      .select({ cursor: integrationSyncState.cursor })
      .from(integrationSyncState)
      .where(
        and(
          eq(integrationSyncState.integrationId, integrationId),
          eq(integrationSyncState.resourceType, mondayHelperRepairFollowupResourceType),
        ),
      )
      .limit(1);
    const row = rows[0];
    if (!row) return;
    const current = mondayHelperRepairFollowupFromCursor(integrationId, row.cursor);
    const next = {
      ...current,
      ...(patch.backfillQueued !== undefined ? { backfillQueued: patch.backfillQueued } : {}),
      ...(patch.webhooksReconciled !== undefined
        ? { webhooksReconciled: patch.webhooksReconciled }
        : {}),
    };
    if (next.backfillQueued && next.webhooksReconciled) {
      await db
        .delete(integrationSyncState)
        .where(
          and(
            eq(integrationSyncState.integrationId, integrationId),
            eq(integrationSyncState.resourceType, mondayHelperRepairFollowupResourceType),
          ),
        );
      return;
    }
    await db
      .update(integrationSyncState)
      .set({
        cursor: {
          helper_board_ids: next.helperBoardIds,
          backfill_queued: next.backfillQueued,
          webhooks_reconciled: next.webhooksReconciled,
        },
        lastRunAt: new Date(),
        lastStatus: 'pending',
        lastError: null,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(integrationSyncState.integrationId, integrationId),
          eq(integrationSyncState.resourceType, mondayHelperRepairFollowupResourceType),
        ),
      );
  }

  async function listMondayHelperRepairSources(): Promise<
    {
      credentialKind: 'provider_connection' | 'integration';
      credentialId: string;
      boardIds: string[];
    }[]
  > {
    await ensureMember('admin');
    const [shareRows, mondayIntegrations] = await Promise.all([
      db
        .select({
          credentialId: providerConnections.id,
          boardId: teamProviderResourceShares.externalId,
        })
        .from(teamProviderResourceShares)
        .innerJoin(
          providerConnections,
          eq(teamProviderResourceShares.providerConnectionId, providerConnections.id),
        )
        .where(
          and(
            eq(teamProviderResourceShares.teamId, teamId),
            eq(providerConnections.provider, 'monday'),
            eq(teamProviderResourceShares.resourceKind, 'monday.board'),
            isNull(teamProviderResourceShares.revokedAt),
          ),
        ),
      db
        .select({
          id: integrationsTable.id,
          providerConnectionId: integrationsTable.providerConnectionId,
        })
        .from(integrationsTable)
        .where(and(eq(integrationsTable.teamId, teamId), eq(integrationsTable.provider, 'monday'))),
    ]);
    const integrationIds = mondayIntegrations.map((integration) => integration.id);
    const [selectionRows, cursorRows, webhookRows] =
      integrationIds.length > 0
        ? await Promise.all([
            db
              .select({
                integrationId: integrationSelections.integrationId,
                boardId: integrationSelections.externalId,
              })
              .from(integrationSelections)
              .where(
                and(
                  inArray(integrationSelections.integrationId, integrationIds),
                  eq(integrationSelections.selectionKind, 'monday.board'),
                ),
              ),
            db
              .select({
                integrationId: integrationSyncState.integrationId,
                resourceType: integrationSyncState.resourceType,
              })
              .from(integrationSyncState)
              .where(
                and(
                  inArray(integrationSyncState.integrationId, integrationIds),
                  sql`${integrationSyncState.resourceType} LIKE 'monday.board:%'`,
                ),
              ),
            db
              .select({
                integrationId: integrationWebhookSubscriptions.integrationId,
                boardId: integrationWebhookSubscriptions.externalResourceId,
              })
              .from(integrationWebhookSubscriptions)
              .where(
                and(
                  inArray(integrationWebhookSubscriptions.integrationId, integrationIds),
                  eq(integrationWebhookSubscriptions.provider, 'monday'),
                  eq(integrationWebhookSubscriptions.resourceKind, 'monday.board'),
                  ne(integrationWebhookSubscriptions.status, 'deleted'),
                ),
              ),
          ])
        : [[], [], []];
    const integrationById = new Map(mondayIntegrations.map((row) => [row.id, row]));
    const sources = new Map<
      string,
      {
        credentialKind: 'provider_connection' | 'integration';
        credentialId: string;
        boardIds: Set<string>;
      }
    >();
    const add = (
      credentialKind: 'provider_connection' | 'integration',
      credentialId: string,
      boardId: string,
    ) => {
      const key = `${credentialKind}\x00${credentialId}`;
      const source = sources.get(key) ?? {
        credentialKind,
        credentialId,
        boardIds: new Set<string>(),
      };
      source.boardIds.add(boardId);
      sources.set(key, source);
    };
    for (const row of shareRows) add('provider_connection', row.credentialId, row.boardId);
    for (const row of selectionRows) {
      const integration = integrationById.get(row.integrationId);
      if (!integration) continue;
      add(
        integration.providerConnectionId ? 'provider_connection' : 'integration',
        integration.providerConnectionId ?? integration.id,
        row.boardId,
      );
    }
    for (const row of cursorRows) {
      const integration = integrationById.get(row.integrationId);
      if (!integration) continue;
      add(
        integration.providerConnectionId ? 'provider_connection' : 'integration',
        integration.providerConnectionId ?? integration.id,
        row.resourceType.slice('monday.board:'.length),
      );
    }
    for (const row of webhookRows) {
      if (!row.integrationId) continue;
      const integration = integrationById.get(row.integrationId);
      if (!integration) continue;
      add(
        integration.providerConnectionId ? 'provider_connection' : 'integration',
        integration.providerConnectionId ?? integration.id,
        row.boardId,
      );
    }
    return [...sources.values()]
      .map((source) => ({
        credentialKind: source.credentialKind,
        credentialId: source.credentialId,
        boardIds: [...source.boardIds].sort(),
      }))
      .sort((a, b) =>
        `${a.credentialKind}:${a.credentialId}`.localeCompare(
          `${b.credentialKind}:${b.credentialId}`,
        ),
      );
  }

  async function activateSharedResources(input: {
    providerConnectionId: string;
    resourceShareIds: string[];
    historyDays?: number;
    githubHistoryDays?: number;
  }): Promise<
    IntegrationRow & {
      addedSelectionCount: number;
      removedSelectionCount: number;
      historyExpanded: boolean;
    }
  > {
    await ensureMember('admin');
    const connectionRows = await db
      .select()
      .from(providerConnections)
      .where(eq(providerConnections.id, input.providerConnectionId))
      .limit(1);
    const connection = connectionRows[0];
    if (!connection) throw new Error('Provider connection not found');
    const ownerStillMember = await adminVerifyTeamMember(db, teamId, connection.ownerUserId);
    if (!ownerStillMember) {
      throw new Error('Provider connection owner is no longer a team member');
    }
    const shares =
      input.resourceShareIds.length > 0
        ? await db
            .select()
            .from(teamProviderResourceShares)
            .where(
              and(
                eq(teamProviderResourceShares.teamId, teamId),
                eq(teamProviderResourceShares.providerConnectionId, input.providerConnectionId),
                isNull(teamProviderResourceShares.revokedAt),
                inArray(teamProviderResourceShares.id, input.resourceShareIds),
              ),
            )
        : [];
    if (shares.length !== input.resourceShareIds.length) {
      throw new Error('One or more selected sources are unavailable');
    }
    if (connection.provider === 'granola' && shares.length) {
      const available = await getProvider('granola').validateResourceSelections(
        { id: connection.id, externalAccountId: connection.externalAccountId },
        decryptJson({
          ciphertext: connection.authSecretCiphertext,
          iv: connection.authSecretIv,
          tag: connection.authSecretTag,
        }),
        shares.map((share) => ({ kind: share.resourceKind, externalId: share.externalId })),
      );
      if (available.length !== shares.length)
        throw new Error('Granola selected folders are no longer accessible');
    }

    const postCommitEffects: (() => void | Promise<void>)[] = [];
    const replacedIntegrationIds = new Set<string>();
    if (shares.length > 0) {
      const sourcePathConditions = shares.map((share) =>
        and(
          eq(integrationSelections.selectionKind, share.resourceKind),
          eq(integrationSelections.externalId, share.externalId),
        ),
      );
      const existingSourceOwners = await db
        .select({
          integrationId: integrationSelections.integrationId,
          selectionKind: integrationSelections.selectionKind,
          externalId: integrationSelections.externalId,
        })
        .from(integrationSelections)
        .innerJoin(integrationsTable, eq(integrationSelections.integrationId, integrationsTable.id))
        .where(
          and(
            eq(integrationsTable.teamId, teamId),
            sourcePathConditions.length === 1
              ? sourcePathConditions[0]
              : or(...sourcePathConditions),
          ),
        );
      for (const owner of existingSourceOwners) {
        replacedIntegrationIds.add(owner.integrationId);
      }
    }
    const activation = await db.transaction(async (tx) => {
      if (connection.provider === 'granola') {
        const [current] = await tx
          .select()
          .from(providerConnections)
          .where(eq(providerConnections.id, connection.id))
          .for('share');
        if (
          !current ||
          !Buffer.from(current.authSecretCiphertext).equals(
            Buffer.from(connection.authSecretCiphertext),
          )
        ) {
          throw new Error('Granola key changed; review sources and try again');
        }
        const currentShares = shares.length
          ? await tx
              .select()
              .from(teamProviderResourceShares)
              .where(
                and(
                  eq(teamProviderResourceShares.teamId, teamId),
                  inArray(
                    teamProviderResourceShares.id,
                    shares.map((share) => share.id),
                  ),
                  isNull(teamProviderResourceShares.revokedAt),
                ),
              )
              .for('share')
          : [];
        if (
          currentShares.length !== shares.length ||
          currentShares.some(
            (current) =>
              shares.find((share) => share.id === current.id)?.captureHistory !==
              current.captureHistory,
          )
        )
          throw new Error('Granola sharing changed; review sources and try again');
      }
      if (isBoardImportProvider(connection.provider)) await lockBoardImports(tx, teamId);
      const integrationRows = await tx
        .insert(integrationsTable)
        .values({
          teamId,
          connectedByUserId: connection.ownerUserId,
          providerConnectionId: connection.id,
          provider: connection.provider,
          displayName: connection.displayName,
          externalAccountId: connection.externalAccountId,
          scopes: connection.scopes ?? [],
          visibilityDefault: 'team',
          visibilityDefaultUserIds: null,
        })
        .onConflictDoUpdate({
          target: [
            integrationsTable.teamId,
            integrationsTable.provider,
            integrationsTable.externalAccountId,
          ],
          targetWhere: sql`${integrationsTable.externalAccountId} IS NOT NULL`,
          set: {
            connectedByUserId: connection.ownerUserId,
            providerConnectionId: connection.id,
            displayName: connection.displayName,
            scopes: connection.scopes ?? [],
            enabled: true,
            ...(connection.provider === 'granola'
              ? { captureGeneration: sql`${integrationsTable.captureGeneration} + 1` }
              : {}),
            lastError: null,
            updatedAt: new Date(),
          },
        })
        .returning();
      const integration = integrationRows[0];
      if (!integration) throw new Error('Failed to activate sources');
      let historyExpanded = false;
      if (supportsTeamHistory(connection.provider) && shares.length > 0) {
        const [state] = await tx
          .select({ cursor: integrationSyncState.cursor })
          .from(integrationSyncState)
          .where(
            and(
              eq(integrationSyncState.integrationId, integration.id),
              eq(integrationSyncState.resourceType, historyResource(connection.provider)),
            ),
          );
        const prior = githubHistoryCursorSchema.safeParse(state?.cursor).data;
        const previousDays = prior?.days ?? DEFAULT_GITHUB_HISTORY_DAYS;
        const days = githubHistoryDaysSchema.parse(
          input.historyDays ?? input.githubHistoryDays ?? previousDays,
        );
        if (!prior || days !== previousDays) {
          const cursor = { days, since: new Date(Date.now() - days * 86_400_000).toISOString() };
          await tx
            .insert(integrationSyncState)
            .values({
              integrationId: integration.id,
              resourceType: historyResource(connection.provider),
              cursor,
            })
            .onConflictDoUpdate({
              target: [integrationSyncState.integrationId, integrationSyncState.resourceType],
              set: { cursor },
            });
          historyExpanded = days > previousDays;
        }
      }

      const existingSelections = await tx
        .select({
          selectionKind: integrationSelections.selectionKind,
          externalId: integrationSelections.externalId,
          linkedObjectId: integrationSelections.linkedObjectId,
          createdAt: integrationSelections.createdAt,
        })
        .from(integrationSelections)
        .where(eq(integrationSelections.integrationId, integration.id));
      const priorByKey = new Map(
        existingSelections.map((row) => [`${row.selectionKind}\x00${row.externalId}`, row]),
      );
      const selectedSelectionKeys = new Set(
        shares.map((share) => `${share.resourceKind}\x00${share.externalId}`),
      );
      const addedSelectionCount = shares.filter(
        (share) => !priorByKey.has(`${share.resourceKind}\x00${share.externalId}`),
      ).length;
      const removedSelectionCount = existingSelections.filter(
        (selection) =>
          !selectedSelectionKeys.has(`${selection.selectionKind}\x00${selection.externalId}`),
      ).length;
      const previousByIntegration = new Map<string, DriveSelectionRow[]>();
      previousByIntegration.set(integration.id, existingSelections);
      const teamIntegrationRows = await tx
        .select({ id: integrationsTable.id })
        .from(integrationsTable)
        .where(eq(integrationsTable.teamId, teamId));
      const teamIntegrationIds = teamIntegrationRows.map((row) => row.id);
      const duplicateIntegrationIds = new Set<string>();
      for (const share of shares) {
        const duplicateRows = await tx
          .select({ integrationId: integrationSelections.integrationId })
          .from(integrationSelections)
          .where(
            and(
              inArray(integrationSelections.integrationId, teamIntegrationIds),
              eq(integrationSelections.selectionKind, share.resourceKind),
              eq(integrationSelections.externalId, share.externalId),
            ),
          );
        for (const duplicate of duplicateRows) {
          if (duplicate.integrationId !== integration.id) {
            replacedIntegrationIds.add(duplicate.integrationId);
            duplicateIntegrationIds.add(duplicate.integrationId);
          }
        }
      }
      for (const replacedId of duplicateIntegrationIds) {
        previousByIntegration.set(
          replacedId,
          await loadIntegrationSelectionLinks(tx as unknown as Db, replacedId),
        );
      }
      await tx
        .delete(integrationSelections)
        .where(eq(integrationSelections.integrationId, integration.id));
      for (const share of shares) {
        await tx
          .delete(integrationSelections)
          .where(
            and(
              inArray(integrationSelections.integrationId, teamIntegrationIds),
              eq(integrationSelections.selectionKind, share.resourceKind),
              eq(integrationSelections.externalId, share.externalId),
            ),
          );
      }
      if (shares.length > 0) {
        await tx.insert(integrationSelections).values(
          shares.map((share) => ({
            integrationId: integration.id,
            resourceShareId: share.id,
            selectionKind: share.resourceKind,
            externalId: share.externalId,
            externalLabel: share.externalLabel,
            linkedObjectId:
              priorByKey.get(`${share.resourceKind}\x00${share.externalId}`)?.linkedObjectId ??
              null,
            createdAt: priorByKey.get(`${share.resourceKind}\x00${share.externalId}`)?.createdAt,
          })),
        );
      }
      if (connection.provider === 'github' || connection.provider === 'sentry')
        await linkSelectedSoftwareProjects(
          tx as unknown as Db,
          teamId,
          userId,
          integration.id,
          connection.provider,
          (input) =>
            deps.createObjectInTransaction(
              tx as unknown as Db,
              { db, effects: postCommitEffects },
              input,
            ),
        );
      if (connection.provider === 'granola') {
        const activatedAt = Date.now();
        for (const share of shares) {
          if (priorByKey.has(`${share.resourceKind}\x00${share.externalId}`)) continue;
          if (!['30_days', 'new_only'].includes(share.captureHistory ?? ''))
            throw new Error('granola_capture_consent_required');
          await tx
            .insert(integrationSyncState)
            .values({
              integrationId: integration.id,
              resourceType: `granola.folder:${share.externalId}`,
              cursor: {
                createdAfter: new Date(
                  activatedAt - (share.captureHistory === '30_days' ? 30 * 86_400_000 : 0),
                ).toISOString(),
              },
            })
            .onConflictDoUpdate({
              target: [integrationSyncState.integrationId, integrationSyncState.resourceType],
              set: {
                cursor: {
                  createdAfter: new Date(
                    activatedAt - (share.captureHistory === '30_days' ? 30 * 86_400_000 : 0),
                  ).toISOString(),
                },
              },
            });
        }
      }
      await applyDriveCleanupAfterSelectionMutation(tx as unknown as Db, previousByIntegration);
      if (duplicateIntegrationIds.size && isBoardImportProvider(connection.provider)) {
        const replaced = await tx
          .select({
            provider: integrationsTable.provider,
            account: integrationsTable.externalAccountId,
          })
          .from(integrationsTable)
          .where(
            and(
              eq(integrationsTable.teamId, teamId),
              inArray(integrationsTable.id, [...duplicateIntegrationIds]),
            ),
          );
        for (const prior of replaced)
          await pauseUnavailableImports(tx, teamId, prior.provider, prior.account);
      }
      await pauseUnavailableImports(tx, teamId, connection.provider, connection.externalAccountId);
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.settings_change',
        targetType: 'integration',
        targetId: integration.id,
        targetVisibility: 'team',
        metadata: {
          field: 'active_source_paths',
          selection_count: shares.length,
          ...(supportsTeamHistory(connection.provider) && input.historyDays !== undefined
            ? { history_days: input.historyDays }
            : {}),
          ...(connection.provider === 'github' && input.githubHistoryDays !== undefined
            ? { github_history_days: input.githubHistoryDays }
            : {}),
        },
      });
      return { integration, addedSelectionCount, removedSelectionCount, historyExpanded };
    });
    for (const effect of postCommitEffects) await effect();
    const { integration, addedSelectionCount, removedSelectionCount, historyExpanded } = activation;
    await adminResolveConnectionAttention(db, teamId, {
      integrationId: integration.id,
      categories: ['needs_new_owner'],
    });
    await Promise.all(
      [...replacedIntegrationIds].map((integrationId) =>
        adminResolveConnectionAttention(db, teamId, {
          integrationId,
          categories: ['needs_new_owner'],
        }),
      ),
    );
    return { ...integration, addedSelectionCount, removedSelectionCount, historyExpanded };
  }

  async function listConnectionAttention() {
    await ensureMember();
    return db
      .select()
      .from(connectionAttention)
      .where(and(eq(connectionAttention.teamId, teamId), isNull(connectionAttention.resolvedAt)))
      .orderBy(desc(connectionAttention.lastSeenAt));
  }

  async function recordConnectionAttention(input: ConnectionAttentionInput): Promise<void> {
    await adminRecordConnectionAttention(db, teamId, input);
  }

  async function resolveConnectionAttention(input: ResolveConnectionAttentionInput): Promise<void> {
    await adminResolveConnectionAttention(db, teamId, input);
  }

  // ---------------- selections (folders / projects / repos) ----------------

  async function listSelections(integrationId: string) {
    await ensureMember();
    // Verify the integration belongs to this team before reading its selections.
    const integration = await getIntegration(integrationId);
    if (!integration) return [];
    return db
      .select()
      .from(integrationSelections)
      .where(eq(integrationSelections.integrationId, integrationId));
  }

  async function setSelections(
    integrationId: string,
    selections: { kind: string; externalId: string; label?: string | null }[],
  ): Promise<void> {
    await ensureMember('admin');
    const integration = await getIntegration(integrationId);
    if (!integration) throw new Error('Integration not found');
    const postCommitEffects: (() => void | Promise<void>)[] = [];
    // Replace strategy: simpler than diffing and idempotent on resync.
    await db.transaction(async (tx) => {
      if (isBoardImportProvider(integration.provider)) await lockBoardImports(tx, teamId);
      const existing = await tx
        .select({
          selectionKind: integrationSelections.selectionKind,
          externalId: integrationSelections.externalId,
          linkedObjectId: integrationSelections.linkedObjectId,
          createdAt: integrationSelections.createdAt,
        })
        .from(integrationSelections)
        .where(eq(integrationSelections.integrationId, integrationId));
      const priorByKey = new Map(
        existing.map((row) => [`${row.selectionKind}\x00${row.externalId}`, row]),
      );
      const nextKeys = new Set(selections.map((s) => `${s.kind}\x00${s.externalId}`));
      const dropped = existing.filter(
        (row) => !nextKeys.has(`${row.selectionKind}\x00${row.externalId}`),
      );
      if (integration.provider === 'google_drive') {
        await applyDriveSelectionCoverageCleanup(tx as unknown as Db, {
          integrationId,
          remainingSelections: selections.map((selection) => ({
            kind: selection.kind,
            externalId: selection.externalId,
            linkedObjectId:
              priorByKey.get(`${selection.kind}\x00${selection.externalId}`)?.linkedObjectId ??
              null,
          })),
          droppedSelections: dropped,
        });
      }
      await tx
        .delete(integrationSelections)
        .where(eq(integrationSelections.integrationId, integrationId));
      if (selections.length > 0) {
        await tx.insert(integrationSelections).values(
          selections.map((s) => ({
            integrationId,
            selectionKind: s.kind,
            externalId: s.externalId,
            externalLabel: s.label ?? null,
            linkedObjectId: priorByKey.get(`${s.kind}\x00${s.externalId}`)?.linkedObjectId ?? null,
            createdAt: priorByKey.get(`${s.kind}\x00${s.externalId}`)?.createdAt,
          })),
        );
      }
      if (integration.provider === 'github' || integration.provider === 'sentry')
        await linkSelectedSoftwareProjects(
          tx as unknown as Db,
          teamId,
          userId,
          integrationId,
          integration.provider,
          (input) =>
            deps.createObjectInTransaction(
              tx as unknown as Db,
              { db, effects: postCommitEffects },
              input,
            ),
        );
      await pauseUnavailableImports(
        tx,
        teamId,
        integration.provider,
        integration.externalAccountId,
      );
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.settings_change',
        targetType: 'integration',
        targetId: integrationId,
        targetVisibility: 'team',
        metadata: { field: 'selections', selection_count: selections.length },
      });
    });
    for (const effect of postCommitEffects) await effect();
  }

  async function listTeamDriveExtractCursors(
    input: {
      integrationId?: string;
      now?: Date;
      orphanOnly?: boolean;
      limit?: number;
      after?: { updatedAt: Date; id: string };
    } = {},
  ) {
    await ensureMember();
    if (input.integrationId) {
      const integration = await getIntegration(input.integrationId);
      if (!integration) return [];
    }
    return listDriveExtractCursors(db, {
      teamId,
      ...(input.integrationId ? { integrationId: input.integrationId } : {}),
      ...(input.now ? { now: input.now } : {}),
      ...(input.orphanOnly ? { orphanOnly: true } : {}),
      ...(input.limit !== undefined ? { limit: input.limit } : {}),
      ...(input.after ? { after: input.after } : {}),
    });
  }

  async function loadDriveSnapshot(integrationId: string, fileId: string) {
    const integration = await getIntegration(integrationId);
    if (!integration) return null;
    return loadLatestDriveSnapshot(db, { teamId, integrationId, fileId });
  }

  async function persistDriveSnapshot(
    integrationId: string,
    fileId: string,
    snapshot: Parameters<typeof saveDriveSnapshot>[1]['snapshot'],
  ): Promise<void> {
    const integration = await getIntegration(integrationId);
    if (!integration) return;
    await saveDriveSnapshot(db, { teamId, integrationId, fileId, snapshot });
  }

  async function removeDriveSnapshotsForFile(integrationId: string, fileId: string): Promise<void> {
    const integration = await getIntegration(integrationId);
    if (!integration) return;
    await deleteDriveFileSnapshots(db, { teamId, integrationId, fileId });
  }

  async function cleanupUncoveredDriveTrackedFilesForIntegration(
    integrationId: string,
    remainingSelections: { kind: string; externalId: string }[],
  ): Promise<void> {
    const integration = await getIntegration(integrationId);
    if (integration?.provider !== 'google_drive') return;
    await applyDriveSelectionCoverageCleanup(db, {
      integrationId,
      remainingSelections: remainingSelections.map((selection) => ({
        kind: selection.kind,
        externalId: selection.externalId,
        linkedObjectId: null,
      })),
    });
  }

  async function discardTrackedDriveFileForIntegration(
    integrationId: string,
    fileId: string,
  ): Promise<void> {
    const integration = await getIntegration(integrationId);
    if (!integration) return;
    await discardDriveTrackedFile(db, {
      teamId,
      integrationId,
      fileId,
      deleteExtractObjects: deleteDriveTransientExtractObjects,
      mode: 'cancel',
    });
  }

  async function listDriveTeamEmailDomains(): Promise<string[]> {
    await ensureMember();
    return loadTeamEmailDomains(db, teamId);
  }

  async function listDriveTrackedDescendantFileIds(integrationId: string, ancestorId: string) {
    const integration = await getIntegration(integrationId);
    if (!integration) return [];
    return loadListDriveTrackedDescendantFileIds(db, {
      teamId,
      integrationId,
      ancestorId,
    });
  }

  async function linkedObjectForDriveSelection(input: {
    integrationId: string;
    fileId: string;
    parentIds: string[];
    matchedAncestorId?: string | null;
    driveId?: string | null;
    myDriveRootId?: string | null;
  }) {
    const integration = await getIntegration(input.integrationId);
    if (!integration) return null;
    return loadLinkedObjectForDriveSelection(db, {
      teamId,
      integrationId: input.integrationId,
      fileId: input.fileId,
      parentIds: input.parentIds,
      ...(input.matchedAncestorId ? { matchedAncestorId: input.matchedAncestorId } : {}),
      ...(input.driveId ? { driveId: input.driveId } : {}),
      ...(input.myDriveRootId ? { myDriveRootId: input.myDriveRootId } : {}),
    });
  }

  async function setSelectionLinkedObject(
    integrationId: string,
    selectionId: string,
    objectId: string | null,
  ): Promise<void> {
    await ensureMember('admin');
    const integration = await getIntegration(integrationId);
    if (!integration) throw new Error('Integration not found');
    if (objectId) {
      const [object] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(
          and(
            eq(entities.id, objectId),
            eq(entities.teamId, teamId),
            integration.provider === 'notion' ? eq(entities.type, 'project') : undefined,
          ),
        )
        .limit(1);
      if (!object) throw new ObjectNotFoundError();
    }
    await db.transaction(async (tx) => {
      await setIntegrationSelectionObjectLink(tx as unknown as Db, {
        teamId,
        integrationId,
        selectionId,
        objectId,
        provider: integration.provider,
      });
      await tx.insert(auditLog).values({
        teamId,
        actorUserId: userId,
        action: 'integration.settings_change',
        targetType: 'integration',
        targetId: integrationId,
        targetVisibility: 'team',
        metadata: { field: 'selection_linked_object', selection_id: selectionId },
      });
    });
  }

  // ---------------- sync cursor ----------------

  async function loadCursor(integrationId: string, resourceType: string): Promise<unknown> {
    await ensureMember();
    const rows = await db
      .select({ cursor: integrationSyncState.cursor })
      .from(integrationSyncState)
      .where(
        and(
          eq(integrationSyncState.integrationId, integrationId),
          eq(integrationSyncState.resourceType, resourceType),
        ),
      )
      .limit(1);
    return rows[0]?.cursor ?? {};
  }

  async function saveCursor(
    integrationId: string,
    resourceType: string,
    cursor: unknown,
    status: { lastStatus?: string; lastError?: string | null } = {},
  ): Promise<void> {
    await db
      .insert(integrationSyncState)
      .values({
        integrationId,
        resourceType,
        cursor: cursor,
        lastRunAt: new Date(),
        lastStatus: status.lastStatus ?? 'ok',
        lastError: status.lastError ?? null,
      })
      .onConflictDoUpdate({
        target: [integrationSyncState.integrationId, integrationSyncState.resourceType],
        set: {
          cursor: cursor,
          lastRunAt: new Date(),
          lastStatus: status.lastStatus ?? 'ok',
          lastError: status.lastError ?? null,
          updatedAt: new Date(),
        },
      });
  }

  async function listSyncState(integrationId: string) {
    await ensureMember();
    const integration = await getIntegration(integrationId);
    if (!integration) return [];
    return db
      .select()
      .from(integrationSyncState)
      .where(eq(integrationSyncState.integrationId, integrationId));
  }

  // ---------------- audit log ----------------

  async function recordAudit(
    kind: string,
    payload: Record<string, unknown>,
    integrationId?: string | null,
  ): Promise<void> {
    await db.insert(integrationAuditLog).values({
      teamId,
      integrationId: integrationId ?? null,
      actorUserId: userId,
      kind,
      payload,
    });
  }

  async function listAudit(integrationId?: string | null, limit = 100, offset = 0) {
    // Defense in depth: the /app/team/integrations/audit page admin-gates
    // before calling, but a future caller might forget. Audit rows
    // contain provider metadata + sync error payloads that the rest of
    // the integration surface restricts to admins.
    await ensureMember('admin');
    const conditions = [eq(integrationAuditLog.teamId, teamId)];
    if (integrationId) {
      conditions.push(eq(integrationAuditLog.integrationId, integrationId));
    }
    return db
      .select()
      .from(integrationAuditLog)
      .where(and(...conditions))
      .orderBy(desc(integrationAuditLog.createdAt), desc(integrationAuditLog.id))
      .limit(limit)
      .offset(offset);
  }

  /**
   * Phase 11 — Resolve the current state of a synced external object.
   * Returns the workspace entity row (if mapped) plus the most recent
   * integration_event for that external_object_id. Used by the agent's
   * `get_integration_resource` tool.
   */
  async function getIntegrationResource(input: {
    provider: string;
    externalObjectId: string;
    historyLimit?: number;
  }): Promise<{
    entity: typeof entities.$inferSelect | null;
    history: { id: string; occurredAt: Date; eventType: string; contentText: string | null }[];
  } | null> {
    await ensureMember();
    const ent = await db
      .select()
      .from(entities)
      .where(
        and(
          eq(entities.teamId, teamId),
          sql`(${entities.metadata} ->> 'integration_provider') = ${input.provider}`,
          sql`(${entities.metadata} ->> 'integration_external_id') = ${input.externalObjectId}`,
        ),
      )
      .limit(1);
    let entity = ent[0] ?? null;
    if (!entity && isBoardImportProvider(input.provider)) {
      // Each HubSpot deal event also carries its companies. Match the account-qualified
      // record key so those links can never resolve a deal lookup to its company.
      const matches = await db
        .select()
        .from(entities)
        .where(
          and(
            eq(entities.teamId, teamId),
            isNull(entities.mergedIntoId),
            exists(
              db
                .select({ id: boardImportLinks.id })
                .from(boardImportLinks)
                .innerJoin(boardImportRules, eq(boardImportRules.id, boardImportLinks.ruleId))
                .innerJoin(boards, eq(boards.id, boardImportRules.boardId))
                .innerJoin(rawEvents, eq(rawEvents.id, boardImportLinks.sourceEventId))
                .where(
                  and(
                    eq(boardImportLinks.entityId, entities.id),
                    eq(boardImportLinks.teamId, teamId),
                    eq(boardImportRules.provider, input.provider),
                    inArray(boardImportLinks.state, ['active', 'paused']),
                    readableImportSource(userId),
                    boardImportDefinition(input.provider)?.flow === 'pipeline'
                      ? sql`${boardImportRules.externalAccountId} || ':' || ${boardImportLinks.recordKey} = ${input.externalObjectId}`
                      : sql`(${rawEvents.sourceMetadata} ->> 'external_object_id') = ${input.externalObjectId}`,
                  ),
                ),
            ),
          ),
        )
        .limit(2);
      if (matches.length === 1) entity = matches[0] ?? null;
    }
    const integrationVisibility = rawEventVisibleToUser(userId);
    const events = await db
      .select({
        id: rawEvents.id,
        occurredAt: rawEvents.occurredAt,
        eventType: sql<string>`${rawEvents.sourceMetadata} ->> 'event_type'`,
        contentText: rawEvents.contentText,
      })
      .from(rawEvents)
      .where(
        and(
          eq(rawEvents.teamId, teamId),
          eq(rawEvents.source, 'integration'),
          sql`(${rawEvents.sourceMetadata} ->> 'provider') = ${input.provider}`,
          sql`(${rawEvents.sourceMetadata} ->> 'external_object_id') = ${input.externalObjectId}`,
          integrationVisibility,
          sql`COALESCE(${rawEvents.sourceMetadata} ->> 'deleted', 'false') <> 'true'`,
        ),
      )
      .orderBy(desc(rawEvents.occurredAt))
      .limit(input.historyLimit ?? 20);
    if (!entity && events.length === 0) return null;
    return { entity, history: events };
  }

  async function resumeIntegrationHealth(id: string): Promise<ResumeIntegrationHealthResult> {
    await ensureMember('admin');
    return db.transaction(async (tx) => {
      const rows = await tx
        .select()
        .from(integrationsTable)
        .where(nativeIntegrationById(id))
        .limit(1);
      const integration = rows[0];
      if (!integration) throw new Error('Integration not found');

      const [pendingRow] = await tx
        .select({ cursor: integrationSyncState.cursor })
        .from(integrationSyncState)
        .where(
          and(
            eq(integrationSyncState.integrationId, id),
            eq(integrationSyncState.resourceType, healthResumeBackfillResourceType),
          ),
        )
        .limit(1);
      const pending = parseHealthResumeBackfillCursor(pendingRow?.cursor);
      const previousKind = isIntegrationHealthPauseKind(integration.healthPauseKind)
        ? integration.healthPauseKind
        : (pending?.previousKind ?? null);
      const previousError = integration.lastError ?? pending?.previousError ?? null;
      const firstFailedAt =
        integration.healthFirstFailedAt ??
        (pending?.firstFailedAt ? new Date(pending.firstFailedAt) : null);
      const pausedAt =
        integration.healthPausedAt ?? (pending?.pausedAt ? new Date(pending.pausedAt) : null);
      const wasPaused = Boolean(integration.healthPausedAt);
      const result: ResumeIntegrationHealthResult = {
        resumed: wasPaused,
        backfillPending: wasPaused || pending !== null,
        previousKind,
        previousError,
        firstFailedAt,
        pausedAt,
      };
      if (!result.backfillPending) return result;

      if (wasPaused) {
        const updated = await tx
          .update(integrationsTable)
          .set({ ...integrationHealthReset, updatedAt: new Date() })
          .where(and(eq(integrationsTable.id, id), eq(integrationsTable.teamId, teamId)))
          .returning({ id: integrationsTable.id });
        if (!updated[0]) throw new Error('Integration not found');
        await tx.insert(integrationAuditLog).values({
          teamId,
          integrationId: id,
          actorUserId: userId,
          kind: 'sync_resumed:health',
          payload: {
            actor: userId,
            provider: integration.provider,
            previousKind,
            firstFailedAt: firstFailedAt?.toISOString() ?? null,
            pausedAt: pausedAt?.toISOString() ?? null,
            cause: (previousError ?? 'none').replace(/\s+/g, ' ').slice(0, 200),
            providerConnectionId: integration.providerConnectionId,
          },
        });
      }

      if (!pending) {
        const cursor = healthResumeBackfillCursorFromResult(result);
        await tx
          .insert(integrationSyncState)
          .values({
            integrationId: id,
            resourceType: healthResumeBackfillResourceType,
            cursor,
            lastRunAt: new Date(),
            lastStatus: 'pending',
            lastError: null,
          })
          .onConflictDoUpdate({
            target: [integrationSyncState.integrationId, integrationSyncState.resourceType],
            set: {
              cursor,
              lastRunAt: new Date(),
              lastStatus: 'pending',
              lastError: null,
              updatedAt: new Date(),
            },
          });
      }

      return result;
    });
  }

  async function completeHealthResumeBackfill(id: string): Promise<void> {
    await ensureMember('admin');
    const integration = await getIntegration(id);
    if (!integration) throw new Error('Integration not found');
    await db
      .delete(integrationSyncState)
      .where(
        and(
          eq(integrationSyncState.integrationId, id),
          eq(integrationSyncState.resourceType, healthResumeBackfillResourceType),
        ),
      );
  }

  return {
    listIntegrations,
    getIntegration,
    getIntegrationTokens,
    listOwnedProviderConnections,
    getProviderConnection,
    getOwnedProviderConnection,
    getProviderConnectionTokens,
    upsertProviderConnection,
    prepareGranolaConnectionChange,
    changeGranolaConnection,
    deleteOwnedProviderConnection,
    createIntegration,
    updateIntegrationTokens,
    setIntegrationEnabled,
    setIntegrationVisibilityDefault,
    deleteIntegration,
    recordError,
    markSynced,
    listTeamResourceShares,
    listOwnedTeamResourceShares,
    shareProviderResources,
    revokeProviderResourceShare,
    listMondayHelperRepairSources,
    listMondayHelperRepairFollowups,
    markMondayHelperRepairFollowup,
    repairMondayHelperResources,
    activateSharedResources,
    listConnectionAttention,
    recordConnectionAttention,
    resolveConnectionAttention,
    listSelections,
    setSelections,
    setSelectionLinkedObject,
    listDriveExtractCursors: listTeamDriveExtractCursors,
    loadLatestDriveSnapshot: loadDriveSnapshot,
    saveDriveSnapshot: persistDriveSnapshot,
    deleteDriveSnapshotsForFile: removeDriveSnapshotsForFile,
    cleanupUncoveredDriveTrackedFiles: cleanupUncoveredDriveTrackedFilesForIntegration,
    discardDriveTrackedFile: discardTrackedDriveFileForIntegration,
    listTeamEmailDomains: listDriveTeamEmailDomains,
    listDriveTrackedDescendantFileIds,
    linkedObjectForDriveSelection,
    loadCursor,
    saveCursor,
    listSyncState,
    recordAudit,
    listAudit,
    getIntegrationResource,
    resumeIntegrationHealth,
    completeHealthResumeBackfill,
  };
}

function configuredBudgetAppKey(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  if (trimmed.length === 0) return undefined;
  return trimmed;
}

export function providerBudgetAppKey(provider: NativeProviderId): string {
  const env = getEnv();
  switch (provider) {
    case 'granola':
      return 'granola';
    case 'notion':
      return configuredBudgetAppKey(env.NOTION_CLIENT_ID) ?? 'notion';
    case 'hubspot':
      return configuredBudgetAppKey(env.HUBSPOT_CLIENT_ID) ?? 'hubspot';
    case 'github':
      return (
        configuredBudgetAppKey(env.GITHUB_APP_ID) ??
        configuredBudgetAppKey(env.GITHUB_APP_CLIENT_ID) ??
        'github'
      );
    case 'monday':
      return configuredBudgetAppKey(env.MONDAY_CLIENT_ID) ?? 'monday';
    case 'google_drive':
      return configuredBudgetAppKey(env.GOOGLE_CLIENT_ID) ?? 'google_drive';
    case 'linear':
      return configuredBudgetAppKey(env.LINEAR_CLIENT_ID) ?? 'linear';
    case 'slack':
      return configuredBudgetAppKey(env.SLACK_CLIENT_ID) ?? 'slack';
    case 'sentry':
      return configuredBudgetAppKey(env.SENTRY_INTEGRATION_CLIENT_ID) ?? 'sentry';
  }
}

export function providerBudgetKeyForIntegration(
  integration: Pick<IntegrationRow, 'provider' | 'externalAccountId'>,
  scope = 'requests',
  externalAccountId = integration.externalAccountId,
): ProviderBudgetKey | null {
  if (integration.provider === 'mcp' || !externalAccountId) return null;
  return {
    provider: integration.provider,
    appKey: providerBudgetAppKey(integration.provider),
    externalAccountId,
    scope,
  };
}

function githubInstallationBudgetAccountId(installationId: string): string {
  return `installation:${installationId}`;
}

function githubInstallationIdsFromTokens(tokens: Record<string, unknown> | null): string[] {
  if (!tokens) return [];
  const ids = new Set<string>();
  const currentInstallationId = tokens.github_installation_id;
  if (typeof currentInstallationId === 'string' && currentInstallationId.length > 0) {
    ids.add(currentInstallationId);
  }
  const installations = tokens.github_app_installations;
  if (Array.isArray(installations)) {
    for (const installation of installations) {
      if (!installation || typeof installation !== 'object' || Array.isArray(installation))
        continue;
      const id = (installation as { id?: unknown }).id;
      if (typeof id === 'string' && id.length > 0) ids.add(id);
      if (typeof id === 'number' && Number.isFinite(id)) ids.add(String(id));
    }
  }
  const cachedTokens = tokens.github_app_installation_tokens;
  if (cachedTokens && typeof cachedTokens === 'object' && !Array.isArray(cachedTokens)) {
    for (const id of Object.keys(cachedTokens)) {
      if (id.length > 0) ids.add(id);
    }
  }
  return [...ids].sort();
}

export function providerBudgetKeysForIntegration(
  integration: Pick<IntegrationRow, 'provider' | 'externalAccountId'>,
  scope = 'requests',
  tokens?: Record<string, unknown> | null,
): ProviderBudgetKey[] {
  const keys: ProviderBudgetKey[] = [];
  const base = providerBudgetKeyForIntegration(integration, scope);
  if (base) keys.push(base);
  if (integration.provider !== 'github') return keys;
  for (const installationId of githubInstallationIdsFromTokens(tokens ?? null)) {
    const key = providerBudgetKeyForIntegration(
      integration,
      scope,
      githubInstallationBudgetAccountId(installationId),
    );
    if (key) keys.push(key);
  }
  const seen = new Set<string>();
  return keys.filter((key) => {
    const identity = `${key.provider}\x00${key.appKey}\x00${key.externalAccountId}\x00${key.scope}`;
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export type IntegrationScope = ReturnType<typeof createIntegrationScope>;

// Lightweight admin helper used by the worker (no withTeam scope yet at
// boot). The worker resolves an integration id → its team_id → drives
// sync for that team. Membership is implicitly enforced by FK: the
// integration row's team_id is the only team it can touch.
export async function adminLoadIntegration(
  db: Db,
  integrationId: string,
): Promise<IntegrationRow | null> {
  const rows = await db
    .select()
    .from(integrationsTable)
    .where(eq(integrationsTable.id, integrationId))
    .limit(1);
  return rows[0] ?? null;
}

export async function adminListEnabledIntegrations(db: Db): Promise<IntegrationRow[]> {
  return db
    .select()
    .from(integrationsTable)
    .where(
      and(
        eq(integrationsTable.enabled, true),
        ne(integrationsTable.provider, 'mcp'),
        activeWorkspaceCondition(integrationsTable.teamId),
      ),
    );
}

export function adminDecryptTokens(row: IntegrationRow): Record<string, unknown> | null {
  if (!row.authSecretCiphertext || !row.authSecretIv || !row.authSecretTag) return null;
  return decryptJson({
    ciphertext: row.authSecretCiphertext,
    iv: row.authSecretIv,
    tag: row.authSecretTag,
  }) as Record<string, unknown>;
}

export async function adminLoadProviderConnection(
  db: Db,
  providerConnectionId: string,
): Promise<ProviderConnectionRow | null> {
  const rows = await db
    .select()
    .from(providerConnections)
    .where(eq(providerConnections.id, providerConnectionId))
    .limit(1);
  return rows[0] ?? null;
}

export function decryptProviderConnectionTokens(
  row: ProviderConnectionRow,
): Record<string, unknown> {
  return decryptJson({
    ciphertext: row.authSecretCiphertext,
    iv: row.authSecretIv,
    tag: row.authSecretTag,
  }) as Record<string, unknown>;
}

export async function adminDecryptIntegrationTokens(
  db: Db,
  row: IntegrationRow,
): Promise<Record<string, unknown> | null> {
  if (row.providerConnectionId) {
    const connection = await adminLoadProviderConnection(db, row.providerConnectionId);
    return connection ? decryptProviderConnectionTokens(connection) : null;
  }
  return adminDecryptTokens(row);
}

export async function adminPersistTokens(
  db: Db,
  integrationId: string,
  tokens: Record<string, unknown>,
): Promise<void> {
  const integration = await adminLoadIntegration(db, integrationId);
  if (integration?.providerConnectionId) {
    await adminPersistProviderConnectionTokens(db, integration.providerConnectionId, tokens);
    return;
  }
  const enc = encryptJson(tokens);
  await db
    .update(integrationsTable)
    .set({
      authSecretCiphertext: enc.ciphertext,
      authSecretIv: enc.iv,
      authSecretTag: enc.tag,
      updatedAt: new Date(),
    })
    .where(eq(integrationsTable.id, integrationId));
}

export async function adminPersistProviderConnectionTokens(
  db: Db,
  providerConnectionId: string,
  tokens: Record<string, unknown>,
): Promise<void> {
  const enc = encryptJson(tokens);
  await db
    .update(providerConnections)
    .set({
      authSecretCiphertext: enc.ciphertext,
      authSecretIv: enc.iv,
      authSecretTag: enc.tag,
      lastError: null,
      updatedAt: new Date(),
    })
    .where(eq(providerConnections.id, providerConnectionId));
}

/** Keep ordinary persistence and serialized refresh bound to the same credential owner. */
export function adminProviderConnectionCredentialContext(
  db: Db,
  id: string,
): ResourceAccessContext {
  return {
    persistTokens: (fresh) => adminPersistProviderConnectionTokens(db, id, fresh),
    refreshTokens: (refresh) => adminRefreshProviderConnectionTokens(db, id, refresh),
  };
}

export function adminIntegrationCredentialContext(db: Db, id: string): ResourceAccessContext {
  return {
    persistTokens: (fresh) => adminPersistTokens(db, id, fresh),
    refreshTokens: (refresh) => adminRefreshIntegrationTokens(db, id, refresh),
  };
}

export async function adminRefreshProviderConnectionTokens(
  db: Db,
  id: string,
  refresh: (current: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(providerConnections)
      .where(eq(providerConnections.id, id))
      .for('update');
    if (!row) throw new Error('Provider connection deleted');
    const fresh = await refresh(decryptProviderConnectionTokens(row));
    await adminPersistProviderConnectionTokens(tx as unknown as Db, id, fresh);
    return fresh;
  });
}

export async function adminRefreshIntegrationTokens(
  db: Db,
  id: string,
  refresh: (current: Record<string, unknown>) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const integration = await adminLoadIntegration(db, id);
  if (!integration) throw new Error('Integration deleted');
  if (integration.providerConnectionId)
    return adminRefreshProviderConnectionTokens(db, integration.providerConnectionId, refresh);
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(integrationsTable)
      .where(eq(integrationsTable.id, id))
      .for('update');
    if (!row || row.providerConnectionId) throw new Error('Integration connection changed; retry');
    const current = adminDecryptTokens(row);
    if (!current) throw new Error('No tokens — reconnect required');
    const fresh = await refresh(current);
    await adminPersistTokens(tx as unknown as Db, id, fresh);
    return fresh;
  });
}

export async function adminVerifyTeamMember(
  db: Db,
  teamId: string,
  userId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: teamMembers.userId })
    .from(teamMembers)
    .where(
      and(
        eq(teamMembers.teamId, teamId),
        eq(teamMembers.userId, userId),
        isNull(teamMembers.removedAt),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

export async function adminRecordAudit(
  db: Db,
  teamId: string,
  kind: string,
  payload: Record<string, unknown>,
  opts: { integrationId?: string | null; actorUserId?: string | null } = {},
): Promise<void> {
  await db.insert(integrationAuditLog).values({
    teamId,
    integrationId: opts.integrationId ?? null,
    actorUserId: opts.actorUserId ?? null,
    kind,
    payload,
  });
}

export async function adminSaveCursor(
  db: Db,
  integrationId: string,
  resourceType: string,
  cursor: unknown,
  status: { lastStatus?: string; lastError?: string | null } = {},
): Promise<void> {
  await db
    .insert(integrationSyncState)
    .values({
      integrationId,
      resourceType,
      cursor: cursor,
      lastRunAt: new Date(),
      lastStatus: status.lastStatus ?? 'ok',
      lastError: status.lastError ?? null,
    })
    .onConflictDoUpdate({
      target: [integrationSyncState.integrationId, integrationSyncState.resourceType],
      set: {
        cursor: cursor,
        lastRunAt: new Date(),
        lastStatus: status.lastStatus ?? 'ok',
        lastError: status.lastError ?? null,
        updatedAt: new Date(),
      },
    });
}

export async function adminLoadCursor(
  db: Db,
  integrationId: string,
  resourceType: string,
): Promise<unknown> {
  const rows = await db
    .select({ cursor: integrationSyncState.cursor })
    .from(integrationSyncState)
    .where(
      and(
        eq(integrationSyncState.integrationId, integrationId),
        eq(integrationSyncState.resourceType, resourceType),
      ),
    )
    .limit(1);
  return rows[0]?.cursor ?? {};
}

export async function adminMarkSynced(
  db: Db,
  integrationId: string,
  options: { clearError?: boolean } = {},
): Promise<void> {
  await db
    .update(integrationsTable)
    .set({
      lastSyncedAt: new Date(),
      ...(options.clearError === false ? {} : { lastError: null }),
      updatedAt: new Date(),
    })
    .where(eq(integrationsTable.id, integrationId));
}

export interface IntegrationSyncCursorCheckpoint {
  resourceType: string;
  cursor: unknown;
  status?: { lastStatus?: string; lastError?: string | null };
}

export interface CommitIntegrationSyncCheckpointInput {
  integrationId: string;
  expectedCaptureGeneration?: number;
  /** The final checkpoint for each resource touched during this provider run. */
  cursors: readonly IntegrationSyncCursorCheckpoint[];
  /** Every durable provider-page handoff produced by this provider run. */
  continuations?: readonly SyncContinuation[];
  /** Update integration health only after cursor and outbox writes succeed. */
  markSynced?: { clearError?: boolean };
}

export async function adminRecordError(
  db: Db,
  integrationId: string,
  error: string,
): Promise<void> {
  await db
    .update(integrationsTable)
    .set({ lastError: error, updatedAt: new Date() })
    .where(eq(integrationsTable.id, integrationId));
}

function attentionTargetConditions(
  input: ResolveConnectionAttentionInput,
  options: { exact?: boolean } = {},
) {
  const conditions = [];
  if (input.providerConnectionId !== undefined || options.exact) {
    conditions.push(
      input.providerConnectionId
        ? eq(connectionAttention.providerConnectionId, input.providerConnectionId)
        : isNull(connectionAttention.providerConnectionId),
    );
  }
  if (input.integrationId !== undefined || options.exact) {
    conditions.push(
      input.integrationId
        ? eq(connectionAttention.integrationId, input.integrationId)
        : isNull(connectionAttention.integrationId),
    );
  }
  if (input.resourceShareId !== undefined || options.exact) {
    conditions.push(
      input.resourceShareId
        ? eq(connectionAttention.resourceShareId, input.resourceShareId)
        : isNull(connectionAttention.resourceShareId),
    );
  }
  return conditions;
}

export async function adminResolveConnectionAttention(
  db: Db,
  teamId: string,
  input: ResolveConnectionAttentionInput,
): Promise<void> {
  const conditions = [
    eq(connectionAttention.teamId, teamId),
    isNull(connectionAttention.resolvedAt),
    ...attentionTargetConditions(input),
  ];
  if (input.categories && input.categories.length > 0) {
    conditions.push(inArray(connectionAttention.category, input.categories));
  }
  await db
    .update(connectionAttention)
    .set({ resolvedAt: new Date(), lastSeenAt: new Date() })
    .where(and(...conditions));
}

export async function adminResolveProviderConnectionAttention(
  db: Db,
  providerConnectionId: string,
  categories: ConnectionAttentionInput['category'][],
  teamIds?: string[],
): Promise<void> {
  await db
    .update(connectionAttention)
    .set({ resolvedAt: new Date(), lastSeenAt: new Date() })
    .where(
      and(
        eq(connectionAttention.providerConnectionId, providerConnectionId),
        isNull(connectionAttention.resolvedAt),
        teamIds ? inArray(connectionAttention.teamId, teamIds) : undefined,
        inArray(connectionAttention.category, categories),
      ),
    );
}

export async function adminResetTransientSyncFailures(
  db: Db,
  integrationId: string,
): Promise<void> {
  await adminSaveCursor(
    db,
    integrationId,
    transientSyncResourceType,
    { transient_failure_count: 0 },
    { lastStatus: 'ok', lastError: null },
  );
}

export async function adminResetIntegrationHealth(db: Db, integrationId: string): Promise<void> {
  await db
    .update(integrationsTable)
    .set({ ...integrationHealthReset, updatedAt: new Date() })
    .where(eq(integrationsTable.id, integrationId));
}

export interface IntegrationHealthFailureResult {
  consecutiveFailures: number;
  firstFailedAt: Date;
  paused: boolean;
  newlyPaused: boolean;
  pauseKind: IntegrationHealthPauseKind;
}

export async function adminRecordCountedHealthFailure(
  db: Db,
  integrationId: string,
  input: {
    kind: IntegrationHealthPauseKind;
    error: string;
    now?: Date;
    pauseAfterMs?: number;
  },
): Promise<IntegrationHealthFailureResult> {
  const now = input.now ?? new Date();
  const pauseAfterMs =
    input.pauseAfterMs ??
    integrationHealthPauseAfterMs(getEnv().INTEGRATION_HEALTH_PAUSE_AFTER_HOURS);
  const integration = await adminLoadIntegration(db, integrationId);
  if (!integration) {
    throw new Error(`integration not found: ${integrationId}`);
  }
  const existingKind = isIntegrationHealthPauseKind(integration.healthPauseKind)
    ? integration.healthPauseKind
    : input.kind;
  if (integration.healthPausedAt) {
    return {
      consecutiveFailures: integration.healthConsecutiveFailures,
      firstFailedAt: integration.healthFirstFailedAt ?? now,
      paused: true,
      newlyPaused: false,
      pauseKind: existingKind,
    };
  }
  const consecutiveFailures = integration.healthConsecutiveFailures + 1;
  const firstFailedAt = integration.healthFirstFailedAt ?? now;
  const shouldPause =
    consecutiveFailures >= INTEGRATION_HEALTH_PAUSE_MIN_FAILURES &&
    now.getTime() - firstFailedAt.getTime() >= pauseAfterMs;
  await db
    .update(integrationsTable)
    .set({
      healthConsecutiveFailures: consecutiveFailures,
      healthFirstFailedAt: firstFailedAt,
      ...(shouldPause
        ? { healthPausedAt: now, healthPauseKind: input.kind }
        : { healthPausedAt: null, healthPauseKind: null }),
      updatedAt: now,
    })
    .where(eq(integrationsTable.id, integrationId));
  if (shouldPause) {
    try {
      await notifyHealthPauseOwnerOnce(db, integration, input.kind, input.error, now);
    } catch (err) {
      log.warn({ err, integrationId }, 'health pause owner notify failed');
    }
  }
  return {
    consecutiveFailures,
    firstFailedAt,
    paused: shouldPause,
    newlyPaused: shouldPause,
    pauseKind: input.kind,
  };
}

/** Worker-only unscoped health-pause reset. Web callers must use `scope.integrations.resumeIntegrationHealth`. */
export async function adminResumeIntegrationHealth(
  db: Db,
  integrationId: string,
): Promise<ResumeIntegrationHealthResult> {
  const integration = await adminLoadIntegration(db, integrationId);
  if (!integration) {
    throw new Error(`integration not found: ${integrationId}`);
  }
  const previousKind = isIntegrationHealthPauseKind(integration.healthPauseKind)
    ? integration.healthPauseKind
    : null;
  const result: ResumeIntegrationHealthResult = {
    resumed: Boolean(integration.healthPausedAt),
    backfillPending: false,
    previousKind,
    previousError: integration.lastError,
    firstFailedAt: integration.healthFirstFailedAt,
    pausedAt: integration.healthPausedAt,
  };
  if (!integration.healthPausedAt) return result;
  await adminResetIntegrationHealth(db, integrationId);
  return result;
}

async function notifyHealthPauseOwnerOnce(
  db: Db,
  integration: IntegrationRow,
  kind: IntegrationHealthPauseKind,
  error: string,
  now: Date,
): Promise<void> {
  if (integration.healthOwnerNotifiedAt) return;
  let ownerUserId: string | null = null;
  if (integration.providerConnectionId) {
    const connection = await adminLoadProviderConnection(db, integration.providerConnectionId);
    if (connection) {
      const stillMember = await adminVerifyTeamMember(
        db,
        integration.teamId,
        connection.ownerUserId,
      );
      if (stillMember) ownerUserId = connection.ownerUserId;
    }
  }
  if (!ownerUserId && integration.connectedByUserId) {
    const stillMember = await adminVerifyTeamMember(
      db,
      integration.teamId,
      integration.connectedByUserId,
    );
    if (stillMember) ownerUserId = integration.connectedByUserId;
  }
  if (!ownerUserId) {
    const [owner] = await db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, integration.teamId),
          isNull(teamMembers.removedAt),
          eq(teamMembers.role, 'owner'),
        ),
      )
      .limit(1);
    ownerUserId = owner?.userId ?? null;
  }
  await db
    .update(integrationsTable)
    .set({ healthOwnerNotifiedAt: now, updatedAt: now })
    .where(eq(integrationsTable.id, integration.id));
  if (!ownerUserId) return;
  const summary = `${formatHealthPauseNotice({
    provider: integration.provider,
    kind,
    firstFailedAt: integration.healthFirstFailedAt ?? now,
    now,
  })} ${error.slice(0, 180)}`.trim();
  await db.insert(notifications).values({
    teamId: integration.teamId,
    userId: ownerUserId,
    kind: 'connection_attention',
    summary,
    payload: {
      category:
        kind === 'auth'
          ? 'needs_reconnect'
          : kind === 'access_revoked'
            ? 'access_revoked'
            : 'sync_error',
      provider_connection_id: integration.providerConnectionId ?? null,
      integration_id: integration.id,
      pause_kind: kind,
    },
  });
  const [teamRow] = await db
    .select({ name: teams.name })
    .from(teams)
    .where(eq(teams.id, integration.teamId))
    .limit(1);
  const [recipient] = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(eq(users.id, ownerUserId))
    .limit(1);
  if (!recipient) return;
  try {
    await sendMessage(
      'connection_attention',
      {
        to: recipient.email,
        teamName: teamRow?.name ?? 'Timeline',
        summary,
        actionUrl: `${process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'https://thetimeline.cc'}/app/connections/sources`,
      },
      {
        db,
        teamId: integration.teamId,
        userId: recipient.id,
        dedupeKey: healthPauseNotificationDedupeKey(integration.id, now),
        metadata: {
          integrationId: integration.id,
          pauseKind: kind,
          providerConnectionId: integration.providerConnectionId ?? '',
        },
      },
    );
  } catch (err) {
    log.warn(
      { err, integrationId: integration.id, ownerUserId },
      'health pause owner email failed',
    );
  }
}

export async function adminLoadIntegrationSyncPause(
  db: Db,
  integrationId: string,
): Promise<{ retryAt: Date; reason: string } | null> {
  const cursor = (await adminLoadCursor(db, integrationId, transientSyncResourceType)) as {
    [githubRateLimitedUntilKey]?: unknown;
    sync_pause_reason?: unknown;
  };
  const value = cursor[githubRateLimitedUntilKey];
  if (typeof value !== 'string') return null;
  const retryAt = new Date(value);
  if (Number.isNaN(retryAt.getTime()) || retryAt.getTime() <= Date.now()) return null;
  return {
    retryAt,
    reason: typeof cursor.sync_pause_reason === 'string' ? cursor.sync_pause_reason : 'rate_limit',
  };
}

export async function adminRecordIntegrationSyncPause(
  db: Db,
  integrationId: string,
  input: { retryAt: Date; reason: string; error: string },
): Promise<void> {
  const cursor = (await adminLoadCursor(db, integrationId, transientSyncResourceType)) as {
    transient_failure_count?: unknown;
  };
  await adminSaveCursor(
    db,
    integrationId,
    transientSyncResourceType,
    {
      ...cursor,
      [githubRateLimitedUntilKey]: input.retryAt.toISOString(),
      sync_pause_reason: input.reason,
    },
    { lastStatus: 'rate_limited', lastError: input.error },
  );
}

export interface ClaimedIntegrationSyncContinuation {
  /** Stable identity shared with BullMQ; a replay of this row is idempotent. */
  handoffId: string;
  /** Opaque lease ownership token required to acknowledge or release the row. */
  claimToken: string;
  continuation: SyncContinuation;
}

function continuationTargetKey(continuation: SyncContinuation): string {
  return [continuation.resourceType, continuation.externalId, continuation.surface ?? ''].join(
    '\u0000',
  );
}

function normalizedPendingContinuations(
  continuations: readonly SyncContinuation[],
): SyncContinuation[] {
  const byTarget = new Map<string, SyncContinuation>();
  for (const continuation of continuations) {
    if (!continuation.resourceType || !continuation.externalId) continue;
    const key = continuationTargetKey(continuation);
    const existing = byTarget.get(key);
    if (!existing) {
      byTarget.set(key, continuation);
      continue;
    }
    const retryAt =
      !existing.retryAt || (continuation.retryAt && continuation.retryAt > existing.retryAt)
        ? continuation.retryAt
        : existing.retryAt;
    byTarget.set(key, {
      ...existing,
      ...(retryAt ? { retryAt } : {}),
      continuationAttempt: Math.max(
        existing.continuationAttempt ?? 0,
        continuation.continuationAttempt ?? 0,
      ),
    });
  }
  return [...byTarget.values()];
}

function normalizedCursorCheckpoints(
  checkpoints: readonly IntegrationSyncCursorCheckpoint[],
): IntegrationSyncCursorCheckpoint[] {
  const byResourceType = new Map<string, IntegrationSyncCursorCheckpoint>();
  for (const checkpoint of checkpoints) {
    if (checkpoint.resourceType) byResourceType.set(checkpoint.resourceType, checkpoint);
  }
  return [...byResourceType.values()];
}

async function stagePendingIntegrationSyncContinuations(
  db: Db,
  integrationId: string,
  continuations: readonly SyncContinuation[],
): Promise<void> {
  const normalized = normalizedPendingContinuations(continuations);
  if (normalized.length === 0) return;
  const now = new Date();
  await db
    .insert(integrationSyncContinuationHandoffs)
    .values(
      normalized.map((continuation) => ({
        integrationId,
        resourceType: continuation.resourceType,
        externalId: continuation.externalId,
        surface: continuation.surface ?? '',
        retryAt: continuation.retryAt ?? null,
        continuationAttempt: continuation.continuationAttempt ?? 0,
      })),
    )
    .onConflictDoUpdate({
      target: [
        integrationSyncContinuationHandoffs.integrationId,
        integrationSyncContinuationHandoffs.resourceType,
        integrationSyncContinuationHandoffs.externalId,
        integrationSyncContinuationHandoffs.surface,
      ],
      set: {
        retryAt: sql`GREATEST(${integrationSyncContinuationHandoffs.retryAt}, excluded.retry_at)`,
        continuationAttempt: sql`GREATEST(${integrationSyncContinuationHandoffs.continuationAttempt}, excluded.continuation_attempt)`,
        updatedAt: now,
      },
    });
}

/**
 * Transactionally stage continuation handoffs before Redis is contacted. The
 * target unique index merges concurrent failures without losing a later rate
 * deadline or a capped lock-contention attempt.
 */
export async function adminRecordPendingIntegrationSyncContinuations(
  db: Db,
  integrationId: string,
  continuations: readonly SyncContinuation[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await stagePendingIntegrationSyncContinuations(
      tx as unknown as Db,
      integrationId,
      continuations,
    );
  });
}

/**
 * Commits a provider run's durable recovery boundary. A continuation never
 * becomes visible without the cursor that describes where it resumes, and an
 * integration cannot report a successful sync before both are committed.
 */
export async function adminCommitIntegrationSyncCheckpoint(
  db: Db,
  input: CommitIntegrationSyncCheckpointInput,
): Promise<void> {
  await db.transaction(async (tx) => {
    const transactionDb = tx as unknown as Db;
    if (input.expectedCaptureGeneration !== undefined) {
      const [current] = await tx
        .select({
          enabled: integrationsTable.enabled,
          generation: integrationsTable.captureGeneration,
        })
        .from(integrationsTable)
        .where(eq(integrationsTable.id, input.integrationId))
        .for('update');
      if (!current?.enabled || current.generation !== input.expectedCaptureGeneration)
        throw new Error('granola_capture_settings_changed');
    }
    for (const checkpoint of normalizedCursorCheckpoints(input.cursors)) {
      await adminSaveCursor(
        transactionDb,
        input.integrationId,
        checkpoint.resourceType,
        checkpoint.cursor,
        checkpoint.status,
      );
    }
    await stagePendingIntegrationSyncContinuations(
      transactionDb,
      input.integrationId,
      input.continuations ?? [],
    );
    if (input.markSynced) {
      await adminMarkSynced(transactionDb, input.integrationId, input.markSynced);
    }
  });
}

/**
 * Lease (but never delete) available continuation rows. A crashed worker
 * leaves the row visible again after the lease instead of dropping work between
 * the Postgres claim and a Redis enqueue.
 */
export async function adminClaimPendingIntegrationSyncContinuations(
  db: Db,
  integrationId: string,
): Promise<ClaimedIntegrationSyncContinuation[]> {
  const claimToken = randomUUID();
  const now = new Date();
  const leaseExpiresAt = new Date(now.getTime() + integrationSyncContinuationHandoffLeaseMs);
  return db.transaction(async (tx) => {
    const rows = await tx
      .select({
        id: integrationSyncContinuationHandoffs.id,
        resourceType: integrationSyncContinuationHandoffs.resourceType,
        externalId: integrationSyncContinuationHandoffs.externalId,
        surface: integrationSyncContinuationHandoffs.surface,
        retryAt: integrationSyncContinuationHandoffs.retryAt,
        continuationAttempt: integrationSyncContinuationHandoffs.continuationAttempt,
      })
      .from(integrationSyncContinuationHandoffs)
      .where(
        and(
          eq(integrationSyncContinuationHandoffs.integrationId, integrationId),
          or(
            isNull(integrationSyncContinuationHandoffs.leaseExpiresAt),
            lte(integrationSyncContinuationHandoffs.leaseExpiresAt, now),
          ),
        ),
      )
      .limit(integrationSyncContinuationHandoffClaimLimit)
      .for('update', { skipLocked: true });
    if (rows.length === 0) return [];
    await tx
      .update(integrationSyncContinuationHandoffs)
      .set({ claimToken, leaseExpiresAt, updatedAt: now })
      .where(
        inArray(
          integrationSyncContinuationHandoffs.id,
          rows.map((row) => row.id),
        ),
      );
    return rows.map((row) => ({
      handoffId: row.id,
      claimToken,
      continuation: {
        resourceType: row.resourceType,
        externalId: row.externalId,
        ...(row.surface ? { surface: row.surface } : {}),
        ...(row.retryAt ? { retryAt: row.retryAt } : {}),
        ...(row.continuationAttempt > 0 ? { continuationAttempt: row.continuationAttempt } : {}),
      },
    }));
  });
}

/** Returns true while another worker owns a live continuation lease. */
export async function adminHasPendingIntegrationSyncContinuations(
  db: Db,
  integrationId: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: integrationSyncContinuationHandoffs.id })
    .from(integrationSyncContinuationHandoffs)
    .where(eq(integrationSyncContinuationHandoffs.integrationId, integrationId))
    .limit(1);
  return rows.length > 0;
}

/** Delete only the exact lease after BullMQ accepted its stable handoff id. */
export async function adminAcknowledgePendingIntegrationSyncContinuation(
  db: Db,
  handoffId: string,
  claimToken: string,
): Promise<boolean> {
  const rows = await db
    .delete(integrationSyncContinuationHandoffs)
    .where(
      and(
        eq(integrationSyncContinuationHandoffs.id, handoffId),
        eq(integrationSyncContinuationHandoffs.claimToken, claimToken),
      ),
    )
    .returning({ id: integrationSyncContinuationHandoffs.id });
  return rows.length === 1;
}

/** Release a known failed/ambiguous handoff for immediate safe replay. */
export async function adminReleasePendingIntegrationSyncContinuation(
  db: Db,
  handoffId: string,
  claimToken: string,
): Promise<boolean> {
  const rows = await db
    .update(integrationSyncContinuationHandoffs)
    .set({ claimToken: null, leaseExpiresAt: null, updatedAt: new Date() })
    .where(
      and(
        eq(integrationSyncContinuationHandoffs.id, handoffId),
        eq(integrationSyncContinuationHandoffs.claimToken, claimToken),
      ),
    )
    .returning({ id: integrationSyncContinuationHandoffs.id });
  return rows.length === 1;
}

export async function adminLoadProviderBudgetPause(
  db: Db,
  input: Omit<ProviderBudgetKey, 'scope'>,
): Promise<{ retryAt: Date; reason: string; scope: string } | null> {
  const rows = await db
    .select({
      pausedUntil: integrationProviderBudgets.pausedUntil,
      reason: integrationProviderBudgets.reason,
      scope: integrationProviderBudgets.scope,
    })
    .from(integrationProviderBudgets)
    .where(
      and(
        eq(integrationProviderBudgets.provider, input.provider),
        eq(integrationProviderBudgets.appKey, input.appKey),
        eq(integrationProviderBudgets.externalAccountId, input.externalAccountId),
        sql`${integrationProviderBudgets.pausedUntil} > now()`,
      ),
    )
    .orderBy(desc(integrationProviderBudgets.pausedUntil))
    .limit(1);
  const row = rows[0];
  if (!row?.pausedUntil) return null;
  return {
    retryAt: row.pausedUntil,
    reason: row.reason ?? 'provider_budget_paused',
    scope: row.scope,
  };
}

export async function adminRecordProviderBudgetPause(
  db: Db,
  key: ProviderBudgetKey,
  input: {
    pausedUntil: Date;
    reason: string;
    remaining?: number | null;
    limit?: number | null;
    resetAt?: Date | null;
  },
): Promise<void> {
  await db
    .insert(integrationProviderBudgets)
    .values({
      provider: key.provider,
      appKey: key.appKey,
      externalAccountId: key.externalAccountId,
      scope: key.scope,
      remaining: input.remaining ?? null,
      limit: input.limit ?? null,
      resetAt: input.resetAt ?? input.pausedUntil,
      pausedUntil: input.pausedUntil,
      reason: input.reason,
      lastObservedAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        integrationProviderBudgets.provider,
        integrationProviderBudgets.appKey,
        integrationProviderBudgets.externalAccountId,
        integrationProviderBudgets.scope,
      ],
      set: {
        remaining: input.remaining ?? null,
        limit: input.limit ?? null,
        resetAt: input.resetAt ?? input.pausedUntil,
        pausedUntil: input.pausedUntil,
        reason: input.reason,
        lastObservedAt: new Date(),
        updatedAt: new Date(),
      },
    });
}

export async function adminRecordTransientSyncFailure(
  db: Db,
  integrationId: string,
  error: string,
): Promise<{ count: number; shouldCreateAttention: boolean }> {
  const cursor = (await adminLoadCursor(db, integrationId, transientSyncResourceType)) as {
    transient_failure_count?: unknown;
  };
  const prior =
    typeof cursor.transient_failure_count === 'number' ? cursor.transient_failure_count : 0;
  const count = prior + 1;
  await adminSaveCursor(
    db,
    integrationId,
    transientSyncResourceType,
    { transient_failure_count: count },
    { lastStatus: 'failed', lastError: error },
  );
  return {
    count,
    shouldCreateAttention: count >= transientSyncAttentionThreshold,
  };
}

export async function adminRecordConnectionAttention(
  db: Db,
  teamId: string,
  input: ConnectionAttentionInput,
): Promise<void> {
  const target: ResolveConnectionAttentionInput = {
    providerConnectionId: input.providerConnectionId,
    integrationId: input.integrationId,
    resourceShareId: input.resourceShareId,
  };
  const conditions = [
    eq(connectionAttention.teamId, teamId),
    eq(connectionAttention.category, input.category),
    isNull(connectionAttention.resolvedAt),
    ...attentionTargetConditions(target, { exact: true }),
  ];
  const existing = await db
    .select({ id: connectionAttention.id, lastEmailedAt: connectionAttention.lastEmailedAt })
    .from(connectionAttention)
    .where(and(...conditions))
    .limit(1);
  const existingRow = existing[0];
  if (existingRow) {
    await db
      .update(connectionAttention)
      .set({ summary: input.summary, lastSeenAt: new Date() })
      .where(eq(connectionAttention.id, existingRow.id));
  } else {
    await adminResolveConnectionAttention(db, teamId, {
      ...target,
      categories: connectionAttentionCategory.enumValues.filter(
        (category) => category !== input.category,
      ),
    });
    const shouldEmail = await shouldEmailConnectionAttention(db, teamId, input);
    const inserted = await db
      .insert(connectionAttention)
      .values({
        teamId,
        providerConnectionId: input.providerConnectionId ?? null,
        integrationId: input.integrationId ?? null,
        resourceShareId: input.resourceShareId ?? null,
        category: input.category,
        summary: input.summary,
      })
      .onConflictDoNothing()
      .returning({ id: connectionAttention.id });
    const attentionId = inserted[0]?.id ?? null;
    if (attentionId) {
      await notifyConnectionAttentionActors(db, teamId, input, attentionId, shouldEmail);
    } else {
      await db
        .update(connectionAttention)
        .set({ summary: input.summary, lastSeenAt: new Date() })
        .where(and(...conditions));
    }
  }
}

async function notifyConnectionAttentionActors(
  db: Db,
  teamId: string,
  input: ConnectionAttentionInput,
  attentionId: string | null,
  shouldEmail: boolean,
): Promise<void> {
  const recipients = new Set<string>();
  if (
    (input.category === 'needs_reconnect' ||
      input.category === 'access_changed' ||
      input.category === 'access_revoked') &&
    input.providerConnectionId
  ) {
    const connection = await adminLoadProviderConnection(db, input.providerConnectionId);
    if (connection) recipients.add(connection.ownerUserId);
  }
  if (
    input.category === 'needs_new_owner' ||
    input.category === 'sync_error' ||
    input.category === 'webhook_degraded'
  ) {
    const admins = await db
      .select({ userId: teamMembers.userId })
      .from(teamMembers)
      .where(
        and(
          eq(teamMembers.teamId, teamId),
          isNull(teamMembers.removedAt),
          or(eq(teamMembers.role, 'owner'), eq(teamMembers.role, 'admin')),
        ),
      );
    for (const admin of admins) recipients.add(admin.userId);
  }
  if (recipients.size === 0) return;
  await db.insert(notifications).values(
    [...recipients].map((recipient) => ({
      teamId,
      userId: recipient,
      kind: 'connection_attention' as const,
      summary: input.summary,
      payload: {
        category: input.category,
        provider_connection_id: input.providerConnectionId ?? null,
        integration_id: input.integrationId ?? null,
        resource_share_id: input.resourceShareId ?? null,
      },
    })),
  );
  if (shouldEmail) {
    await emailConnectionAttentionActors(db, teamId, input, [...recipients], attentionId);
  }
}

async function shouldEmailConnectionAttention(
  db: Db,
  teamId: string,
  input: ConnectionAttentionInput,
): Promise<boolean> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const rows = await db
    .select({ lastEmailedAt: connectionAttention.lastEmailedAt })
    .from(connectionAttention)
    .where(
      and(
        eq(connectionAttention.teamId, teamId),
        eq(connectionAttention.category, input.category),
        ...attentionTargetConditions(
          {
            providerConnectionId: input.providerConnectionId,
            integrationId: input.integrationId,
            resourceShareId: input.resourceShareId,
          },
          { exact: true },
        ),
      ),
    )
    .orderBy(desc(connectionAttention.lastSeenAt))
    .limit(10);
  return !rows.some((row) => row.lastEmailedAt && row.lastEmailedAt > since);
}

async function emailConnectionAttentionActors(
  db: Db,
  teamId: string,
  input: ConnectionAttentionInput,
  recipientIds: string[],
  attentionId: string | null,
): Promise<void> {
  if (!attentionId || recipientIds.length === 0) return;
  const [teamRow] = await db
    .select({ name: teams.name })
    .from(teams)
    .where(eq(teams.id, teamId))
    .limit(1);
  const recipients = await db
    .select({ id: users.id, email: users.email })
    .from(users)
    .where(inArray(users.id, recipientIds));
  const actionUrl = `${process.env.AUTH_URL ?? process.env.NEXTAUTH_URL ?? 'https://thetimeline.cc'}/app/connections/sources`;
  const results = await Promise.all(
    recipients.map((recipient) =>
      sendMessage(
        'connection_attention',
        {
          to: recipient.email,
          teamName: teamRow?.name ?? 'Timeline',
          summary: input.summary,
          actionUrl,
        },
        {
          db,
          teamId,
          userId: recipient.id,
          dedupeKey: `connection_attention:${attentionId}:${recipient.id}`,
          metadata: {
            attentionId,
            category: input.category,
            providerConnectionId: input.providerConnectionId ?? '',
            integrationId: input.integrationId ?? '',
            resourceShareId: input.resourceShareId ?? '',
          },
        },
      ),
    ),
  );
  if (results.some((result) => result.ok)) {
    await db
      .update(connectionAttention)
      .set({ lastEmailedAt: new Date() })
      .where(eq(connectionAttention.id, attentionId));
  }
}

export async function adminListSelections(
  db: Db,
  integrationId: string,
): Promise<
  {
    kind: string;
    externalId: string;
    label: string | null;
    linkedObjectId: string | null;
    selectedAt?: Date;
  }[]
> {
  const rows = await db
    .select()
    .from(integrationSelections)
    .where(eq(integrationSelections.integrationId, integrationId));
  return rows.map((r) => ({
    kind: r.selectionKind,
    externalId: r.externalId,
    label: r.externalLabel,
    linkedObjectId: r.linkedObjectId,
    selectedAt: r.createdAt,
  }));
}

function rowToWebhookSubscription(
  row: typeof integrationWebhookSubscriptions.$inferSelect,
): WebhookSubscription {
  return {
    ...(row.signingSecretCiphertext && row.signingSecretIv && row.signingSecretTag
      ? {
          signingSecret: {
            ciphertext: row.signingSecretCiphertext,
            iv: row.signingSecretIv,
            tag: row.signingSecretTag,
          },
        }
      : {}),
    externalSubscriptionId: row.externalSubscriptionId,
    resourceKind: row.resourceKind,
    externalResourceId: row.externalResourceId,
    eventType: row.eventType,
    expiresAt: row.expiresAt,
  };
}

async function upsertIntegrationWebhookSubscriptions(
  db: Db,
  integration: IntegrationRow,
  subscriptions: WebhookSubscription[],
): Promise<void> {
  if (subscriptions.length === 0) return;
  await db
    .insert(integrationWebhookSubscriptions)
    .values(
      subscriptions.map((subscription) => ({
        integrationId: integration.id,
        providerConnectionId: integration.providerConnectionId,
        provider: integration.provider,
        signingSecretCiphertext: subscription.signingSecret?.ciphertext ?? null,
        signingSecretIv: subscription.signingSecret?.iv ?? null,
        signingSecretTag: subscription.signingSecret?.tag ?? null,
        externalSubscriptionId: subscription.externalSubscriptionId ?? null,
        resourceKind: subscription.resourceKind,
        externalResourceId: subscription.externalResourceId,
        eventType: subscription.eventType,
        expiresAt: subscription.expiresAt ?? null,
        status: 'active',
        lastVerifiedAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })),
    )
    .onConflictDoUpdate({
      target: [
        integrationWebhookSubscriptions.provider,
        integrationWebhookSubscriptions.integrationId,
        integrationWebhookSubscriptions.resourceKind,
        integrationWebhookSubscriptions.externalResourceId,
        integrationWebhookSubscriptions.eventType,
      ],
      targetWhere: sql`${integrationWebhookSubscriptions.integrationId} IS NOT NULL`,
      set: {
        signingSecretCiphertext: sql`excluded.signing_secret_ciphertext`,
        signingSecretIv: sql`excluded.signing_secret_iv`,
        signingSecretTag: sql`excluded.signing_secret_tag`,
        externalSubscriptionId: sql`excluded.external_subscription_id`,
        providerConnectionId: sql`excluded.provider_connection_id`,
        expiresAt: sql`excluded.expires_at`,
        status: 'active',
        lastVerifiedAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      },
    });
}

export async function adminReconcileIntegrationWebhookSubscriptions(
  db: Db,
  integrationId: string,
): Promise<{ active: number; deprovisioned: number; skipped: boolean }> {
  const integration = await adminLoadIntegration(db, integrationId);
  if (integration?.provider !== 'granola')
    return reconcileWebhookSubscriptionsLocked(db, integrationId);
  return db.transaction(async (tx) => {
    const scopedDb = tx as unknown as Db;
    if (!integration.providerConnectionId) return { active: 0, deprovisioned: 0, skipped: true };
    const [connection] = await tx
      .select({ id: providerConnections.id })
      .from(providerConnections)
      .where(eq(providerConnections.id, integration.providerConnectionId))
      .for('share');
    if (!connection) return { active: 0, deprovisioned: 0, skipped: true };
    const [locked] = await tx
      .select({ id: integrationsTable.id })
      .from(integrationsTable)
      .where(eq(integrationsTable.id, integrationId))
      .for('update');
    if (!locked) return { active: 0, deprovisioned: 0, skipped: true };
    return reconcileWebhookSubscriptionsLocked(scopedDb, integrationId);
  });
}

async function reconcileWebhookSubscriptionsLocked(
  db: Db,
  integrationId: string,
): Promise<{ active: number; deprovisioned: number; skipped: boolean }> {
  const integration = await adminLoadIntegration(db, integrationId);
  if (
    !integration ||
    integration.provider === 'mcp' ||
    (integration.provider === 'granola' && !integration.enabled)
  ) {
    return { active: 0, deprovisioned: 0, skipped: true };
  }
  const provider = getProvider(integration.provider);
  if (!provider.provisionWebhooks) {
    return { active: 0, deprovisioned: 0, skipped: true };
  }
  const tokens = await adminDecryptIntegrationTokens(db, integration);
  if (!tokens) throw new Error('No tokens — reconnect required');
  const selections = await adminListSelections(db, integration.id);
  const existingRows = await db
    .select()
    .from(integrationWebhookSubscriptions)
    .where(
      and(
        eq(integrationWebhookSubscriptions.integrationId, integration.id),
        eq(integrationWebhookSubscriptions.provider, integration.provider),
      ),
    );
  const activeSubscriptions = await provider.provisionWebhooks({
    integration,
    tokens,
    selections,
    existingSubscriptions: existingRows
      .filter((row) => row.status === 'active')
      .map(rowToWebhookSubscription),
    ctx: {
      ...adminIntegrationCredentialContext(db, integration.id),
      persistWebhookSubscription: (subscription) =>
        upsertIntegrationWebhookSubscriptions(db, integration, [subscription]),
    },
  });
  await upsertIntegrationWebhookSubscriptions(db, integration, activeSubscriptions);

  const activeKeys = new Set(activeSubscriptions.map(webhookSubscriptionKey));
  let deprovisioned = 0;
  for (const row of existingRows) {
    if (row.status !== 'active') continue;
    if (activeKeys.has(webhookSubscriptionKey(row))) continue;
    const subscription = rowToWebhookSubscription(row);
    if (provider.deprovisionWebhook) {
      await provider.deprovisionWebhook({
        integration,
        tokens,
        subscription,
        ctx: {
          ...adminIntegrationCredentialContext(db, integration.id),
        },
      });
    }
    await db
      .update(integrationWebhookSubscriptions)
      .set({
        status: 'deleted',
        lastVerifiedAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(integrationWebhookSubscriptions.id, row.id));
    deprovisioned += 1;
  }

  return { active: activeSubscriptions.length, deprovisioned, skipped: false };
}

async function deprovisionWebhookSubscriptionsBeforeRepair(
  db: Db,
  subscriptions: {
    id: string;
    integrationId: string | null;
    externalSubscriptionId: string | null;
    resourceKind: string;
    externalResourceId: string;
    eventType: string;
    expiresAt: Date | null;
  }[],
): Promise<void> {
  const byIntegration = new Map<string, typeof subscriptions>();
  for (const subscription of subscriptions) {
    if (!subscription.integrationId || !subscription.externalSubscriptionId) continue;
    byIntegration.set(subscription.integrationId, [
      ...(byIntegration.get(subscription.integrationId) ?? []),
      subscription,
    ]);
  }
  for (const [integrationId, rows] of byIntegration) {
    const integration = await adminLoadIntegration(db, integrationId);
    if (!integration) throw new Error('Integration not found while repairing Monday webhooks');
    const provider = getProvider(integration.provider);
    if (!provider.deprovisionWebhook) continue;
    const tokens = await adminDecryptIntegrationTokens(db, integration);
    if (!tokens) throw new Error('No tokens — reconnect required before repairing Monday webhooks');
    for (const row of rows) {
      await provider.deprovisionWebhook({
        integration,
        tokens,
        subscription: {
          externalSubscriptionId: row.externalSubscriptionId,
          resourceKind: row.resourceKind,
          externalResourceId: row.externalResourceId,
          eventType: row.eventType,
          expiresAt: row.expiresAt,
        },
        ctx: {
          ...adminIntegrationCredentialContext(db, integration.id),
        },
      });
      const now = new Date();
      await db
        .update(integrationWebhookSubscriptions)
        .set({
          status: 'deleted',
          lastError: 'removed_by_monday_helper_board_repair',
          lastVerifiedAt: now,
          updatedAt: now,
        })
        .where(eq(integrationWebhookSubscriptions.id, row.id));
    }
  }
}

export async function adminDeprovisionIntegrationWebhookSubscriptions(
  db: Db,
  integrationId: string,
): Promise<{ deprovisioned: number; skipped: boolean }> {
  const integration = await adminLoadIntegration(db, integrationId);
  if (!integration || integration.provider === 'mcp') {
    return { deprovisioned: 0, skipped: true };
  }
  const provider = getProvider(integration.provider);
  if (!provider.deprovisionWebhook) {
    return { deprovisioned: 0, skipped: true };
  }
  const rows = await db
    .select()
    .from(integrationWebhookSubscriptions)
    .where(
      and(
        eq(integrationWebhookSubscriptions.integrationId, integration.id),
        eq(integrationWebhookSubscriptions.provider, integration.provider),
        eq(integrationWebhookSubscriptions.status, 'active'),
      ),
    );
  if (!rows.length) return { deprovisioned: 0, skipped: false };
  const tokens = await adminDecryptIntegrationTokens(db, integration);
  if (!tokens) throw new ProviderAuthorizationError(integration.provider);
  for (const row of rows) {
    await provider.deprovisionWebhook({
      integration,
      tokens,
      subscription: rowToWebhookSubscription(row),
      ctx: {
        ...adminIntegrationCredentialContext(db, integration.id),
      },
    });
    await db
      .update(integrationWebhookSubscriptions)
      .set({
        status: 'deleted',
        lastVerifiedAt: new Date(),
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(integrationWebhookSubscriptions.id, row.id));
  }
  return { deprovisioned: rows.length, skipped: false };
}

export async function adminReconcileExpiringWebhookSubscriptions(
  db: Db,
  options: { now?: Date; renewWithinMs?: number } = {},
): Promise<{ checked: number; renewed: number; degraded: number; skipped: number }> {
  const now = options.now ?? new Date();
  const threshold = new Date(now.getTime() + (options.renewWithinMs ?? 24 * 60 * 60 * 1000));
  const rows = await db
    .select({
      subscription: integrationWebhookSubscriptions,
      integration: integrationsTable,
    })
    .from(integrationWebhookSubscriptions)
    .leftJoin(
      integrationsTable,
      eq(integrationWebhookSubscriptions.integrationId, integrationsTable.id),
    )
    .where(
      and(
        or(isNull(integrationsTable.id), activeWorkspaceCondition(integrationsTable.teamId)),
        eq(integrationWebhookSubscriptions.status, 'active'),
        isNotNull(integrationWebhookSubscriptions.expiresAt),
        lte(integrationWebhookSubscriptions.expiresAt, threshold),
      ),
    );

  const byIntegration = new Map<
    string,
    {
      integration: IntegrationRow;
      subscriptions: (typeof integrationWebhookSubscriptions.$inferSelect)[];
    }
  >();
  let degraded = 0;
  let skipped = 0;
  for (const row of rows) {
    const integration = row.integration;
    if (!integration) {
      await db
        .update(integrationWebhookSubscriptions)
        .set({
          status: 'failed',
          lastError: 'integration_missing',
          updatedAt: new Date(),
        })
        .where(eq(integrationWebhookSubscriptions.id, row.subscription.id));
      degraded += 1;
      continue;
    }
    if (integration.provider === 'mcp') {
      skipped += 1;
      continue;
    }
    const current = byIntegration.get(integration.id) ?? {
      integration,
      subscriptions: [],
    };
    current.subscriptions.push(row.subscription);
    byIntegration.set(integration.id, current);
  }

  const missingGranola = await db
    .select()
    .from(integrationsTable)
    .where(
      and(
        eq(integrationsTable.provider, 'granola'),
        eq(integrationsTable.enabled, true),
        activeWorkspaceCondition(integrationsTable.teamId),
        sql`NOT EXISTS (SELECT 1 FROM ${integrationWebhookSubscriptions} s WHERE s.integration_id = ${integrationsTable.id} AND s.status = 'active')`,
        sql`EXISTS (SELECT 1 FROM ${integrationSelections} s WHERE s.integration_id = ${integrationsTable.id})`,
      ),
    );
  for (const integration of missingGranola)
    byIntegration.set(integration.id, { integration, subscriptions: [] });

  let renewed = 0;
  for (const { integration, subscriptions } of byIntegration.values()) {
    const provider = getProvider(integration.provider);
    if (!provider.provisionWebhooks) {
      for (const subscription of subscriptions) {
        const expired = subscription.expiresAt ? subscription.expiresAt <= now : false;
        const reason = expired ? 'webhook_subscription_expired' : 'webhook_subscription_expiring';
        await db
          .update(integrationWebhookSubscriptions)
          .set({
            status: 'failed',
            lastError: reason,
            updatedAt: new Date(),
          })
          .where(eq(integrationWebhookSubscriptions.id, subscription.id));
        await adminRecordConnectionAttention(db, integration.teamId, {
          providerConnectionId: integration.providerConnectionId,
          integrationId: integration.id,
          category: 'webhook_degraded',
          summary: `${integration.provider} webhook subscription for ${subscription.resourceKind} ${subscription.externalResourceId} ${expired ? 'expired' : 'expires soon'} and cannot be renewed automatically. Reconciliation remains active while webhook delivery is repaired.`,
        });
        degraded += 1;
      }
      continue;
    }

    try {
      const result = await adminReconcileIntegrationWebhookSubscriptions(db, integration.id);
      renewed += result.active;
      await adminResolveConnectionAttention(db, integration.teamId, {
        providerConnectionId: integration.providerConnectionId,
        integrationId: integration.id,
        categories: ['webhook_degraded'],
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await db
        .update(integrationWebhookSubscriptions)
        .set({
          status: integration.provider === 'granola' ? 'active' : 'failed',
          ...(integration.provider === 'granola'
            ? { expiresAt: new Date(now.getTime() + 24 * 60 * 60_000 + 10 * 60_000) }
            : {}),
          lastError: message.slice(0, 500),
          updatedAt: new Date(),
        })
        .where(
          inArray(
            integrationWebhookSubscriptions.id,
            subscriptions.map((subscription) => subscription.id),
          ),
        );
      await adminRecordConnectionAttention(db, integration.teamId, {
        providerConnectionId: integration.providerConnectionId,
        integrationId: integration.id,
        category: 'webhook_degraded',
        summary: `${integration.provider} webhook subscription renewal failed: ${message.slice(0, 400)}. Reconciliation remains active while webhook delivery is repaired.`,
      });
      degraded += subscriptions.length;
    }
  }

  return {
    checked: rows.length,
    renewed,
    degraded,
    skipped,
  };
}
