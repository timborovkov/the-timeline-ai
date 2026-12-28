import {
  billingMemberDayLedger,
  billingUsageLedger,
  teamBillingAccounts,
  type Db,
} from '@timeline/db';
import { expect } from '@timeline/test-support';
import { afterAll, beforeAll, describe, it } from 'bun:test';
import { eq, sql } from 'drizzle-orm';

import { reconcileTeamPaidSeats } from '#src/billing/capacity.js';
import { TEAM_MONTHLY_USAGE_PER_SEAT_CENTS } from '#src/billing/catalog.js';
import { createFakeBillingProvider, type TeamSeatSubscription } from '#src/billing/provider.js';
import { runBillingMaintenanceTick, utcDay } from '#src/billing/runtime.js';
import { createPostgresFixture } from '#src/test/postgres.js';

const TEAM_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const SEAT_TEAM_ID = 'aaaaaaaa-0000-4000-8000-000000000002';
const USER_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const DOCUMENT_ID = 'cccccccc-0000-4000-8000-000000000001';

let fixture: Awaited<ReturnType<typeof createPostgresFixture>>;
let db: Db;

beforeAll(async () => {
  fixture = await createPostgresFixture();
  db = fixture.db;
  await fixture.exec(`
    INSERT INTO teams (id, name, slug, created_at)
    VALUES ('${TEAM_ID}', 'Metered', 'metered', now() - interval '40 days');
    INSERT INTO users (id, email, "emailVerified") VALUES ('${USER_ID}', 'owner@example.test', now());
    INSERT INTO team_members (team_id, user_id, role, created_at)
    VALUES ('${TEAM_ID}', '${USER_ID}', 'owner', now() - interval '40 days');
    INSERT INTO documents (id, team_id, name) VALUES ('${DOCUMENT_ID}', '${TEAM_ID}', 'store.bin');
    INSERT INTO document_versions (team_id, document_id, version, object_key, byte_size, created_at)
    VALUES ('${TEAM_ID}', '${DOCUMENT_ID}', 1, 'store', 10485760, now() - interval '40 days');
  `);
});

afterAll(async () => {
  await fixture.close();
});

function recordedUsage() {
  return Promise.all([
    db
      .select({ operationId: billingUsageLedger.operationId })
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.teamId, TEAM_ID)),
    db
      .select({ day: billingMemberDayLedger.day })
      .from(billingMemberDayLedger)
      .where(eq(billingMemberDayLedger.teamId, TEAM_ID)),
  ]);
}

describe('billing maintenance on the production driver', () => {
  it('still records member days when storage metering fails, and reports the failure', async () => {
    await fixture.exec('ALTER TABLE document_versions RENAME TO document_versions_hidden');
    try {
      await expect(runBillingMaintenanceTick(db)).rejects.toThrow('Billing maintenance');
    } finally {
      await fixture.exec('ALTER TABLE document_versions_hidden RENAME TO document_versions');
    }
    expect(await recordedUsage()).toEqual([[], [{ day: utcDay() }]]);
  });

  it('records today once, then passes without waiting for the billing account', async () => {
    // Storage metering creates the account; the next pass opens its discount period.
    await runBillingMaintenanceTick(db);
    await runBillingMaintenanceTick(db);
    const recorded = await recordedUsage();
    expect(recorded).toEqual([
      [{ operationId: `storage_gb:${TEAM_ID}:${utcDay()}` }],
      [{ day: utcDay() }],
    ]);
    await db.transaction(async (tx) => {
      await tx
        .select()
        .from(teamBillingAccounts)
        .where(eq(teamBillingAccounts.teamId, TEAM_ID))
        .for('update');
      await runBillingMaintenanceTick(db);
    });
    expect(await recordedUsage()).toEqual(recorded);
  });

  it('leaves the billing account unlocked while Polar confirms unchanged seats', async () => {
    await fixture.exec(`
      INSERT INTO teams (id, name, slug) VALUES ('${SEAT_TEAM_ID}', 'Seats', 'seats');
      INSERT INTO team_members (team_id, user_id, role) VALUES ('${SEAT_TEAM_ID}', '${USER_ID}', 'owner');
    `);
    const fake = createFakeBillingProvider({ teamIdentity: true });
    if (!fake.identity) throw new Error('Expected fixture identity');
    const customer = await fake.identity.create(SEAT_TEAM_ID, 'Seats', {
      userId: USER_ID,
      email: 'owner@example.test',
    });
    const subscription: TeamSeatSubscription = {
      id: 'sub_fixture',
      customerId: customer.id,
      productId: 'prod_fixture',
      seats: 1,
      pendingSeats: null,
      status: 'active',
      periodStart: new Date('2026-11-01T00:00:00Z'),
      periodEnd: new Date('2026-12-01T00:00:00Z'),
      modifiedAt: new Date('2026-11-16T00:00:00Z'),
    };
    await db.insert(teamBillingAccounts).values({
      teamId: SEAT_TEAM_ID,
      planId: 'team',
      billingState: 'team_active',
      polarCustomerId: customer.id,
      polarOrganizationId: 'org-synthetic',
      polarServer: 'sandbox',
      polarSubscriptionId: subscription.id,
      polarProductId: subscription.productId,
      polarEventModifiedAt: subscription.modifiedAt,
      periodStartedAt: subscription.periodStart,
      periodEndsAt: subscription.periodEnd,
      teamSeatTerms: {
        paidSeats: 1,
        highWaterSeats: 1,
        includedUsageCents: TEAM_MONTHLY_USAGE_PER_SEAT_CENTS,
      },
    });
    let reads = 0;
    await reconcileTeamPaidSeats({
      db,
      teamId: SEAT_TEAM_ID,
      provider: {
        ...fake,
        getTeamSeatSubscription: async () => {
          reads += 1;
          await db.execute(
            sql`SELECT 1 FROM team_billing_accounts WHERE team_id = ${SEAT_TEAM_ID} FOR UPDATE NOWAIT`,
          );
          return subscription;
        },
        updateTeamSeatSubscription: () => Promise.reject(new Error('No seat change is due')),
      },
    });
    expect(reads).toBe(1);
  });
});
