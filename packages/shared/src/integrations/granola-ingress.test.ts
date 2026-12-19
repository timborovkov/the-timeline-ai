import { createHmac } from 'node:crypto';

import {
  type Db,
  integrations,
  integrationSelections,
  integrationWebhookSubscriptions,
  integrationWebhookDeliveries,
  integrationWebhookDeliveryTargets,
  providerConnections,
  teams,
  users,
} from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { beforeAll, beforeEach, afterAll, afterEach, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { encryptSecret, encryptJson, resetSecretsKeyCacheForTests } from '#src/crypto/secrets.js';
import { resetEnvForTests } from '#src/env.js';
import { acceptGranolaDelivery } from '#src/integrations/granola-ingress.js';
import { adminCommitIntegrationSyncCheckpoint, adminLoadCursor } from '#src/integrations/scope.js';
import { withTeam } from '#src/team-scope.js';
import { createResettablePGliteTestDb, type ResettablePGliteTestDb } from '#src/test/pglite.js';

await vi.mock(
  import.meta.resolve('#src/http/external-fetch.js'),
  async () => ({
    ...(await import('#src/http/external-fetch.js')),
    externalFetch: (input: string | URL, init?: RequestInit) => globalThis.fetch(input, init),
  }),
  () => import('#src/http/external-fetch.js'),
);
const TEAM = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const USER = '33333333-3333-4333-8333-333333333333';
const CONNECTION = '44444444-4444-4444-8444-444444444444';
const INTEGRATION = '55555555-5555-4555-8555-555555555555';
const partition = 'a'.repeat(32);
const secret = `whsec_${Buffer.alloc(32, 4).toString('base64')}`;
const credentials = { apiKey: 'synthetic-test-key', keyType: 'personal', scopes: ['personal'] };
let fixture: ResettablePGliteTestDb;
let db: Db;
beforeAll(async () => {
  fixture = await createResettablePGliteTestDb();
  db = drizzle(fixture.pg) as unknown as Db;
});
beforeEach(async () => {
  vi.stubEnv('DATABASE_URL', 'postgres://test:test@localhost/test');
  vi.stubEnv('AUTH_URL', 'https://timeline.example.test');
  vi.stubEnv('SECRETS_ENCRYPTION_KEY', Buffer.alloc(32, 7).toString('base64'));
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
  await fixture.reset();
  await db.insert(teams).values([
    { id: TEAM, name: 'Team', slug: 'team' },
    { id: OTHER, name: 'Other', slug: 'other' },
  ]);
  await db.insert(users).values({ id: USER, email: 'owner@example.test' });
  await fixture.pg.exec(
    `INSERT INTO team_members (team_id,user_id,role) VALUES ('${TEAM}','${USER}','owner'), ('${OTHER}','${USER}','owner')`,
  );
  const encrypted = encryptJson(credentials);
  await db.insert(providerConnections).values({
    id: CONNECTION,
    ownerUserId: USER,
    provider: 'granola',
    displayName: 'Granola',
    externalAccountId: 'opaque-account',
    authSecretCiphertext: encrypted.ciphertext,
    authSecretIv: encrypted.iv,
    authSecretTag: encrypted.tag,
  });
  await db.insert(integrations).values({
    id: INTEGRATION,
    teamId: TEAM,
    connectedByUserId: USER,
    providerConnectionId: CONNECTION,
    provider: 'granola',
    displayName: 'Granola',
    externalAccountId: 'opaque-account',
  });
  const signed = encryptSecret(secret);
  await db.insert(integrationWebhookSubscriptions).values({
    integrationId: INTEGRATION,
    providerConnectionId: CONNECTION,
    provider: 'granola',
    resourceKind: 'granola.webhook',
    externalResourceId: partition,
    eventType: 'notes',
    status: 'active',
    externalSubscriptionId: 'whe_synthetic',
    signingSecretCiphertext: signed.ciphertext,
    signingSecretIv: signed.iv,
    signingSecretTag: signed.tag,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string | URL) =>
      Promise.resolve(
        String(url).includes('/folders?')
          ? Response.json({
              folders: [{ id: 'fol_example', name: 'Synthetic', parent_folder_id: null }],
              hasMore: false,
              cursor: null,
            })
          : Response.json({ webhook_endpoints: [] }),
      ),
    ),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
});
afterAll(async () => {
  await fixture.close();
});
function notification() {
  const body = JSON.stringify({
    event_id: 'event-example',
    event_type: 'note.generated',
    note_id: 'not_synthetic',
    occurred_at: new Date().toISOString(),
    private_notes: 'MUST_NOT_PERSIST',
  });
  const timestamp = String(Math.floor(Date.now() / 1000));
  const sig = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
    .update(`event-example.${timestamp}.${body}`)
    .digest('base64');
  const headers = new Headers({
    'webhook-id': 'event-example',
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${sig}`,
  });
  return { body, headers };
}
it('deduplicates durable deliveries and binds the verified endpoint to exactly its workspace', async () => {
  const { body, headers } = notification();
  const first = await acceptGranolaDelivery(db, INTEGRATION, partition, body, headers);
  const duplicate = await acceptGranolaDelivery(db, INTEGRATION, partition, body, headers);
  expect(first.status).toBe(204);
  expect(first.deliveryId).toBeTruthy();
  expect(duplicate.deliveryId).toBe(first.deliveryId);
  const deliveries = await db.select().from(integrationWebhookDeliveries);
  expect(deliveries).toHaveLength(1);
  expect(JSON.stringify(deliveries)).not.toContain('MUST_NOT_PERSIST');
  const targets = await db.select().from(integrationWebhookDeliveryTargets);
  expect(targets).toHaveLength(1);
  expect(targets[0]?.teamId).toBe(TEAM);
  expect((await acceptGranolaDelivery(db, OTHER, partition, body, headers)).status).toBe(404);
});
it('rejects tampered signatures and paused capture before persistence', async () => {
  const { body, headers } = notification();
  expect(
    (await acceptGranolaDelivery(db, INTEGRATION, partition, body + ' ', headers)).status,
  ).toBe(401);
  await db.update(integrations).set({ enabled: false }).where(eq(integrations.id, INTEGRATION));
  expect((await acceptGranolaDelivery(db, INTEGRATION, partition, body, headers)).status).toBe(404);
  expect(await db.select().from(integrationWebhookDeliveries)).toHaveLength(0);
});
it('requires sharing consent and resets the history cutoff when a removed folder is reactivated', async () => {
  const scope = withTeam(db, TEAM, USER);
  const resources = [{ kind: 'granola.folder', externalId: 'fol_example' }];
  await expect(scope.integrations.shareProviderResources(CONNECTION, resources)).rejects.toThrow(
    'granola_capture_consent_required',
  );
  await scope.integrations.shareProviderResources(CONNECTION, resources, '30_days');
  const shares = await scope.integrations.listTeamResourceShares();
  const share = shares[0];
  if (!share) throw new Error('missing shared folder');
  await scope.integrations.activateSharedResources({
    providerConnectionId: CONNECTION,
    resourceShareIds: [share.share.id],
  });
  const initial = (await scope.integrations.loadCursor(
    INTEGRATION,
    'granola.folder:fol_example',
  )) as { createdAfter: string };
  expect(Date.parse(initial.createdAfter)).toBeLessThan(Date.now() - 29 * 86_400_000);
  await db
    .delete(integrationSelections)
    .where(eq(integrationSelections.integrationId, INTEGRATION));
  await scope.integrations.shareProviderResources(CONNECTION, resources, 'new_only');
  const started = Date.now();
  await scope.integrations.activateSharedResources({
    providerConnectionId: CONNECTION,
    resourceShareIds: [share.share.id],
  });
  const next = (await scope.integrations.loadCursor(INTEGRATION, 'granola.folder:fol_example')) as {
    createdAfter: string;
  };
  expect(Date.parse(next.createdAfter)).toBeGreaterThanOrEqual(started);
});
it('allows the credential owner to rotate a key linked to a suspended workspace while leaving capture paused', async () => {
  await db.insert(integrations).values({
    teamId: OTHER,
    connectedByUserId: USER,
    providerConnectionId: CONNECTION,
    provider: 'granola',
    displayName: 'Granola',
    externalAccountId: 'opaque-account',
  });
  await db.update(teams).set({ disabledAt: new Date() }).where(eq(teams.id, OTHER));
  const scope = withTeam(db, TEAM, USER);
  const result = await scope.integrations.changeGranolaConnection(CONNECTION, {
    tokens: { ...credentials, apiKey: 'rotated-synthetic-key' },
    scopes: ['personal'],
    displayName: 'Granola',
  });
  expect(result.connection?.id).toBe(CONNECTION);
  const rows = await db.select().from(integrations);
  expect(rows.every((row) => !row.enabled)).toBe(true);
  expect(rows.every((row) => row.captureGeneration > 0)).toBe(true);
});

it('prevents stale workers from restoring a wider history cutoff after capture changes', async () => {
  await adminCommitIntegrationSyncCheckpoint(db, {
    integrationId: INTEGRATION,
    expectedCaptureGeneration: 0,
    cursors: [
      {
        resourceType: 'granola.folder:fol_example',
        cursor: { createdAfter: '2026-11-29T00:00:00.000Z' },
      },
    ],
  });
  await db
    .update(integrations)
    .set({ captureGeneration: 1 })
    .where(eq(integrations.id, INTEGRATION));
  await expect(
    adminCommitIntegrationSyncCheckpoint(db, {
      integrationId: INTEGRATION,
      expectedCaptureGeneration: 0,
      cursors: [
        {
          resourceType: 'granola.folder:fol_example',
          cursor: { createdAfter: '2026-10-01T00:00:00.000Z' },
        },
      ],
    }),
  ).rejects.toThrow('granola_capture_settings_changed');
  expect(await adminLoadCursor(db, INTEGRATION, 'granola.folder:fol_example')).toEqual({
    createdAfter: '2026-11-29T00:00:00.000Z',
  });
});
