import { PGlite } from '@electric-sql/pglite';
import {
  integrationSyncContinuationHandoffs,
  integrations,
  teams,
  users,
  providerConnections,
  googleCalendarImports,
} from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { resetSecretsKeyCacheForTests, encryptJson } from '#src/crypto/secrets.js';
import { resetEnvForTests } from '#src/env.js';
import {
  adminAcknowledgePendingIntegrationSyncContinuation,
  adminClaimPendingIntegrationSyncContinuations,
  adminCommitIntegrationSyncCheckpoint,
  adminLoadCursor,
  adminPersistTokens,
  adminRefreshIntegrationTokens,
  adminDecryptIntegrationTokens,
  adminLoadIntegration,
  createIntegrationScope,
} from '#src/integrations/scope.js';
import { applyDbMigrations } from '#src/test/pglite.js';
const originalKey = process.env.SECRETS_ENCRYPTION_KEY;
const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const INTEGRATION_ID = '22222222-2222-4222-8222-222222222222';

describe('Monday continuation checkpoints', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
    resetEnvForTests();
    resetSecretsKeyCacheForTests();
    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg);
    await db.insert(teams).values({ id: TEAM_ID, slug: 'monday-handoff', name: 'Monday handoff' });
    await db.insert(integrations).values({
      id: INTEGRATION_ID,
      teamId: TEAM_ID,
      provider: 'monday',
      displayName: 'Monday',
    });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await pg.close();
    if (originalKey === undefined) delete process.env.SECRETS_ENCRYPTION_KEY;
    else process.env.SECRETS_ENCRYPTION_KEY = originalKey;
    resetEnvForTests();
    resetSecretsKeyCacheForTests();
  });

  it('disconnects Drive without revoking an owner Calendar import in another workspace', async () => {
    const owner = crypto.randomUUID(),
      connection = crypto.randomUUID(),
      otherTeam = crypto.randomUUID();
    await db.insert(users).values({ id: owner, email: 'synthetic@example.test' });
    await db
      .insert(teams)
      .values({ id: otherTeam, slug: 'calendar-workspace', name: 'Calendar workspace' });
    const encrypted = encryptJson({ access_token: 'access', refresh_token: 'refresh' });
    await db.insert(providerConnections).values({
      id: connection,
      ownerUserId: owner,
      provider: 'google_drive',
      displayName: 'Synthetic Drive',
      externalAccountId: 'google-subject',
      authSecretCiphertext: encrypted.ciphertext,
      authSecretIv: encrypted.iv,
      authSecretTag: encrypted.tag,
    });
    await db.insert(googleCalendarImports).values({
      teamId: otherTeam,
      userId: owner,
      ...encryptJson({ refreshToken: 'calendar-refresh' }),
    });
    const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 200 })));
    vi.stubGlobal('fetch', fetch);
    const scope = createIntegrationScope({
      db: db as never,
      teamId: TEAM_ID,
      userId: owner,
      ensureMember: () => Promise.resolve(),
      createObjectInTransaction: () => Promise.reject(new Error('not used')),
    });
    expect(await scope.deleteOwnedProviderConnection(connection)).toBe(true);
    expect(await db.select().from(providerConnections)).toHaveLength(0);
    expect(await db.select().from(googleCalendarImports)).toHaveLength(1);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('refreshes from stored credentials and retains the committed token on failure', async () => {
    await adminPersistTokens(db as never, INTEGRATION_ID, {
      access_token: 'old',
      refresh_token: 'old-refresh',
    });
    const rotated = await adminRefreshIntegrationTokens(db as never, INTEGRATION_ID, (current) => {
      expect(current.refresh_token).toBe('old-refresh');
      return Promise.resolve({ access_token: 'new', refresh_token: 'new-refresh' });
    });
    expect(rotated.access_token).toBe('new');
    await expect(
      adminRefreshIntegrationTokens(db as never, INTEGRATION_ID, (current) => {
        expect(current.refresh_token).toBe('new-refresh');
        return Promise.reject(new Error('provider unavailable'));
      }),
    ).rejects.toThrow('provider unavailable');
    const row = await adminLoadIntegration(db as never, INTEGRATION_ID);
    if (!row) throw new Error('fixture missing');
    expect(await adminDecryptIntegrationTokens(db as never, row)).toEqual(rotated);
  });

  it('uses one stored grant for concurrent refreshes from two integrations', async () => {
    const owner = '33333333-3333-4333-8333-333333333333';
    const connection = '44444444-4444-4444-8444-444444444444';
    const other = '55555555-5555-4555-8555-555555555555';
    await db.insert(users).values({ id: owner, email: 'synthetic@example.test' });
    const encrypted = encryptJson({ access_token: 'old', refresh_token: 'old-refresh' });
    await db.insert(providerConnections).values({
      id: connection,
      ownerUserId: owner,
      provider: 'monday',
      displayName: 'Synthetic',
      externalAccountId: 'account',
      authSecretCiphertext: encrypted.ciphertext,
      authSecretIv: encrypted.iv,
      authSecretTag: encrypted.tag,
    });
    await db
      .update(integrations)
      .set({ providerConnectionId: connection })
      .where(eq(integrations.id, INTEGRATION_ID));
    await db.insert(integrations).values({
      id: other,
      teamId: TEAM_ID,
      provider: 'monday',
      displayName: 'Synthetic second source',
      providerConnectionId: connection,
    });
    let rotations = 0;
    const refresh = async (current: Record<string, unknown>) => {
      if (current.access_token === 'new') return current;
      rotations++;
      await Promise.resolve();
      return { access_token: 'new', refresh_token: 'rotated' };
    };
    const results = await Promise.all([
      adminRefreshIntegrationTokens(db as never, INTEGRATION_ID, refresh),
      adminRefreshIntegrationTokens(db as never, other, refresh),
    ]);
    expect(rotations).toBe(1);
    expect(results.map((result) => result.access_token)).toEqual(['new', 'new']);
  });

  it('keeps a pending Monday target idempotent and assigns its successor a fresh handoff', async () => {
    const continuation = {
      resourceType: 'monday.item',
      externalId: 'board-1:item-1:update-1',
    };
    const commit = () =>
      adminCommitIntegrationSyncCheckpoint(db as never, {
        integrationId: INTEGRATION_ID,
        cursors: [],
        continuations: [continuation],
      });

    await commit();
    const [firstRow] = await db
      .select({ id: integrationSyncContinuationHandoffs.id })
      .from(integrationSyncContinuationHandoffs)
      .where(eq(integrationSyncContinuationHandoffs.integrationId, INTEGRATION_ID));
    if (!firstRow) throw new Error('first Monday handoff missing');

    await commit();
    await expect(
      db
        .select({ id: integrationSyncContinuationHandoffs.id })
        .from(integrationSyncContinuationHandoffs)
        .where(eq(integrationSyncContinuationHandoffs.integrationId, INTEGRATION_ID)),
    ).resolves.toEqual([{ id: firstRow.id }]);

    const [firstClaim] = await adminClaimPendingIntegrationSyncContinuations(
      db as never,
      INTEGRATION_ID,
    );
    if (!firstClaim) throw new Error('first Monday handoff claim missing');
    await expect(
      adminAcknowledgePendingIntegrationSyncContinuation(
        db as never,
        firstClaim.handoffId,
        firstClaim.claimToken,
      ),
    ).resolves.toBe(true);

    await commit();
    const [successor] = await adminClaimPendingIntegrationSyncContinuations(
      db as never,
      INTEGRATION_ID,
    );
    if (!successor) throw new Error('Monday continuation successor missing');
    expect(successor).toMatchObject({ continuation });
    expect(successor.handoffId).not.toBe(firstRow.id);
  });

  it('rolls back a Monday cursor when its exact continuation cannot be staged', async () => {
    await pg.exec(`
      ALTER TABLE integration_sync_continuation_handoffs
      ADD CONSTRAINT monday_continuation_fault_injection
      CHECK (external_id <> 'cannot-stage-monday-continuation')
    `);

    await expect(
      adminCommitIntegrationSyncCheckpoint(db as never, {
        integrationId: INTEGRATION_ID,
        cursors: [
          {
            resourceType: 'monday.board:board-1',
            cursor: { item_page_cursor: 'cursor-2' },
          },
        ],
        continuations: [
          {
            resourceType: 'monday.item',
            externalId: 'cannot-stage-monday-continuation',
          },
        ],
      }),
    ).rejects.toThrow();

    await expect(
      adminLoadCursor(db as never, INTEGRATION_ID, 'monday.board:board-1'),
    ).resolves.toEqual({});
    await expect(
      db
        .select()
        .from(integrationSyncContinuationHandoffs)
        .where(eq(integrationSyncContinuationHandoffs.integrationId, INTEGRATION_ID)),
    ).resolves.toEqual([]);
  });
});
