import { PGlite } from '@electric-sql/pglite';
import {
  billingUnbilledAlerts,
  billingUsageCounters,
  billingUsageLedger,
  billingUsageReservations,
  teamBillingAccounts,
  type Db,
} from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { and, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { settleAskAiFromOpenRouterUsd } from '#src/billing/admission.js';
import { FREE_ALLOWANCES } from '#src/billing/catalog.js';
import {
  daysInPeriodYm,
  memberDayChargeDelta,
  periodYmUtc,
  polarMemberMonthUnits,
} from '#src/billing/charge.js';
import { BILLING_SYSTEM_USER_ID } from '#src/billing/context.js';
import { applyMeteredDiscountCents } from '#src/billing/operator.js';
import {
  includedDiscountRemainingForReplay,
  recordBillingPlan,
} from '#src/billing/plan-history.js';
import { handlePolarWebhookEvent } from '#src/billing/polar-webhook.js';
import { buildBillingPresentation } from '#src/billing/presentation.js';
import { createFakeBillingProvider } from '#src/billing/provider.js';
import { expireStaleBillingReservations } from '#src/billing/reservations.js';
import {
  clearPolarProductCoverageCache,
  createBillingScope,
  flushPendingPolarUsageIngest,
} from '#src/billing/scope.js';
import { formatCustomerDollars } from '#src/billing/status.js';
import { resetEnvForTests } from '#src/env.js';
import { applyDbMigrations } from '#src/test/pglite.js';

const TEAM_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const USER_ID = '11111111-2222-4333-8444-555555555555';

let pg: PGlite;
let db: Db;

beforeEach(async () => {
  clearPolarProductCoverageCache();
  pg = new PGlite();
  await applyDbMigrations(pg);
  await pg.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES ('${TEAM_ID}', 'billing-test', 'Billing Test');
    INSERT INTO users (id, email)
    VALUES ('${USER_ID}', 'owner@example.test');
    INSERT INTO team_members (team_id, user_id, role)
    VALUES ('${TEAM_ID}', '${USER_ID}', 'owner');
  `);
  db = drizzle(pg) as unknown as Db;
});

afterEach(async () => {
  delete process.env.BILLING_CHARGES_ENABLED;
  delete process.env.POLAR_PRODUCT_ID_TEAM;
  delete process.env.POLAR_PRODUCT_ID_ENTERPRISE;
  resetEnvForTests();
  await pg.close();
  vi.setSystemTime();
});

const POLAR_PRODUCT_IDS = {
  team: 'prod_team',
  enterprise: 'prod_enterprise',
} as const;

function enableLiveCharging(): void {
  process.env.BILLING_CHARGES_ENABLED = 'true';
  resetEnvForTests();
}

function enableCoveredPolar(plan: keyof typeof POLAR_PRODUCT_IDS): string {
  process.env.BILLING_CHARGES_ENABLED = 'true';
  process.env.POLAR_PRODUCT_ID_TEAM = POLAR_PRODUCT_IDS.team;
  process.env.POLAR_PRODUCT_ID_ENTERPRISE = POLAR_PRODUCT_IDS.enterprise;
  resetEnvForTests();
  return POLAR_PRODUCT_IDS[plan];
}

describe('billing scope', () => {
  it('reports whether the scoped team exists after membership is proven', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    expect(await scope.isExistingTeam()).toBe(true);

    const missing = createBillingScope({
      db,
      teamId: 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff',
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    expect(await missing.isExistingTeam()).toBe(false);

    const unauthorized = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.reject(new Error('not a member')),
    });
    await expect(unauthorized.isExistingTeam()).rejects.toThrow('not a member');
  });

  it('only bypasses billing admission for completed work and retains security and membership checks', async () => {
    let member = true;
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () =>
        member ? Promise.resolve('owner') : Promise.reject(new Error('not a member')),
    });
    await scope.getAccount();
    await db
      .update(teamBillingAccounts)
      .set({ billingState: 'past_due' })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    for (const state of ['settled', 'reserved', 'expired', 'released'] as const) {
      const operationId = `embedding:completed-${state}`;
      await db.insert(billingUsageReservations).values({
        teamId: TEAM_ID,
        operationId,
        meterId: 'ai',
        reservedNativeUnits: '1',
        reservedChargeCents: 1,
        state,
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { provider_completed: true, provider_value: [1, 2] },
      });
      expect(
        (
          await scope.reserve({
            operationId,
            meterId: 'ai',
            reservedNativeUnits: 1,
            reservedChargeCents: 1,
          })
        ).ok,
      ).toBe(true);
    }
    for (const state of ['reserved', 'released'] as const) {
      const operationId = `embedding:incomplete-${state}`;
      await db.insert(billingUsageReservations).values({
        teamId: TEAM_ID,
        operationId,
        meterId: 'ai',
        reservedNativeUnits: '1',
        reservedChargeCents: 1,
        state,
        expiresAt: new Date(Date.now() + 60_000),
        metadata: { worker_settlement_pending: true },
      });
      expect(
        await scope.reserve({
          operationId,
          meterId: 'ai',
          reservedNativeUnits: 1,
          reservedChargeCents: 1,
        }),
      ).toMatchObject({ ok: false, code: 'usage_limit_reached' });
    }
    expect(
      await scope.reserve({
        operationId: 'new-work',
        meterId: 'ai',
        reservedNativeUnits: 1,
        reservedChargeCents: 1,
      }),
    ).toMatchObject({ ok: false, code: 'usage_limit_reached' });
    for (const securityState of ['suspended', 'terminated'] as const) {
      await db
        .update(teamBillingAccounts)
        .set({ securityState })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      expect(
        await scope.reserve({
          operationId: 'embedding:completed-settled',
          meterId: 'ai',
          reservedNativeUnits: 1,
          reservedChargeCents: 1,
        }),
      ).toMatchObject({ ok: false, code: 'security_blocked' });
    }
    member = false;
    await expect(
      scope.reserve({
        operationId: 'embedding:completed-settled',
        meterId: 'ai',
        reservedNativeUnits: 1,
        reservedChargeCents: 1,
      }),
    ).rejects.toThrow('not a member');
    const otherTeamId = 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await pg.exec(
      `INSERT INTO teams (id, slug, name) VALUES ('${otherTeamId}', 'other-billing', 'Other');`,
    );
    const other = createBillingScope({
      db,
      teamId: otherTeamId,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await other.getAccount();
    await db
      .update(teamBillingAccounts)
      .set({ billingState: 'past_due' })
      .where(eq(teamBillingAccounts.teamId, otherTeamId));
    expect(
      await other.reserve({
        operationId: 'embedding:completed-settled',
        meterId: 'ai',
        reservedNativeUnits: 1,
        reservedChargeCents: 1,
      }),
    ).toMatchObject({ ok: false, code: 'usage_limit_reached' });
  });

  it('ensures an account, settles usage idempotently, and rolls up counters', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });

    const dash = await scope.getDashboard();
    expect(dash.account.planId).toBe('free');
    expect(dash.account.shadowBilling).toBe(true);

    const first = await scope.settle({
      operationId: 'op-ai-1',
      meterId: 'ai',
      nativeUnits: 42,
      customerChargeCents: 42,
      providerCostCents: 10,
      operationClass: 'agent_ask',
    });
    expect(first.ok).toBe(true);
    expect(first.duplicate).toBe(false);

    const second = await scope.settle({
      operationId: 'op-ai-1',
      meterId: 'ai',
      nativeUnits: 42,
      customerChargeCents: 42,
    });
    expect(second.ok).toBe(true);
    expect(second.duplicate).toBe(true);

    const after = await scope.getDashboard();
    expect(after.meters.ai?.customerChargeCents).toBe(42);
    expect(after.meters.ai?.nativeUnits).toBe(42);
    expect(after.meteredSpendCents).toBe(0);
    expect(provider.events).toHaveLength(0);
  });

  it('claims a person-level free grant once', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const first = await scope.claimFreeGrant();
    expect(first.ok).toBe(true);
    const second = await scope.claimFreeGrant();
    expect(second.ok).toBe(true);
  });

  it('does not abort the caller transaction when a second Free grant races', async () => {
    const extraTeamId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    const first = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    expect((await first.claimFreeGrant()).ok).toBe(true);
    await pg.exec(`
      INSERT INTO teams (id, slug, name)
      VALUES ('${extraTeamId}', 'extra-grant', 'Extra Grant');
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${extraTeamId}', '${USER_ID}', 'owner');
    `);
    await db.transaction(async (tx) => {
      const extra = createBillingScope({
        db: tx as unknown as Db,
        teamId: extraTeamId,
        userId: USER_ID,
        ensureMember: () => Promise.resolve('owner'),
      });
      const result = await extra.claimFreeGrant();
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toBe('free_grant_elsewhere');
      await tx
        .update(teamBillingAccounts)
        .set({ spendCapCents: 7, updatedAt: new Date() })
        .where(eq(teamBillingAccounts.teamId, extraTeamId));
    });
    const extraScope = createBillingScope({
      db,
      teamId: extraTeamId,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    expect((await extraScope.getAccount()).spendCapCents).toBe(7);
  });

  it('holds what is left of Free usage for a worst-case AI hold, and refuses once none is left', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    // 77% of Included usage: less than one worst-case background hold remains.
    await scope.settle({
      operationId: 'op-ai-most',
      meterId: 'ai',
      nativeUnits: 283.36,
      customerChargeCents: 283,
    });
    const exact = await scope.reserve({
      operationId: 'op-ai-exact',
      meterId: 'ai',
      reservedNativeUnits: 100,
      reservedChargeCents: 100,
    });
    expect(exact.ok).toBe(false);
    const worstCase = await scope.reserve({
      operationId: 'op-ai-worst-case',
      meterId: 'ai',
      reservedNativeUnits: 100,
      reservedChargeCents: 100,
      fitAiToFreeAllowance: true,
    });
    expect(worstCase.ok).toBe(true);
    if (worstCase.ok) expect(Number(worstCase.reservation.reservedNativeUnits)).toBeCloseTo(84.64);
    // The hold now covers everything left, so a second job waits its turn.
    const second = await scope.reserve({
      operationId: 'op-ai-second',
      meterId: 'ai',
      reservedNativeUnits: 100,
      reservedChargeCents: 100,
      fitAiToFreeAllowance: true,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('free_allowance_reached');
  });

  it('hard-stops Free AI after AI and capture exhaust the pool in shadow mode', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.settle({
      operationId: 'op-ai-fill',
      meterId: 'ai',
      nativeUnits: 230,
      customerChargeCents: 230,
    });
    const capture = await scope.reserve({
      operationId: 'op-capture',
      meterId: 'recall_minutes',
      reservedNativeUnits: 50,
      reservedChargeCents: 150,
    });
    expect(capture.ok).toBe(true);
    const blocked = await scope.reserve({
      operationId: 'op-ai-over',
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('free_allowance_reached');
  });

  it('resets the shared Free pool at the UTC month boundary without a payment account', async () => {
    vi.setSystemTime(new Date('2026-10-31T23:58:00.000Z'));
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const initial = await scope.getAccount();
    expect(initial.polarCustomerId).toBeNull();
    expect((await scope.getDashboard()).freeRemaining.includedUsageCents).toBe(400);
    await scope.settle({
      operationId: 'ai:month-end-free',
      meterId: 'ai',
      nativeUnits: 368,
      customerChargeCents: 368,
    });
    expect((await scope.getDashboard()).freeRemaining.includedUsageCents).toBe(0);
    vi.setSystemTime(new Date('2026-11-01T00:00:00.000Z'));
    const renewed = await scope.getDashboard();
    expect(renewed.freeRemaining.includedUsageCents).toBe(400);
    expect(renewed.account.polarSubscriptionId).toBeNull();
  });

  it('covers included Team usage first and never bills an overrun without approval at admission', async () => {
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    await pg.exec(`
      UPDATE team_billing_accounts SET plan_id = 'team', billing_state = 'team_active',
        team_seat_terms = '{"paidSeats":1,"highWaterSeats":1,"includedUsageCents":1200}',
        included_discount_remaining_cents = 10, spend_cap_cents = 0,
        period_started_at = '2026-10-01', period_ends_at = '2026-11-01'
      WHERE team_id = '${TEAM_ID}';
    `);
    const [one, two] = await Promise.all(
      (['ai:one', 'ai:two'] as const).map((operationId) =>
        scope.reserve({
          operationId,
          meterId: 'ai',
          reservedNativeUnits: 6.44,
          reservedChargeCents: 6.44,
        }),
      ),
    );
    if (!one || !two) throw new Error('Expected both reservation results');
    expect([one.ok, two.ok].sort()).toEqual([false, true]);
    await scope.setSpendCap(25);
    const settlement = await scope.settle({
      operationId: one.ok ? 'ai:one' : 'ai:two',
      meterId: 'ai',
      nativeUnits: 92,
      customerChargeCents: 92,
    });
    if (settlement.duplicate) throw new Error('Expected a new settlement');
    expect(settlement.ledger.metadata).toMatchObject({ discount_cents: 10, invoice_cents: 0 });
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(0);

    const optedIn = await scope.reserve({
      operationId: 'ai:opted-in',
      meterId: 'ai',
      reservedNativeUnits: 9.2,
      reservedChargeCents: 9.2,
    });
    expect(optedIn.ok).toBe(true);
    const overrun = await scope.settle({
      operationId: 'ai:opted-in',
      meterId: 'ai',
      nativeUnits: 92,
      customerChargeCents: 92,
    });
    if (overrun.duplicate) throw new Error('Expected a new settlement');
    expect(overrun.ledger.metadata).toMatchObject({ discount_cents: 0, invoice_cents: 25 });
    expect((await scope.getDashboard()).costBearingPaused).toBe(true);
  });

  it('attributes recovered guest usage to the guest and debits the host workspace pool', async () => {
    const guestId = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    await pg.exec(`INSERT INTO users (id, email) VALUES ('${guestId}', 'guest@example.test')`);
    const guestUsage = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: guestId,
      // The guest surface establishes authority before constructing its private usage scope.
      ensureMember: () => Promise.resolve('member'),
    });
    expect(
      (
        await guestUsage.reserve({
          operationId: 'ask:guest:recovered',
          meterId: 'ai',
          reservedNativeUnits: 1,
          reservedChargeCents: 1,
        })
      ).ok,
    ).toBe(true);

    const recovery = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: BILLING_SYSTEM_USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const settled = await recovery.settle({
      operationId: 'ask:guest:recovered',
      meterId: 'ai',
      nativeUnits: 92,
      customerChargeCents: 92,
    });
    if (settled.duplicate) throw new Error('Expected a new settlement');
    expect(settled.ledger.actorUserId).toBe(guestId);
    const dashboard = await recovery.getDashboard();
    expect(dashboard.activeMemberCount).toBe(1);
    expect(dashboard.freeRemaining.includedUsageCents).toBe(300);
  });

  it('releases unused reservations', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const reserved = await scope.reserve({
      operationId: 'op-release',
      meterId: 'recall_minutes',
      reservedNativeUnits: 10,
      reservedChargeCents: 0,
    });
    expect(reserved.ok).toBe(true);
    const released = await scope.release('op-release');
    expect(released.ok).toBe(true);
    expect(released.missing).toBe(false);
  });

  it('applies included discount first and leaves the Polar invoice for the remainder', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 50, wallet_balance_cents = 1000,
          spend_cap_cents = 10000, polar_customer_id = 'cus_team',
          polar_subscription_id = 'sub_team', polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-discount',
      meterId: 'ai',
      reservedNativeUnits: 80,
      reservedChargeCents: 80,
    });
    expect(reserved.ok).toBe(true);
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);

    const settled = await scope.settle({
      operationId: 'op-discount',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({
        discount_cents: 50,
        invoice_cents: 30,
        polar_ingest_units: 30,
        polar_ingest_charge_cents: 30,
        polar_ingest_status: 'pending',
      });
    }
    const after = await scope.getAccount();
    expect(after.reservedBalanceCents).toBe(0);
    expect(after.walletBalanceCents).toBe(1000);
    expect(after.includedDiscountRemainingCents).toBe(0);
  });

  it('records invoice cents without freezing when the wallet balance is below the charge', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, wallet_balance_cents = 80,
          spend_cap_cents = 10000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-excess',
      meterId: 'ai',
      reservedNativeUnits: 80,
      reservedChargeCents: 80,
    });
    expect(reserved.ok).toBe(true);

    const settled = await scope.settle({
      operationId: 'op-excess',
      meterId: 'ai',
      nativeUnits: 200,
      customerChargeCents: 200,
    });
    expect(settled.ok).toBe(true);
    expect(settled.duplicate).toBe(false);
    if (!settled.duplicate) {
      expect(settled.ledger.customerChargeCents).toBe(200);
      expect(settled.ledger.metadata).toMatchObject({
        invoice_cents: 200,
        polar_ingest_status: 'pending',
        polar_ingest_block: 'missing_subscription_price',
      });
    }
    const alerts = await pg.query<{ reason: string; meter_id: string }>(
      `SELECT reason, meter_id FROM billing_unbilled_alerts
       WHERE team_id = '${TEAM_ID}' AND resolved_at IS NULL`,
    );
    expect(alerts.rows).toEqual([{ reason: 'missing_subscription_price', meter_id: 'ai' }]);
    const after = await scope.getAccount();
    expect(after.walletBalanceCents).toBe(80);
    expect(after.billingState).toBe('team_active');
    expect(after.spendCapCents).toBe(10_000);
  });

  it('does not freeze a paid plan when the wallet is empty and the spend cap still has room', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, wallet_balance_cents = 80,
          spend_cap_cents = 10000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-partial-topup',
      meterId: 'ai',
      reservedNativeUnits: 80,
      reservedChargeCents: 80,
    });
    expect(reserved.ok).toBe(true);
    const settled = await scope.settle({
      operationId: 'op-partial-topup',
      meterId: 'ai',
      nativeUnits: 200,
      customerChargeCents: 200,
    });
    expect(settled.ok).toBe(true);
    const after = await scope.getAccount();
    expect(after.walletBalanceCents).toBe(80);
    expect(after.billingState).toBe('team_active');
  });

  it('restores a frozen paid account when the spend cap is raised', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'read_only',
          wallet_balance_cents = 1000, spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const row = await scope.setSpendCap(2_500);
    expect(row.billingState).toBe('team_active');
    expect(row.spendCapCents).toBe(2_500);
  });

  it('restores a read-only paid account when the spend cap is raised even if an old shortfall row remains', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'read_only',
          wallet_balance_cents = 0, spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'refund-shortfall',
      kind: 'reversal',
      meterId: 'ai',
      nativeUnits: '0',
      customerChargeCents: 0,
      billable: false,
      nonBillableReason: 'wallet_refund',
      operationClass: 'wallet_refund',
      metadata: { cents: 1000, wallet_shortfall_cents: 400 },
    });
    const row = await scope.setSpendCap(10_000);
    expect(row.billingState).toBe('team_active');
    expect(row.spendCapCents).toBe(10_000);
  });

  it('does not take a Free wallet lock for in-allowance usage when live charging is on', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'free', billing_state = 'free',
          wallet_balance_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-free-live',
      meterId: 'ai',
      reservedNativeUnits: 100,
      reservedChargeCents: 100,
    });
    expect(reserved.ok).toBe(true);
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);
    const [row] = await db
      .select()
      .from(billingUsageReservations)
      .where(eq(billingUsageReservations.operationId, 'op-free-live'));
    expect(row?.metadata).toMatchObject({
      billable_charge_cents: 0,
      invoice_reserved_cents: 0,
      wallet_lock_cents: 0,
    });
  });

  it('expires stale reservations and releases the wallet lock', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 500, included_discount_remaining_cents = 0,
          spend_cap_cents = 10000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-expire',
      meterId: 'ai',
      reservedNativeUnits: 80,
      reservedChargeCents: 80,
      ttlMs: 1,
    });
    expect(reserved.ok).toBe(true);
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
    const expired = await expireStaleBillingReservations({ db, teamId: TEAM_ID });
    expect(expired).toBe(1);
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);
  });

  it('does not expire reservations that still need a Recall leave retry', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 500, included_discount_remaining_cents = 0,
          spend_cap_cents = 10000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-recall-leave',
      meterId: 'recall_minutes',
      reservedNativeUnits: 30,
      reservedChargeCents: 90,
      ttlMs: 1,
    });
    expect(reserved.ok).toBe(true);
    await pg.exec(`
      UPDATE billing_usage_reservations
      SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"pending_recall_leave_bot_id":"bot-keep"}'::jsonb,
          expires_at = NOW() - INTERVAL '1 hour'
      WHERE team_id = '${TEAM_ID}' AND operation_id = 'op-recall-leave';
    `);
    const expired = await expireStaleBillingReservations({ db, teamId: TEAM_ID });
    expect(expired).toBe(0);
    const [row] = await db
      .select()
      .from(billingUsageReservations)
      .where(eq(billingUsageReservations.operationId, 'op-recall-leave'));
    expect(row?.state).toBe('reserved');
  });

  it('keeps a prior-month pending reservation off this month spend cap', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const priorMonth = new Date(monthStart.getTime() - 24 * 60 * 60 * 1000);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, included_discount_remaining_cents = 0,
          spend_cap_cents = 100
      WHERE team_id = '${TEAM_ID}';
    `);
    await db.insert(billingUsageReservations).values({
      teamId: TEAM_ID,
      operationId: 'op-cap-prior-month',
      meterId: 'ai',
      reservedNativeUnits: '1000',
      reservedChargeCents: 1000,
      state: 'reserved',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: priorMonth,
      metadata: {
        list_charge_cents: 1000,
        metered_charge_cents: 1000,
        cap_eligible_reserved_cents: 1000,
        discount_reserved_cents: 0,
      },
    });
    const reserved = await scope.reserve({
      operationId: 'op-cap-this-month',
      meterId: 'ai',
      reservedNativeUnits: 50,
      reservedChargeCents: 50,
    });
    expect(reserved.ok).toBe(true);
  });

  it('counts only the current-month slice of a pending Recall reservation', async () => {
    // Keep the session within its intended month regardless of the wall clock.
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    await db.insert(billingUsageReservations).values({
      teamId: TEAM_ID,
      operationId: 'op-recall-span',
      meterId: 'recall_minutes',
      reservedNativeUnits: '60',
      reservedChargeCents: 180,
      state: 'reserved',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: new Date(monthStart.getTime() - 30 * 60 * 1000),
      metadata: { list_charge_cents: 180, cap_eligible_reserved_cents: 180 },
    });
    await scope.settle({
      operationId: 'ai:shared-pool',
      meterId: 'ai',
      nativeUnits: 202.4,
      customerChargeCents: 202,
    });
    const fit = await scope.reserve({
      operationId: 'op-recall-fit',
      meterId: 'recall_minutes',
      reservedNativeUnits: 30,
      reservedChargeCents: 90,
    });
    expect(fit.ok).toBe(true);
    await scope.release('op-recall-fit');
    const over = await scope.reserve({
      operationId: 'op-recall-over',
      meterId: 'recall_minutes',
      reservedNativeUnits: 31,
      reservedChargeCents: 93,
    });
    expect(over.ok).toBe(false);
    if (!over.ok) expect(over.code).toBe('free_allowance_reached');
  });

  it('holds only the in-window minutes of a Recall reservation against included discount', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const monthStart = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1));
    const periodEnds = new Date(monthStart);
    periodEnds.setUTCMonth(periodEnds.getUTCMonth() + 1);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 100, spend_cap_cents = 100000,
          period_started_at = '${monthStart.toISOString()}',
          period_ends_at = '${periodEnds.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    await db.insert(billingUsageReservations).values({
      teamId: TEAM_ID,
      operationId: 'op-recall-discount-span',
      meterId: 'recall_minutes',
      reservedNativeUnits: '60',
      reservedChargeCents: 180,
      state: 'reserved',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      createdAt: new Date(monthStart.getTime() - 30 * 60 * 1000),
      metadata: { discount_reserved_cents: 60, cap_eligible_reserved_cents: 0 },
    });
    const reserved = await scope.reserve({
      operationId: 'op-discount-after-span',
      meterId: 'ai',
      reservedNativeUnits: 80,
      reservedChargeCents: 80,
    });
    expect(reserved.ok).toBe(true);
    if (reserved.ok) {
      expect(reserved.reservation.metadata).toMatchObject({
        discount_reserved_cents: 70,
        invoice_reserved_cents: 10,
      });
    }
  });

  it('counts pending reservations against the spend cap', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, included_discount_remaining_cents = 0,
          spend_cap_cents = 1000
      WHERE team_id = '${TEAM_ID}';
    `);
    const first = await scope.reserve({
      operationId: 'op-cap-a',
      meterId: 'ai',
      reservedNativeUnits: 600,
      reservedChargeCents: 600,
    });
    expect(first.ok).toBe(true);
    const second = await scope.reserve({
      operationId: 'op-cap-b',
      meterId: 'ai',
      reservedNativeUnits: 600,
      reservedChargeCents: 600,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('spend_cap_reached');
  });

  it('rejects billable spend when the paid spend cap is 0', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, included_discount_remaining_cents = 0,
          spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-zero-cap',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) expect(reserved.code).toBe('spend_cap_reached');
  });

  it('does not spend included usage discount on extra member-days', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, included_discount_remaining_cents = 6000,
          spend_cap_cents = 10000
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-member-days',
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: 7,
    });
    expect(settled.ok).toBe(true);
    const account = await scope.getAccount();
    expect(account.includedDiscountRemainingCents).toBe(6000);
    expect(account.walletBalanceCents).toBe(5000);
    expect(account.billingState).toBe('team_active');
  });

  it('ingests extra member-days as member-month fractions at the commercial price', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, included_discount_remaining_cents = 6000,
          spend_cap_cents = 10000, polar_customer_id = 'cus_members',
          polar_subscription_id = 'sub_team', polar_product_id = '${POLAR_PRODUCT_IDS.team}',
          price_override = '{"includedActiveMembers":1,"additionalMemberCents":400,"meteredDiscountPercent":50}'::jsonb
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-extra-member',
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: 1,
    });
    expect(settled.ok).toBe(true);
    const days = daysInPeriodYm(periodYmUtc());
    const listCents = memberDayChargeDelta({
      previousNativeUnits: 0,
      nextNativeUnits: 1,
      centsPerMemberMonth: 400,
      daysInMonth: days,
    });
    const invoiceCents = applyMeteredDiscountCents(listCents, 50);
    if (!settled.duplicate) {
      expect(settled.ledger.customerChargeCents).toBe(invoiceCents);
      expect(settled.ledger.metadata).toMatchObject({
        discount_cents: 0,
        invoice_cents: invoiceCents,
        polar_ingest_name: 'timeline_extra_member_days',
        polar_ingest_units: polarMemberMonthUnits(invoiceCents),
        polar_ingest_charge_cents: invoiceCents,
        polar_ingest_status: 'pending',
      });
    }
    expect(provider.events).toEqual([
      expect.objectContaining({
        name: 'timeline_extra_member_days',
        units: polarMemberMonthUnits(invoiceCents),
        externalCustomerId: TEAM_ID,
      }),
    ]);
    const account = await scope.getAccount();
    expect(account.includedDiscountRemainingCents).toBe(6000);
    expect(account.billingState).toBe('team_active');
  });

  it('retains legacy EUR member-day invoice intent without charging the active USD Team', async () => {
    vi.setSystemTime(new Date('2026-11-20T12:00:00.000Z'));
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await db
      .update(teamBillingAccounts)
      .set({
        planId: 'team',
        billingState: 'team_active',
        teamSeatTerms: { paidSeats: 1, highWaterSeats: 1, includedUsageCents: 1200 },
        includedDiscountRemainingCents: 1000,
        spendCapCents: 10,
        periodStartedAt: new Date('2026-11-15T00:00:00.000Z'),
        periodEndsAt: new Date('2026-12-15T00:00:00.000Z'),
        polarCustomerId: 'cus_team',
        polarSubscriptionId: 'sub_usd_team',
        polarProductId: POLAR_PRODUCT_IDS.team,
      })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    await db.insert(billingUsageCounters).values({
      teamId: TEAM_ID,
      periodYm: '2026-11',
      meterId: 'ai',
      nativeUnits: '7.36',
      customerChargeCents: 8,
      capEligibleChargeCents: 8,
    });
    const usage = {
      operationId: 'member_days:legacy-team',
      meterId: 'member_days' as const,
      nativeUnits: 1,
      customerChargeCents: 7,
      pricingPlanId: 'team' as const,
      pricingAdditionalMemberCents: 200,
      pricingPeriodYm: '2026-11',
      usageAt: new Date('2026-11-10T12:00:00.000Z'),
      metadata: { presentation_currency: 'USD' },
    };
    expect(await scope.settle(usage)).toMatchObject({
      ok: true,
      duplicate: false,
      ledger: {
        customerChargeCents: 7,
        metadata: {
          presentation_currency: 'EUR',
          discount_cents: 0,
          invoice_cents: 7,
          cap_eligible_cents: 0,
          polar_ingest_status: 'pending',
          polar_ingest_block: 'missing_subscription_price',
          polar_ingest_name: 'timeline_extra_member_days',
          polar_ingest_charge_cents: 7,
        },
      },
    });
    expect(await scope.settle(usage)).toEqual({ ok: true, duplicate: true });
    await flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID });
    expect(provider.events).toEqual([]);
    expect(
      await db
        .select()
        .from(billingUnbilledAlerts)
        .where(eq(billingUnbilledAlerts.teamId, TEAM_ID)),
    ).toMatchObject([{ meterId: 'member_days', periodYm: '2026-11' }]);
    expect((await scope.getDashboard()).meteredSpendCents).toBe(8);
    expect(await scope.getAccount()).toMatchObject({
      billingState: 'team_active',
      spendCapCents: 10,
      includedDiscountRemainingCents: 1000,
    });
  });

  it('keeps same-month member-day charges out of the newly activated USD Team cap', async () => {
    vi.setSystemTime(new Date('2026-11-10T12:00:00.000Z'));
    enableCoveredPolar('team');
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    const customer = { id: 'cus_team', external_id: TEAM_ID };
    const legacyProductId = 'prod_team_eur';
    const legacy = {
      id: 'sub_team_eur',
      product_id: legacyProductId,
      customer,
      currency: 'eur',
      current_period_start: '2026-10-15T12:00:00.000Z',
      current_period_end: '2026-11-15T12:00:00.000Z',
    };
    await handlePolarWebhookEvent({
      db,
      chargesEnabled: true,
      products: { ...POLAR_PRODUCT_IDS, team: legacyProductId },
      payload: { type: 'subscription.active', data: { ...legacy, status: 'active' } },
    });
    const legacySettlement = await scope.settle({
      operationId: 'member_days:before-usd-team',
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: 7,
    });
    expect(legacySettlement).toMatchObject({
      ok: true,
      ledger: {
        metadata: { presentation_currency: 'EUR', invoice_cents: 7, cap_eligible_cents: 7 },
      },
    });
    expect((await scope.getDashboard()).meteredSpendCents).toBe(7);

    vi.setSystemTime(new Date('2026-11-15T12:00:00.000Z'));
    await handlePolarWebhookEvent({
      db,
      chargesEnabled: true,
      products: { ...POLAR_PRODUCT_IDS, team: legacyProductId },
      payload: { type: 'subscription.revoked', data: { ...legacy, status: 'canceled' } },
    });
    await handlePolarWebhookEvent({
      db,
      chargesEnabled: true,
      products: POLAR_PRODUCT_IDS,
      payload: {
        type: 'subscription.active',
        data: {
          id: 'sub_team_usd',
          product_id: POLAR_PRODUCT_IDS.team,
          customer,
          currency: 'usd',
          status: 'active',
          seats: 1,
          recurring_interval: 'month',
          recurring_interval_count: 1,
          current_period_start: '2026-11-15T12:00:00.000Z',
          current_period_end: '2026-12-15T12:00:00.000Z',
        },
      },
    });
    expect(await scope.getAccount()).toMatchObject({
      billingState: 'team_active',
      polarSubscriptionId: 'sub_team_usd',
      teamSeatTerms: { paidSeats: 1 },
      includedDiscountRemainingCents: 1200,
      spendCapCents: 0,
    });
    expect((await scope.getDashboard()).meteredSpendCents).toBe(0);

    await scope.settle({
      operationId: 'ai:spend-included-usd',
      meterId: 'ai',
      nativeUnits: 1104,
      customerChargeCents: 1104,
    });
    await scope.setSpendCap(2);
    const usage = { operationId: 'ai:opted-in-usd', meterId: 'ai' as const };
    expect(
      await scope.reserve({ ...usage, reservedNativeUnits: 1.84, reservedChargeCents: 1.84 }),
    ).toMatchObject({ ok: true, reservation: { reservedChargeCents: 2 } });
    expect(
      await scope.settle({ ...usage, nativeUnits: 18.4, customerChargeCents: 18 }),
    ).toMatchObject({
      ok: true,
      ledger: {
        metadata: { presentation_currency: 'USD', invoice_cents: 2, cap_eligible_cents: 2 },
      },
    });
    expect(await scope.getAccount()).toMatchObject({
      billingState: 'team_active',
      includedDiscountRemainingCents: 0,
      spendCapCents: 2,
    });
    const dashboard = await scope.getDashboard();
    expect(dashboard.meteredSpendCents).toBe(2);
    expect(dashboard.meters.member_days).toMatchObject({
      nativeUnits: 1,
      customerChargeCents: 7,
      capEligibleChargeCents: 7,
    });
  });

  it('settles USD Enterprise AI and capture in dollars while counting bundled infrastructure', async () => {
    const productId = enableCoveredPolar('enterprise');
    const provider = createFakeBillingProvider();
    provider.pricedEventNamesByProduct.set(productId, [
      'timeline_ai_eur_cents',
      'timeline_recall_minutes',
    ]);
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    const now = Date.now();
    await db
      .update(teamBillingAccounts)
      .set({
        planId: 'enterprise',
        billingState: 'enterprise_active',
        enterprisePlatformFeeCurrency: 'USD',
        polarCustomerId: 'cus_enterprise',
        polarSubscriptionId: 'sub_enterprise',
        polarProductId: productId,
        periodStartedAt: new Date(now - 60_000),
        periodEndsAt: new Date(now + 60_000),
        shadowBilling: false,
      })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));

    for (const [meterId, nativeUnits] of [
      ['accepted_sources', 20],
      ['email_units', 100],
      ['storage_gb_month', 1],
    ] as const) {
      expect(
        await scope.settle({
          operationId: `bundle:${meterId}`,
          meterId,
          nativeUnits,
          customerChargeCents: 1,
        }),
      ).toMatchObject({
        ok: true,
        ledger: {
          customerChargeCents: 0,
          metadata: { invoice_cents: 0, polar_ingest_status: 'not_required' },
        },
      });
      const [counter] = await db
        .select()
        .from(billingUsageCounters)
        .where(
          and(eq(billingUsageCounters.teamId, TEAM_ID), eq(billingUsageCounters.meterId, meterId)),
        );
      expect(Number(counter?.nativeUnits)).toBe(nativeUnits);
    }

    expect(
      await scope.reserve({
        operationId: 'ai:enterprise-usd',
        meterId: 'ai',
        reservedNativeUnits: 92,
        reservedChargeCents: 92,
      }),
    ).toMatchObject({ ok: true, reservation: { metadata: { invoice_reserved_cents: 100 } } });
    expect(
      await scope.settle({
        operationId: 'ai:enterprise-usd',
        meterId: 'ai',
        nativeUnits: 92,
        customerChargeCents: 92,
      }),
    ).toMatchObject({
      ok: true,
      ledger: {
        customerChargeCents: 100,
        metadata: { presentation_currency: 'USD', invoice_cents: 100 },
      },
    });
    expect(
      await scope.settle({
        operationId: 'recall:enterprise-usd',
        meterId: 'recall_minutes',
        nativeUnits: 2,
        customerChargeCents: 6,
      }),
    ).toMatchObject({
      ok: true,
      ledger: {
        customerChargeCents: 6,
        metadata: { presentation_currency: 'USD', invoice_cents: 6 },
      },
    });
    expect(provider.events.map(({ name, units }) => ({ name, units }))).toEqual([
      { name: 'timeline_ai_eur_cents', units: 100 },
      { name: 'timeline_recall_minutes', units: 2 },
    ]);
    expect(await db.select().from(billingUnbilledAlerts)).toHaveLength(0);
    expect((await scope.getDashboard()).meteredSpendCents).toBe(0);
  });

  it('keeps the USD Enterprise storage bundle after renewal and after downgrade', async () => {
    const productId = enableCoveredPolar('enterprise');
    const provider = createFakeBillingProvider();
    provider.pricedEventNamesByProduct.set(productId, ['timeline_ai_eur_cents']);
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    vi.setSystemTime(new Date('2026-10-01T00:00:00.000Z'));
    const subscription = {
      id: 'sub_enterprise_storage',
      product_id: productId,
      customer: { id: 'cus_enterprise', external_id: TEAM_ID },
      status: 'active',
      currency: 'usd',
    };
    for (const [start, end] of [
      ['2026-10-01', '2026-11-01'],
      ['2026-11-01', '2026-12-01'],
    ]) {
      vi.setSystemTime(new Date(`${start}T00:00:00.000Z`));
      await handlePolarWebhookEvent({
        db,
        chargesEnabled: true,
        products: POLAR_PRODUCT_IDS,
        payload: {
          type: 'subscription.active',
          data: {
            ...subscription,
            modified_at: `${start}T00:00:00.000Z`,
            current_period_start: `${start}T00:00:00.000Z`,
            current_period_end: `${end}T00:00:00.000Z`,
          },
        },
      });
      expect((await scope.getAccount()).enterprisePlatformFeeCurrency).toBe('USD');
    }
    for (const [day, status] of [
      ['2026-10-30', 'enterprise_active'],
      ['2026-10-31', 'restricted'],
    ] as const) {
      if (status === 'restricted') {
        vi.setSystemTime(new Date('2026-11-03T12:00:00.000Z'));
        await handlePolarWebhookEvent({
          db,
          chargesEnabled: true,
          products: POLAR_PRODUCT_IDS,
          payload: {
            type: 'subscription.revoked',
            data: {
              ...subscription,
              status: 'canceled',
              modified_at: '2026-11-03T12:00:00.000Z',
            },
          },
        });
      }
      expect((await scope.getAccount()).billingState).toBe(status);
      expect(
        await scope.settle({
          operationId: `storage:${day}`,
          meterId: 'storage_gb_month',
          nativeUnits: 4,
          customerChargeCents: 100,
          usageAt: new Date(`${day}T12:00:00.000Z`),
          pricingPeriodYm: '2026-10',
          pricingPlanId: 'enterprise',
        }),
      ).toMatchObject({
        ok: true,
        ledger: {
          customerChargeCents: 0,
          metadata: { invoice_cents: 0, polar_ingest_status: 'not_required' },
        },
      });
    }
    expect(provider.events).toEqual([]);
  });

  it.each([
    ['USD', 'team'],
    ['EUR', 'team'],
    ['USD', 'enterprise'],
  ] as const)(
    'keeps a %s Enterprise reservation out of replacement %s spending',
    async (currency, replacementPlan) => {
      enableCoveredPolar('enterprise');
      const provider = createFakeBillingProvider();
      const scope = createBillingScope({
        db,
        teamId: TEAM_ID,
        userId: USER_ID,
        ensureMember: () => Promise.resolve('owner'),
        provider,
      });
      await scope.getAccount();
      await db
        .update(teamBillingAccounts)
        .set({
          planId: 'enterprise',
          billingState: 'enterprise_active',
          enterprisePlatformFeeCurrency: currency,
          polarCustomerId: 'cus_enterprise',
          polarSubscriptionId: 'sub_enterprise',
          polarProductId: POLAR_PRODUCT_IDS.enterprise,
          shadowBilling: false,
        })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      expect(
        await scope.reserve({
          operationId: 'ai:old-enterprise',
          meterId: 'ai',
          reservedNativeUnits: 92,
          reservedChargeCents: 92,
        }),
      ).toMatchObject({ ok: true });
      await db
        .update(teamBillingAccounts)
        .set({
          planId: replacementPlan,
          billingState: replacementPlan === 'team' ? 'team_active' : 'enterprise_active',
          ...(replacementPlan === 'enterprise'
            ? { arrangement: 'comped' as const, compReason: 'test' }
            : {}),
          enterprisePlatformFeeCurrency: null,
          polarSubscriptionId: 'sub_replacement',
          polarProductId: POLAR_PRODUCT_IDS[replacementPlan],
          spendCapCents: 95,
        })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));

      const usage = {
        operationId: 'ai:old-enterprise',
        meterId: 'ai' as const,
        nativeUnits: 92,
        customerChargeCents: 92,
      };
      const amount = currency === 'USD' ? 100 : 92;
      expect(await scope.settle(usage)).toMatchObject({
        ok: true,
        ledger: {
          customerChargeCents: amount,
          metadata: {
            invoice_cents: amount,
            cap_eligible_cents: 0,
            polar_ingest_status: replacementPlan === 'team' ? 'pending' : 'not_required',
          },
        },
      });
      expect(await scope.settle(usage)).toEqual({ ok: true, duplicate: true });
      await flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID });
      expect(provider.events).toEqual([]);
      expect(await scope.getAccount()).toMatchObject({
        billingState: replacementPlan === 'team' ? 'team_active' : 'enterprise_active',
        spendCapCents: 95,
      });
      expect((await scope.getDashboard()).meteredSpendCents).toBe(0);
    },
  );

  it('holds an untagged older Enterprise invoice after activation of a USD Team subscription', async () => {
    vi.setSystemTime(new Date('2026-11-24T12:00:00.000Z'));
    enableCoveredPolar('team');
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    await recordBillingPlan(db, TEAM_ID, 'enterprise', new Date('2026-11-01T00:00:00.000Z'));
    await recordBillingPlan(
      db,
      TEAM_ID,
      'team',
      new Date('2026-11-20T00:00:00.000Z'),
      undefined,
      true,
    );
    await db
      .update(teamBillingAccounts)
      .set({
        planId: 'team',
        billingState: 'team_active',
        shadowBilling: false,
        polarCustomerId: 'cus_team',
        polarSubscriptionId: 'sub_team',
        polarProductId: POLAR_PRODUCT_IDS.team,
        teamSeatTerms: { paidSeats: 1, highWaterSeats: 1, includedUsageCents: 1200 },
      })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    const usageAt = new Date('2026-11-10T12:00:00.000Z');
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'ai:old-untagged-enterprise',
      kind: 'settlement',
      meterId: 'ai',
      nativeUnits: '92',
      customerChargeCents: 92,
      occurredAt: usageAt,
      billable: true,
      metadata: {
        usage_at: usageAt.toISOString(),
        invoice_cents: 92,
        polar_ingest_status: 'pending',
        polar_ingest_name: 'timeline_ai_eur_cents',
        polar_ingest_units: 92,
        polar_ingest_charge_cents: 92,
        polar_ingest_customer_id: TEAM_ID,
        polar_ingest_operation_id: 'ai:old-untagged-enterprise',
        polar_ingest_period_ym: '2026-11',
      },
    });
    await flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID });
    expect(provider.events).toEqual([]);
    const [ledger] = await db
      .select()
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.operationId, 'ai:old-untagged-enterprise'));
    expect(ledger?.metadata.polar_ingest_status).toBe('pending');
  });

  it('stamps the verified Enterprise contract currency only when that contract priced the usage', async () => {
    vi.setSystemTime(new Date('2026-11-20T12:00:00.000Z'));
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    await db
      .update(teamBillingAccounts)
      .set({
        planId: 'enterprise',
        billingState: 'enterprise_active',
        enterprisePlatformFeeCurrency: 'USD',
        periodStartedAt: new Date('2026-11-15T00:00:00.000Z'),
        periodEndsAt: new Date('2026-12-15T00:00:00.000Z'),
      })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    const usage = {
      meterId: 'ai' as const,
      nativeUnits: 46,
      customerChargeCents: 46,
      pricingPlanId: 'enterprise' as const,
      metadata: { presentation_currency: 'EUR' },
    };
    const live = await scope.settle({ ...usage, operationId: 'ai:current-enterprise' });
    expect(live).toMatchObject({
      ok: true,
      ledger: {
        customerChargeCents: 46,
        metadata: { presentation_currency: 'USD' },
      },
    });
    const historical = await scope.settle({
      ...usage,
      operationId: 'ai:historical-enterprise',
      usageAt: new Date('2026-10-20T12:00:00.000Z'),
    });
    if (historical.duplicate) throw new Error('Expected a new settlement');
    expect(historical.ledger.metadata).toHaveProperty('presentation_currency', null);

    await db
      .update(teamBillingAccounts)
      .set({ planId: 'free', billingState: 'free' })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    const delayed = await scope.settle({
      ...usage,
      operationId: 'ai:downgraded-enterprise',
      usageAt: new Date('2026-11-19T12:00:00.000Z'),
    });
    if (delayed.duplicate) throw new Error('Expected a new settlement');
    expect(delayed.ledger.metadata).toHaveProperty('presentation_currency', null);
  });

  it('keeps a comped extra member-day off Polar and still freezes at the spend cap', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'comped', shadow_billing = false, plan_id = 'team',
          billing_state = 'team_active', wallet_balance_cents = 5000,
          included_discount_remaining_cents = 6000, spend_cap_cents = 0,
          polar_customer_id = 'cus_comp_members', comp_reason = 'internal'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-comp-member',
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: 1,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.customerChargeCents).toBeGreaterThan(0);
      expect(settled.ledger.metadata).toMatchObject({ polar_ingest_status: 'not_required' });
    }
    expect(provider.events).toHaveLength(0);
    const account = await scope.getAccount();
    expect(account.billingState).toBe('read_only');
    expect(account.includedDiscountRemainingCents).toBe(6000);
  });

  it('unwinds a historical wallet lock and does not lock new reservations', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 500, included_discount_remaining_cents = 0,
          spend_cap_cents = 10000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-lock-live',
      meterId: 'ai',
      reservedNativeUnits: 80,
      reservedChargeCents: 80,
    });
    expect(reserved.ok).toBe(true);
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET reserved_balance_cents = 80
      WHERE team_id = '${TEAM_ID}';
      UPDATE billing_usage_reservations
      SET metadata = COALESCE(metadata, '{}'::jsonb) || '{"wallet_lock_cents":80}'::jsonb
      WHERE team_id = '${TEAM_ID}' AND operation_id = 'op-lock-live';
    `);
    delete process.env.BILLING_CHARGES_ENABLED;
    resetEnvForTests();
    await scope.release('op-lock-live');
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);

    await pg.exec(`
      UPDATE team_billing_accounts
      SET reserved_balance_cents = 0, wallet_balance_cents = 500
      WHERE team_id = '${TEAM_ID}';
    `);
    const shadowReserved = await scope.reserve({
      operationId: 'op-lock-shadow',
      meterId: 'ai',
      reservedNativeUnits: 80,
      reservedChargeCents: 80,
    });
    expect(shadowReserved.ok).toBe(true);
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);
    enableLiveCharging();
    await scope.release('op-lock-shadow');
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);
  });

  it('blocks reservation when billing state is past_due', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'past_due',
          wallet_balance_cents = 5000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-past-due',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) expect(reserved.code).toBe('usage_limit_reached');
  });

  it('counts in-flight Free reservations against the native allowance', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.settle({
      operationId: 'op-email-fill',
      meterId: 'email_units',
      nativeUnits: 499,
      customerChargeCents: 0,
    });
    const first = await scope.reserve({
      operationId: 'op-email-a',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    expect(first.ok).toBe(true);
    const second = await scope.reserve({
      operationId: 'op-email-b',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('free_allowance_reached');
  });

  it('re-reserves a released operation id after a failed provider attempt', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const first = await scope.reserve({
      operationId: 'op-retry',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    expect(first.ok).toBe(true);
    await scope.release('op-retry');
    const retry = await scope.reserve({
      operationId: 'op-retry',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    expect(retry.ok).toBe(true);
    if (retry.ok) expect(retry.alreadySettled).toBeUndefined();
  });

  it('does not treat a settled reservation as an active lock', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.reserve({
      operationId: 'op-settled',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    await scope.settle({
      operationId: 'op-settled',
      meterId: 'email_units',
      nativeUnits: 1,
      customerChargeCents: 0,
    });
    const retry = await scope.reserve({
      operationId: 'op-settled',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    expect(retry.ok).toBe(true);
    if (retry.ok) expect(retry.alreadySettled).toBe(true);
  });

  it('does not freeze a lowered cap when a prior month is settled', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 1000
      WHERE team_id = '${TEAM_ID}';
      INSERT INTO billing_usage_counters (team_id, period_ym, meter_id, native_units, customer_charge_cents)
      VALUES ('${TEAM_ID}', '2026-09', 'storage_gb_month', 10, 2000);
    `);
    const settled = await scope.settle({
      operationId: 'storage_gb:backfill:2026-09-cap',
      meterId: 'storage_gb_month',
      nativeUnits: 1,
      customerChargeCents: 25,
      usageAt: new Date('2026-09-30T12:00:00Z'),
      pricingPeriodYm: '2026-09',
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) expect(settled.ledger.customerChargeCents).toBe(25);
    const after = await scope.getAccount();
    expect(after.billingState).toBe('team_active');
    expect(after.spendCapCents).toBe(1_000);
    const [counter] = await db
      .select()
      .from(billingUsageCounters)
      .where(
        and(
          eq(billingUsageCounters.teamId, TEAM_ID),
          eq(billingUsageCounters.meterId, 'storage_gb_month'),
        ),
      );
    expect(counter?.periodYm).toBe('2026-09');
    expect(counter?.customerChargeCents).toBe(2_025);
  });

  it('still freezes when the current period exceeds the spend cap', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const currentYm = periodYmUtc();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 1000
      WHERE team_id = '${TEAM_ID}';
      INSERT INTO billing_usage_counters (
        team_id, period_ym, meter_id, native_units, customer_charge_cents, cap_eligible_charge_cents
      )
      VALUES ('${TEAM_ID}', '${currentYm}', 'ai', 900, 900, 900);
    `);
    const settled = await scope.settle({
      operationId: 'op-current-cap',
      meterId: 'ai',
      nativeUnits: 200,
      customerChargeCents: 200,
    });
    expect(settled.ok).toBe(true);
    const after = await scope.getAccount();
    expect(after.billingState).toBe('read_only');
    expect(after.spendCapCents).toBe(0);
  });

  it('prices a backfilled member-day with that month length', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'team', billing_state = 'team_active'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'member_days:backfill:2026-02-15',
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: 1,
      usageAt: new Date('2026-02-15T12:00:00Z'),
      pricingPeriodYm: '2026-02',
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) expect(settled.ledger.customerChargeCents).toBe(7);
    const [counter] = await db
      .select()
      .from(billingUsageCounters)
      .where(
        and(
          eq(billingUsageCounters.teamId, TEAM_ID),
          eq(billingUsageCounters.meterId, 'member_days'),
        ),
      );
    expect(counter?.periodYm).toBe('2026-02');
  });

  it('refills an elapsed included discount before pricing the next charge', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const ended = new Date(Date.now() - 60 * 60 * 1000);
    const started = new Date(ended);
    started.setUTCMonth(started.getUTCMonth() - 1);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000,
          period_started_at = '${started.toISOString()}',
          period_ends_at = '${ended.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'ai:after-renewal',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({
        discount_cents: 40,
        invoice_cents: 0,
      });
    }
    const after = await scope.getAccount();
    expect(after.includedDiscountRemainingCents).toBe(5_960);
    expect(after.periodStartedAt?.toISOString()).toBe(ended.toISOString());
    expect(after.periodEndsAt && after.periodEndsAt > new Date()).toBe(true);
    const periodEndsAt = after.periodEndsAt;

    const second = await scope.settle({
      operationId: 'ai:after-renewal-next',
      meterId: 'ai',
      nativeUnits: 10,
      customerChargeCents: 10,
    });
    expect(second.ok).toBe(true);
    if (!second.duplicate) {
      expect(second.ledger.metadata).toMatchObject({ discount_cents: 10, invoice_cents: 0 });
    }
    const later = await scope.getAccount();
    expect(later.includedDiscountRemainingCents).toBe(5_950);
    expect(later.periodEndsAt?.toISOString()).toBe(periodEndsAt?.toISOString());
  });

  it('does not refill an open included-discount window', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const ends = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const starts = new Date(ends);
    starts.setUTCMonth(starts.getUTCMonth() - 1);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 100, spend_cap_cents = 100000,
          period_started_at = '${starts.toISOString()}',
          period_ends_at = '${ends.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'ai:open-window',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({ discount_cents: 40, invoice_cents: 0 });
    }
    const after = await scope.getAccount();
    expect(after.includedDiscountRemainingCents).toBe(60);
    expect(after.periodEndsAt?.toISOString()).toBe(ends.toISOString());
  });

  it('keeps a historical charge off the allowance refilled after the live window elapsed', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const ended = new Date(Date.now() - 60 * 60 * 1000);
    const started = new Date(ended);
    started.setUTCMonth(started.getUTCMonth() - 1);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000,
          period_started_at = '${started.toISOString()}',
          period_ends_at = '${ended.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'ai:historical-after-renewal',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
      usageAt: started,
      pricingPeriodYm: `${started.getUTCFullYear()}-${String(started.getUTCMonth() + 1).padStart(2, '0')}`,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({ discount_cents: 40, invoice_cents: 0 });
    }
    const after = await scope.getAccount();
    expect(after.includedDiscountRemainingCents).toBe(6_000);
    expect(after.periodStartedAt?.toISOString()).toBe(ended.toISOString());
  });

  it('prices a recovered reservation from the window it started in', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const ended = new Date(Date.now() - 60 * 60 * 1000);
    const started = new Date(ended);
    started.setUTCMonth(started.getUTCMonth() - 1);
    const usageAt = new Date(started.getTime() + 24 * 60 * 60 * 1000);
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'ai:september-allowance',
      kind: 'settlement',
      meterId: 'ai',
      nativeUnits: '6000',
      customerChargeCents: 6_000,
      metadata: { discount_cents: 6_000, usage_at: usageAt.toISOString() },
      occurredAt: new Date(),
    });
    await db.insert(billingUsageReservations).values({
      teamId: TEAM_ID,
      operationId: 'ai:recovered-after-renewal',
      meterId: 'ai',
      reservedNativeUnits: '100',
      reservedChargeCents: 100,
      state: 'reserved',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      metadata: { worker_settlement_pending: true, provider_completed: true },
      createdAt: usageAt,
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000,
          period_started_at = '${started.toISOString()}',
          period_ends_at = '${ended.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'ai:recovered-after-renewal',
      meterId: 'ai',
      nativeUnits: 100,
      customerChargeCents: 100,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({
        discount_cents: 0,
        invoice_cents: 100,
        usage_at: usageAt.toISOString(),
      });
    }
    const after = await scope.getAccount();
    expect(after.includedDiscountRemainingCents).toBe(6_000);
    expect(after.periodStartedAt?.toISOString()).toBe(ended.toISOString());

    const laterUsage = new Date(usageAt.getTime() + 60 * 60 * 1000);
    const partial = await scope.settle({
      operationId: 'ai:earlier-window-direct',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
      usageAt: laterUsage,
    });
    expect(partial.ok).toBe(true);
    if (!partial.duplicate) {
      expect(partial.ledger.metadata).toMatchObject({ discount_cents: 0, invoice_cents: 40 });
    }
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(6_000);
  });

  it('uses the earlier window allowance that is still left', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const ended = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const started = new Date(ended);
    started.setUTCMonth(started.getUTCMonth() - 1);
    const usageAt = new Date(started.getTime() + 2 * 24 * 60 * 60 * 1000);
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'ai:september-partial',
      kind: 'settlement',
      meterId: 'ai',
      nativeUnits: '5900',
      customerChargeCents: 5_900,
      metadata: { discount_cents: 5_900, usage_at: usageAt.toISOString() },
      occurredAt: new Date(),
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000,
          period_started_at = '${started.toISOString()}',
          period_ends_at = '${ended.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const first = await scope.settle({
      operationId: 'recall:recovered-after-renewal',
      meterId: 'recall_minutes',
      nativeUnits: 20,
      customerChargeCents: 60,
      usageAt,
    });
    expect(first.ok).toBe(true);
    if (!first.duplicate) {
      expect(first.ledger.metadata).toMatchObject({ discount_cents: 60, invoice_cents: 0 });
    }
    const second = await scope.settle({
      operationId: 'email:recovered-after-renewal',
      meterId: 'email_units',
      nativeUnits: 1000,
      customerChargeCents: 250,
      usageAt: new Date(usageAt.getTime() + 60_000),
    });
    expect(second.ok).toBe(true);
    if (!second.duplicate) {
      expect(second.ledger.metadata).toMatchObject({ discount_cents: 40, invoice_cents: 210 });
    }
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(6_000);
  });

  it('reads a spent historical discount under the settlement lock', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const ended = new Date(Date.now() - 3 * 60 * 60 * 1000);
    const started = new Date(ended);
    started.setUTCMonth(started.getUTCMonth() - 1);
    const usageAt = new Date(started.getTime() + 3 * 24 * 60 * 60 * 1000);
    const periodYm = `${usageAt.getUTCFullYear()}-${String(usageAt.getUTCMonth() + 1).padStart(2, '0')}`;
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000,
          period_started_at = '${started.toISOString()}',
          period_ends_at = '${ended.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const first = await scope.settle({
      operationId: 'ai:historical-discount-first',
      meterId: 'ai',
      nativeUnits: 6_000,
      customerChargeCents: 6_000,
      usageAt,
      pricingPeriodYm: periodYm,
    });
    expect(first.ok).toBe(true);
    if (!first.duplicate) {
      expect(first.ledger.metadata).toMatchObject({ discount_cents: 6_000, invoice_cents: 0 });
    }
    const second = await scope.settle({
      operationId: 'ai:historical-discount-second',
      meterId: 'ai',
      nativeUnits: 100,
      customerChargeCents: 100,
      usageAt,
      pricingPeriodYm: periodYm,
    });
    expect(second.ok).toBe(true);
    if (!second.duplicate) {
      expect(second.ledger.metadata).toMatchObject({ discount_cents: 0, invoice_cents: 100 });
    }
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(6_000);
  });

  it('prices recovered reservations on the plan that admitted them', async () => {
    // Keep the session within its intended month regardless of the wall clock.
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'enterprise', billing_state = 'enterprise_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await Promise.all([
      scope.reserve({
        operationId: 'ai:admitted-enterprise',
        meterId: 'ai',
        reservedNativeUnits: 600,
        reservedChargeCents: 600,
      }),
      scope.reserve({
        operationId: 'recall:admitted-enterprise',
        meterId: 'recall_minutes',
        reservedNativeUnits: 80,
        reservedChargeCents: 240,
      }),
      scope.reserve({
        operationId: 'email:admitted-enterprise',
        meterId: 'email_units',
        reservedNativeUnits: 1000,
        reservedChargeCents: 250,
      }),
      scope.reserve({
        operationId: 'sources:admitted-enterprise',
        meterId: 'accepted_sources',
        reservedNativeUnits: 2000,
        reservedChargeCents: 100,
      }),
      scope.reserve({
        operationId: 'ai:caller-selects-free',
        meterId: 'ai',
        reservedNativeUnits: 600,
        reservedChargeCents: 600,
      }),
    ]);
    expect(reserved.every((row) => row.ok)).toBe(true);
    for (const row of reserved) {
      if (row.ok) expect(row.reservation.admittedPlanId).toBe('enterprise');
    }
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'free', billing_state = 'free',
          included_discount_remaining_cents = 6000, spend_cap_cents = 100000
      WHERE team_id = '${TEAM_ID}';
    `);
    const ai = await scope.settle({
      operationId: 'ai:admitted-enterprise',
      meterId: 'ai',
      nativeUnits: 600,
      customerChargeCents: 600,
    });
    const recall = await scope.settle({
      operationId: 'recall:admitted-enterprise',
      meterId: 'recall_minutes',
      nativeUnits: 80,
      customerChargeCents: 240,
    });
    const email = await scope.settle({
      operationId: 'email:admitted-enterprise',
      meterId: 'email_units',
      nativeUnits: 1000,
      customerChargeCents: 250,
    });
    const sources = await scope.settle({
      operationId: 'sources:admitted-enterprise',
      meterId: 'accepted_sources',
      nativeUnits: 2000,
      customerChargeCents: 100,
    });
    const forcedFree = await scope.settle({
      operationId: 'ai:caller-selects-free',
      meterId: 'ai',
      nativeUnits: 600,
      customerChargeCents: 600,
      pricingPlanId: 'free',
    });
    if (!ai.duplicate) {
      expect(ai.ledger.metadata).toMatchObject({
        pricing_plan_id: 'enterprise',
        list_charge_cents: 600,
        discount_cents: 0,
        invoice_cents: 600,
      });
    }
    if (!recall.duplicate) {
      expect(recall.ledger.metadata).toMatchObject({
        pricing_plan_id: 'enterprise',
        discount_cents: 0,
        invoice_cents: 240,
      });
    }
    if (!email.duplicate) {
      expect(email.ledger.metadata).toMatchObject({
        pricing_plan_id: 'enterprise',
        discount_cents: 0,
        invoice_cents: 250,
      });
    }
    if (!sources.duplicate) {
      expect(sources.ledger.metadata).toMatchObject({
        pricing_plan_id: 'enterprise',
        discount_cents: 0,
        invoice_cents: 100,
      });
    }
    if (!forcedFree.duplicate) {
      expect(forcedFree.ledger.metadata).toMatchObject({
        pricing_plan_id: 'free',
        discount_cents: 0,
        invoice_cents: 0,
      });
    }
    const after = await scope.getAccount();
    expect(after.includedDiscountRemainingCents).toBe(6_000);
    expect(after.billingState).toBe('free');
  });

  it('prices a reservation without an admitted plan from history at the usage instant', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const usageAt = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const enterpriseAt = new Date(usageAt.getTime() - 24 * 60 * 60 * 1000);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'free', billing_state = 'free',
          included_discount_remaining_cents = 6000, spend_cap_cents = 100000
      WHERE team_id = '${TEAM_ID}';
      INSERT INTO billing_plan_history (team_id, plan_id, effective_at)
      VALUES ('${TEAM_ID}', 'enterprise', '${enterpriseAt.toISOString()}');
    `);
    const settled = await scope.settle({
      operationId: 'embedding:job:failed:1',
      meterId: 'ai',
      nativeUnits: 600,
      customerChargeCents: 600,
      usageAt,
      metadata: { failed_attempt_for: 'embedding:job' },
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({
        pricing_plan_id: 'enterprise',
        discount_cents: 0,
        invoice_cents: 600,
      });
    }
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(6_000);
  });

  it('keeps a recovered Team charge on the Team included discount after a Free downgrade', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'ai:admitted-team',
      meterId: 'ai',
      reservedNativeUnits: 100,
      reservedChargeCents: 100,
    });
    const member = await scope.reserve({
      operationId: 'member:admitted-team',
      meterId: 'member_days',
      reservedNativeUnits: 1,
      reservedChargeCents: 7,
    });
    expect(reserved.ok && member.ok).toBe(true);
    if (reserved.ok) expect(reserved.reservation.admittedPlanId).toBe('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'free', billing_state = 'free',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'ai:admitted-team',
      meterId: 'ai',
      nativeUnits: 100,
      customerChargeCents: 100,
    });
    const seat = await scope.settle({
      operationId: 'member:admitted-team',
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: 7,
    });
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({
        pricing_plan_id: 'team',
        discount_cents: 100,
        invoice_cents: 0,
      });
    }
    if (!seat.duplicate) {
      expect(seat.ledger.customerChargeCents).toBeGreaterThan(0);
      expect(seat.ledger.metadata).toMatchObject({
        pricing_plan_id: 'team',
        discount_cents: 0,
      });
      expect(seat.ledger.metadata.invoice_cents).toBe(seat.ledger.customerChargeCents);
    }
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(0);
  });

  it('recovers a seat-priced Team AI overrun after downgrade using its admitted USD terms', async () => {
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts SET plan_id = 'team', billing_state = 'team_active',
        shadow_billing = false, spend_cap_cents = 0,
        team_seat_terms = '{"paidSeats":1,"highWaterSeats":1,"includedUsageCents":1200}',
        included_discount_remaining_cents = 1200,
        period_started_at = '2026-10-01', period_ends_at = '2026-11-01',
        polar_customer_id = 'cus_team', polar_subscription_id = 'sub_team',
        polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    await scope.settle({
      operationId: 'ai:previous-team-use',
      meterId: 'ai',
      nativeUnits: 1058,
      customerChargeCents: 1058,
    });
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(50);

    const operation = { operationId: 'ai:seat-priced-before-downgrade', meterId: 'ai' as const };
    const attemptedOverride = {
      team_seat_pricing_at_admission: null,
      team_overage_cap_at_admission: 5000,
    };
    expect(
      await scope.reserve({
        ...operation,
        reservedNativeUnits: 9.2,
        reservedChargeCents: 9.2,
        metadata: attemptedOverride,
      }),
    ).toMatchObject({ ok: true, reservation: { reservedChargeCents: 0 } });
    await scope.patchReservationMetadata(operation.operationId, attemptedOverride);
    const [reservation] = await db
      .select()
      .from(billingUsageReservations)
      .where(
        and(
          eq(billingUsageReservations.teamId, TEAM_ID),
          eq(billingUsageReservations.operationId, operation.operationId),
        ),
      );
    await db
      .update(teamBillingAccounts)
      .set({
        planId: 'free',
        billingState: 'free',
        teamSeatTerms: null,
        includedDiscountRemainingCents: 0,
        polarSubscriptionId: null,
        polarProductId: null,
      })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));

    const usage = { ...operation, nativeUnits: 92, customerChargeCents: 92 };
    const settlement = await scope.settle(usage);
    expect(settlement).toMatchObject({
      ok: true,
      duplicate: false,
      ledger: {
        actorUserId: USER_ID,
        customerChargeCents: 100,
        metadata: {
          pricing_plan_id: 'team',
          list_charge_cents: 92,
          discount_cents: 50,
          invoice_cents: 0,
          cap_eligible_cents: 0,
          polar_ingest_status: 'not_required',
        },
      },
    });
    expect(reservation?.metadata).toMatchObject({
      team_seat_pricing_at_admission: { includedUsageCents: 1200 },
      team_overage_cap_at_admission: 0,
    });
    expect(await scope.settle(usage)).toEqual({ ok: true, duplicate: true });
    expect((await scope.getDashboard()).meters.ai).toMatchObject({
      nativeUnits: 1150,
      customerChargeCents: 1250,
    });
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(0);
    expect(provider.events).toEqual([]);
  });

  it('keeps historical seat-priced Team storage bundled after downgrade', async () => {
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await recordBillingPlan(db, TEAM_ID, 'team', new Date('2026-10-10T00:00:00.000Z'));
    await recordBillingPlan(
      db,
      TEAM_ID,
      'team',
      new Date('2026-10-11T00:00:00.000Z'),
      undefined,
      true,
    );
    await recordBillingPlan(db, TEAM_ID, 'free', new Date('2026-10-18T00:00:00.000Z'));
    const recovered = await scope.settle({
      operationId: 'storage:historical-modern-team',
      meterId: 'storage_gb_month',
      nativeUnits: 1,
      customerChargeCents: 25,
      pricingPlanId: 'team',
      pricingPeriodYm: '2026-10',
      usageAt: new Date('2026-10-12T00:00:00.000Z'),
    });
    expect(recovered).toMatchObject({
      ok: true,
      duplicate: false,
      ledger: {
        customerChargeCents: 0,
        metadata: { list_charge_cents: 25, invoice_cents: 0, polar_ingest_status: 'not_required' },
      },
    });
    const [counter] = await db
      .select()
      .from(billingUsageCounters)
      .where(
        and(
          eq(billingUsageCounters.teamId, TEAM_ID),
          eq(billingUsageCounters.periodYm, '2026-10'),
          eq(billingUsageCounters.meterId, 'storage_gb_month'),
        ),
      );
    expect(Number(counter?.nativeUnits)).toBe(1);
    expect(counter?.customerChargeCents).toBe(0);
    expect(provider.events).toEqual([]);
  });

  it('does not use seat allowance beyond an unconfirmed meeting renewal', async () => {
    vi.setSystemTime(new Date('2026-10-31T23:59:00.000Z'));
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts SET plan_id = 'team', billing_state = 'team_active',
        shadow_billing = false, spend_cap_cents = 0,
        team_seat_terms = '{"paidSeats":1,"highWaterSeats":1,"includedUsageCents":1200}',
        included_discount_remaining_cents = 1200,
        period_started_at = '2026-10-01', period_ends_at = '2026-11-01'
      WHERE team_id = '${TEAM_ID}';
    `);
    const operation = {
      operationId: 'recall:unconfirmed-renewal',
      meterId: 'recall_minutes' as const,
    };
    expect(
      (await scope.reserve({ ...operation, reservedNativeUnits: 2, reservedChargeCents: 6 })).ok,
    ).toBe(true);
    vi.setSystemTime(new Date('2026-11-01T00:02:00.000Z'));
    const settled = await scope.settle({ ...operation, nativeUnits: 2, customerChargeCents: 6 });
    expect(settled).toMatchObject({
      ok: true,
      duplicate: false,
      ledger: {
        customerChargeCents: 6,
        metadata: {
          discount_cents: 3,
          invoice_cents: 0,
          cap_eligible_cents: 0,
          discount_windows: [
            { discount_cents: 3, invoice_cents: 0 },
            { discount_cents: 0, invoice_cents: 0 },
          ],
        },
      },
    });
    expect((await scope.getAccount()).periodEndsAt?.toISOString()).toBe('2026-11-01T00:00:00.000Z');
    expect(provider.events).toEqual([]);
  });

  it.each([
    { start: '23:59:00', end: '2026-11-01T00:01:00Z', minutes: 2, invoice: 2 },
    { start: '23:59:30', end: '2026-11-01T00:00:15Z', minutes: 1, invoice: 1 },
    { start: '23:59:30', end: '2026-10-31T23:59:40Z', minutes: 1, invoice: 0 },
  ])(
    'uses the recorded Recall interval ending at $end for the UTC cap',
    async ({ start, end, minutes, invoice }) => {
      vi.setSystemTime(new Date(`2026-10-31T${start}Z`));
      const provider = createFakeBillingProvider();
      const scope = createBillingScope({
        db,
        teamId: TEAM_ID,
        userId: USER_ID,
        ensureMember: () => Promise.resolve('owner'),
        provider,
      });
      await scope.getAccount();
      enableCoveredPolar('team');
      await db
        .update(teamBillingAccounts)
        .set({
          planId: 'team',
          billingState: 'team_active',
          teamSeatTerms: { paidSeats: 1, highWaterSeats: 1, includedUsageCents: 1200 },
          includedDiscountRemainingCents: 2,
          spendCapCents: 10,
          periodStartedAt: new Date('2026-10-15T00:00:00.000Z'),
          periodEndsAt: new Date('2026-11-15T00:00:00.000Z'),
          polarCustomerId: 'cus_team',
          polarSubscriptionId: 'sub_team',
          polarProductId: POLAR_PRODUCT_IDS.team,
        })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      const operation = {
        operationId: 'recall:span-utc-month',
        meterId: 'recall_minutes' as const,
      };
      expect(
        await scope.reserve({
          ...operation,
          reservedNativeUnits: minutes,
          reservedChargeCents: minutes * 3,
        }),
      ).toMatchObject({ ok: true });
      await db
        .update(teamBillingAccounts)
        .set({ spendCapCents: 2 })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      await scope.patchReservationMetadata(operation.operationId, {
        pending_meter: 'recall_minutes',
        pending_ended_at: new Date(end).toISOString(),
      });

      vi.setSystemTime(new Date('2026-11-01T00:02:00.000Z'));
      const usage = { ...operation, nativeUnits: minutes, customerChargeCents: minutes * 3 };
      const result = await scope.settle(usage);
      expect(result).toMatchObject({
        ok: true,
        duplicate: false,
        ledger: {
          customerChargeCents: minutes * 3,
          metadata: {
            usage_ended_at: new Date(end).toISOString(),
            discount_cents: 2,
            invoice_cents: invoice,
            cap_eligible_cents: invoice,
          },
        },
      });
      if (result.duplicate) return;
      if (invoice > 0) {
        expect(result.ledger.metadata).toMatchObject({
          polar_ingest_period_ym: '2026-11',
          discount_windows:
            minutes === 2
              ? [
                  { discount_cents: 2, invoice_cents: 0, native_units: 1 },
                  { discount_cents: 0, invoice_cents: invoice, native_units: 1 },
                ]
              : [{ discount_cents: 2, invoice_cents: invoice, native_units: 1 }],
        });
      } else {
        expect(result.ledger.metadata).toMatchObject({ polar_ingest_status: 'not_required' });
      }
      const counters = await db
        .select({
          periodYm: billingUsageCounters.periodYm,
          customerChargeCents: billingUsageCounters.customerChargeCents,
          capEligibleChargeCents: billingUsageCounters.capEligibleChargeCents,
        })
        .from(billingUsageCounters)
        .where(
          and(
            eq(billingUsageCounters.teamId, TEAM_ID),
            eq(billingUsageCounters.meterId, 'recall_minutes'),
          ),
        )
        .orderBy(billingUsageCounters.periodYm);
      expect(counters).toEqual([
        ...(minutes === 2 || invoice === 0
          ? [{ periodYm: '2026-10', customerChargeCents: 3, capEligibleChargeCents: 0 }]
          : []),
        ...(invoice > 0
          ? [{ periodYm: '2026-11', customerChargeCents: 3, capEligibleChargeCents: invoice }]
          : []),
      ]);
      expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(0);
      expect(await scope.settle(usage)).toEqual({ ok: true, duplicate: true });
      expect(provider.events).toEqual(
        invoice > 0
          ? [
              expect.objectContaining({
                name: 'timeline_recall_minutes',
                externalCustomerId: TEAM_ID,
                metadata: { operation_id: operation.operationId, charge_cents: invoice },
              }),
            ]
          : [],
      );
      expect(provider.events[0]?.units ?? 0).toBeCloseTo(invoice / 3, 5);
    },
  );

  it.each([{ replaced: false }, { replaced: true }])(
    'spends a historical seat allowance once across Recall slices (subscription replaced: $replaced)',
    async ({ replaced }) => {
      vi.setSystemTime(new Date('2026-10-31T23:59:00.000Z'));
      const provider = createFakeBillingProvider();
      const scope = createBillingScope({
        db,
        teamId: TEAM_ID,
        userId: USER_ID,
        ensureMember: () => Promise.resolve('owner'),
        provider,
      });
      await scope.getAccount();
      enableCoveredPolar('team');
      const previousStart = new Date('2026-10-15T00:00:00.000Z');
      const renewal = new Date('2026-11-15T00:00:00.000Z');
      const aiUsageAt = new Date('2026-10-20T12:00:00.000Z');
      await db.insert(billingUsageLedger).values({
        teamId: TEAM_ID,
        operationId: 'ai:spent-before-utc-month',
        kind: 'settlement',
        meterId: 'ai',
        nativeUnits: '1102.16',
        customerChargeCents: 1198,
        metadata: { discount_cents: 1198, usage_at: aiUsageAt.toISOString() },
        occurredAt: aiUsageAt,
      });
      await db
        .update(teamBillingAccounts)
        .set({
          planId: 'team',
          billingState: 'team_active',
          teamSeatTerms: { paidSeats: 1, highWaterSeats: 1, includedUsageCents: 1200 },
          includedDiscountRemainingCents: 2,
          spendCapCents: 10,
          periodStartedAt: previousStart,
          periodEndsAt: renewal,
          polarCustomerId: 'cus_team',
          polarSubscriptionId: 'sub_team',
          polarProductId: POLAR_PRODUCT_IDS.team,
        })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      const operation = {
        operationId: 'recall:historical-split-utc-month',
        meterId: 'recall_minutes' as const,
      };
      expect(
        await scope.reserve({ ...operation, reservedNativeUnits: 2, reservedChargeCents: 6 }),
      ).toMatchObject({ ok: true });
      const repeat = { ...operation, operationId: 'recall:another-historical-split-utc-month' };
      expect(
        await scope.reserve({ ...repeat, reservedNativeUnits: 2, reservedChargeCents: 6 }),
      ).toMatchObject({ ok: true });
      vi.setSystemTime(new Date('2026-11-16T12:00:00.000Z'));
      await db
        .update(teamBillingAccounts)
        .set({
          includedDiscountRemainingCents: 1200,
          periodStartedAt: replaced ? new Date('2026-11-16T00:00:00.000Z') : renewal,
          periodEndsAt: new Date(
            replaced ? '2026-12-16T00:00:00.000Z' : '2026-12-15T00:00:00.000Z',
          ),
          polarSubscriptionId: replaced ? 'sub_replacement' : 'sub_team',
        })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      expect(
        await scope.settle({ ...operation, nativeUnits: 2, customerChargeCents: 6 }),
      ).toMatchObject({
        ok: true,
        duplicate: false,
        ledger: {
          customerChargeCents: 6,
          metadata: {
            discount_cents: 2,
            invoice_cents: 0,
            cap_eligible_cents: 0,
            discount_windows: [
              {
                started_at: previousStart.toISOString(),
                ends_at: renewal.toISOString(),
                discount_cents: 2,
              },
              {
                started_at: previousStart.toISOString(),
                ends_at: renewal.toISOString(),
                discount_cents: 0,
              },
            ],
          },
        },
      });
      expect(
        await scope.settle({ ...repeat, nativeUnits: 2, customerChargeCents: 6 }),
      ).toMatchObject({
        ok: true,
        duplicate: false,
        ledger: { metadata: { discount_cents: 0, invoice_cents: 0 } },
      });
      expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(1200);
      expect(provider.events).toEqual([]);
    },
  );

  it('does not infer a missing admission price or spending cap from current seat terms', async () => {
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts SET plan_id = 'team', billing_state = 'team_active',
        shadow_billing = false, spend_cap_cents = 1000,
        team_seat_terms = '{"paidSeats":1,"highWaterSeats":1,"includedUsageCents":1200}',
        included_discount_remaining_cents = 0,
        period_started_at = '2026-10-01', period_ends_at = '2026-11-01',
        polar_customer_id = 'cus_team', polar_subscription_id = 'sub_team',
        polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    for (const [admittedCap, chargeCents] of [
      [0, 92],
      [100, 100],
    ] as const) {
      const operationId = `ai:old-team-admission:${admittedCap}`;
      await db.insert(billingUsageReservations).values({
        teamId: TEAM_ID,
        operationId,
        meterId: 'ai',
        admittedPlanId: 'team',
        reservedNativeUnits: '1',
        reservedChargeCents: 0,
        metadata: { team_overage_cap_at_admission: admittedCap },
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 60_000),
      });
      expect(
        await scope.settle({
          operationId,
          meterId: 'ai',
          nativeUnits: 92,
          customerChargeCents: 92,
        }),
      ).toMatchObject({
        ok: true,
        duplicate: false,
        ledger: {
          customerChargeCents: chargeCents,
          metadata: {
            invoice_cents: 0,
            cap_eligible_cents: 0,
            polar_ingest_status: 'not_required',
          },
        },
      });
    }
    expect(provider.events).toEqual([]);
  });

  it('does not let a previous-window reservation consume the refilled allowance', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const ended = new Date(Date.now() - 60 * 60 * 1000);
    const started = new Date(ended);
    started.setUTCMonth(started.getUTCMonth() - 1);
    await db.insert(billingUsageReservations).values({
      teamId: TEAM_ID,
      operationId: 'ai:previous-window',
      meterId: 'ai',
      reservedNativeUnits: '6000',
      reservedChargeCents: 0,
      state: 'reserved',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      metadata: { discount_reserved_cents: 6_000 },
      createdAt: new Date(ended.getTime() - 60 * 60 * 1000),
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000,
          period_started_at = '${started.toISOString()}',
          period_ends_at = '${ended.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'ai:new-window',
      meterId: 'ai',
      reservedNativeUnits: 40,
      reservedChargeCents: 40,
    });
    expect(reserved.ok).toBe(true);
    if (reserved.ok) {
      expect(reserved.reservation.metadata).toMatchObject({
        discount_reserved_cents: 40,
        invoice_reserved_cents: 0,
      });
    }
    const after = await scope.getAccount();
    expect(after.includedDiscountRemainingCents).toBe(6_000);
    expect(after.periodStartedAt?.toISOString()).toBe(ended.toISOString());
  });

  it('reserves included discount once and invoices the next overlapping Team charge', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 1, wallet_balance_cents = 0,
          spend_cap_cents = 10000
      WHERE team_id = '${TEAM_ID}';
    `);
    const first = await scope.reserve({
      operationId: 'op-disc-a',
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
    });
    expect(first.ok).toBe(true);
    if (first.ok) {
      expect(first.reservation.metadata).toMatchObject({
        discount_reserved_cents: 1,
        invoice_reserved_cents: 0,
        wallet_lock_cents: 0,
      });
    }
    const second = await scope.reserve({
      operationId: 'op-disc-b',
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
    });
    expect(second.ok).toBe(true);
    if (second.ok) {
      expect(second.reservation.metadata).toMatchObject({
        discount_reserved_cents: 0,
        invoice_reserved_cents: 1,
        wallet_lock_cents: 0,
      });
    }
    expect((await scope.getAccount()).reservedBalanceCents).toBe(0);
  });

  it('claims Polar outbox rows so concurrent ingest sends one event', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          polar_customer_id = 'cus_test', wallet_balance_cents = 5000,
          polar_subscription_id = 'sub_team', polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    await scope.settle({
      operationId: 'op-polar-claim',
      meterId: 'recall_minutes',
      nativeUnits: 70,
      customerChargeCents: 210,
    });
    await pg.exec(`
      UPDATE billing_usage_ledger
      SET metadata = metadata || jsonb_build_object(
        'polar_ingest_status', 'pending',
        'polar_ingest_name', 'timeline_recall_minutes',
        'polar_ingest_units', 10,
        'polar_ingest_customer_id', '${TEAM_ID}',
        'polar_ingest_operation_id', 'op-polar-claim',
        'polar_ingest_charge_cents', 30
      )
      WHERE team_id = '${TEAM_ID}' AND operation_id = 'op-polar-claim';
    `);
    const events: { id?: string }[] = [];
    let inflight = 0;
    let maxInflight = 0;
    provider.ingestUsage = async (event) => {
      inflight += 1;
      maxInflight = Math.max(maxInflight, inflight);
      events.push(event);
      await new Promise((resolve) => setTimeout(resolve, 40));
      inflight -= 1;
    };
    await Promise.all([
      flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID }),
      flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID }),
    ]);
    expect(events).toHaveLength(1);
    expect(maxInflight).toBe(1);
    expect(events[0]?.id).toBe(`timeline:${TEAM_ID}:op-polar-claim`);
  });

  it('accumulates sub-cent AI charges across settlements', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.settle({
      operationId: 'op-ai-frac-1',
      meterId: 'ai',
      nativeUnits: 0.4,
      customerChargeCents: 0,
    });
    await scope.settle({
      operationId: 'op-ai-frac-2',
      meterId: 'ai',
      nativeUnits: 0.4,
      customerChargeCents: 0,
    });
    const dash = await scope.getDashboard();
    expect(dash.meters.ai?.nativeUnits).toBeCloseTo(0.8);
    expect(dash.meters.ai?.customerChargeCents).toBe(1);
  });

  it('meters bundled Free sources and enforces their capacity independently of Included usage', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const before = await scope.getDashboard();
    for (let i = 0; i < 20; i += 1) {
      const settled = await scope.settle({
        operationId: `op-src-${String(i)}`,
        meterId: 'accepted_sources',
        nativeUnits: 1,
        customerChargeCents: 0,
      });
      expect(settled).toMatchObject({ ok: true, duplicate: false });
    }
    const dash = await scope.getDashboard();
    expect(dash.meters.accepted_sources).toMatchObject({
      nativeUnits: 20,
      customerChargeCents: 0,
    });
    expect(dash.freeRemaining.includedUsageCents).toBe(before.freeRemaining.includedUsageCents);
    expect(dash.freeRemaining.acceptedSources).toBe(FREE_ALLOWANCES.acceptedSources - 20);
    expect(
      await scope.reserve({
        operationId: 'source:remaining-capacity',
        meterId: 'accepted_sources',
        reservedNativeUnits: dash.freeRemaining.acceptedSources,
        reservedChargeCents: 49,
      }),
    ).toMatchObject({ ok: true, reservation: { reservedChargeCents: 0 } });
    expect(
      await scope.reserve({
        operationId: 'source:above-capacity',
        meterId: 'accepted_sources',
        reservedNativeUnits: 1,
        reservedChargeCents: 0,
      }),
    ).toMatchObject({ ok: false, code: 'usage_limit_reached' });
  });

  it('keeps admitted Team ingestion bundled when settlement follows a Free downgrade', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await db
      .update(teamBillingAccounts)
      .set({
        planId: 'team',
        billingState: 'team_active',
        shadowBilling: false,
        teamSeatTerms: { paidSeats: 1, highWaterSeats: 1, includedUsageCents: 1200 },
        includedDiscountRemainingCents: 1200,
      })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    const operation = {
      operationId: 'source:admitted-before-downgrade',
      meterId: 'accepted_sources' as const,
    };
    expect(
      await scope.reserve({ ...operation, reservedNativeUnits: 20, reservedChargeCents: 1 }),
    ).toMatchObject({ ok: true, reservation: { reservedChargeCents: 0 } });

    await db
      .update(teamBillingAccounts)
      .set({
        planId: 'free',
        billingState: 'free',
        teamSeatTerms: null,
        includedDiscountRemainingCents: 0,
      })
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    const settled = await scope.settle({ ...operation, nativeUnits: 20, customerChargeCents: 1 });
    expect(settled).toMatchObject({
      ok: true,
      duplicate: false,
      ledger: {
        actorUserId: USER_ID,
        customerChargeCents: 0,
        metadata: {
          list_charge_cents: 1,
          invoice_cents: 0,
          polar_ingest_status: 'not_required',
          pricing_plan_id: 'team',
        },
      },
    });
    expect((await scope.getDashboard()).meters.accepted_sources).toMatchObject({
      nativeUnits: 20,
      customerChargeCents: 0,
    });
    expect(provider.events).toEqual([]);
  });

  it('ingests the cumulative Team email cent and skips the sub-cent settles', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, wallet_balance_cents = 5000,
          polar_customer_id = 'cus_team',
          polar_subscription_id = 'sub_team', polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    for (let i = 0; i < 4; i += 1) {
      const settled = await scope.settle({
        operationId: `op-email-polar-${String(i)}`,
        meterId: 'email_units',
        nativeUnits: 1,
        customerChargeCents: 0,
      });
      expect(settled.ok).toBe(true);
      if (!settled.duplicate) {
        expect(settled.ledger.metadata).toMatchObject({
          polar_ingest_status: i === 1 ? 'pending' : 'not_required',
        });
      }
    }
    expect(provider.events).toEqual([
      expect.objectContaining({
        name: 'timeline_email_units',
        units: 4,
        externalCustomerId: TEAM_ID,
      }),
    ]);
    const dash = await scope.getDashboard();
    expect(dash.meters.email_units?.nativeUnits).toBe(4);
    expect(dash.meters.email_units?.customerChargeCents).toBe(1);
  });

  it('invoices half of a stream of one-cent charges when the metered discount is 50%', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'team', billing_state = 'team_active', shadow_billing = true,
          price_override = '{"meteredDiscountPercent":50}'::jsonb
      WHERE team_id = '${TEAM_ID}';
    `);
    for (let i = 0; i < 100; i += 1) {
      await scope.settle({
        operationId: `op-half-${String(i)}`,
        meterId: 'ai',
        nativeUnits: 1,
        customerChargeCents: 1,
      });
    }
    const dash = await scope.getDashboard();
    expect(dash.meters.ai?.customerChargeCents).toBe(50);
  });

  it('holds a payable meter when the product id matches but the meter is unpriced', async () => {
    const provider = createFakeBillingProvider();
    provider.pricedEventNamesByProduct.set(POLAR_PRODUCT_IDS.team, ['timeline_extra_member_days']);
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, polar_customer_id = 'cus_team',
          polar_subscription_id = 'sub_team', polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-unpriced-ai',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(settled.ok).toBe(true);
    expect(provider.events).toHaveLength(0);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({
        polar_ingest_status: 'pending',
        polar_ingest_block: 'missing_subscription_price',
      });
    }
    const alerts = await pg.query<{ meter_id: string }>(
      `SELECT meter_id FROM billing_unbilled_alerts
       WHERE team_id = '${TEAM_ID}' AND resolved_at IS NULL`,
    );
    expect(alerts.rows).toEqual([{ meter_id: 'ai' }]);
  });

  it('does not keep Free allowance usage pending for a later Polar invoice', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'free', billing_state = 'free'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-free-ai',
      meterId: 'ai',
      nativeUnits: 20,
      customerChargeCents: 20,
    });
    expect(settled.ok).toBe(true);
    expect(provider.events).toHaveLength(0);
    if (!settled.duplicate) {
      expect(settled.ledger.customerChargeCents).toBe(20);
      expect(settled.ledger.metadata).toMatchObject({
        polar_ingest_status: 'not_required',
        invoice_cents: 0,
      });
      expect(settled.ledger.metadata).not.toHaveProperty('polar_ingest_units');
      expect(settled.ledger.metadata).not.toMatchObject({
        polar_ingest_block: 'missing_subscription_price',
      });
    }
    const account = await scope.getAccount();
    expect(account.billingState).toBe('free');
    expect(account.spendCapCents).toBeGreaterThanOrEqual(0);
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'team', billing_state = 'team_active',
          polar_customer_id = 'cus_upgrade', polar_subscription_id = 'sub_team',
          polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    await flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID });
    expect(provider.events).toHaveLength(0);
  });

  it('attributes a backfilled storage day to that month', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    await scope.settle({
      operationId: 'storage_gb:backfill:2026-09-30',
      meterId: 'storage_gb_month',
      nativeUnits: 0.1,
      customerChargeCents: 1,
      usageAt: new Date('2026-09-30T12:00:00Z'),
      pricingPeriodYm: '2026-09',
    });
    const [counter] = await db
      .select()
      .from(billingUsageCounters)
      .where(
        and(
          eq(billingUsageCounters.teamId, TEAM_ID),
          eq(billingUsageCounters.meterId, 'storage_gb_month'),
        ),
      );
    expect(counter?.periodYm).toBe('2026-09');
  });

  it('reuses a settled reservation after the spend cap would reject new work', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          spend_cap_cents = 1000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-settled-retry',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(reserved.ok).toBe(true);
    await scope.settle({
      operationId: 'op-settled-retry',
      meterId: 'ai',
      nativeUnits: 10,
      customerChargeCents: 10,
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET spend_cap_cents = 0, billing_state = 'team_active'
      WHERE team_id = '${TEAM_ID}';
    `);
    const again = await scope.reserve({
      operationId: 'op-settled-retry',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(again.ok).toBe(true);
    if (again.ok) expect(again.alreadySettled).toBe(true);
  });

  it('enforces the spend cap on a comped Enterprise workspace', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'comped', shadow_billing = false, plan_id = 'enterprise',
          billing_state = 'enterprise_active', spend_cap_cents = 0, comp_reason = 'internal'
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'op-comp-enterprise',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(reserved.ok).toBe(false);
    if (!reserved.ok) expect(reserved.code).toBe('spend_cap_reached');
  });

  it('uses the Free allowance after an Enterprise comp expires', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'comped', shadow_billing = false, plan_id = 'enterprise',
          billing_state = 'enterprise_active', spend_cap_cents = 100000,
          comp_reason = 'internal', comp_expires_at = '2020-01-01T00:00:00Z'
      WHERE team_id = '${TEAM_ID}';
    `);
    const blocked = await scope.reserve({
      operationId: 'op-expired-enterprise-comp',
      meterId: 'ai',
      reservedNativeUnits: 600,
      reservedChargeCents: 600,
    });
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect(blocked.code).toBe('free_allowance_reached');
    const settled = await scope.settle({
      operationId: 'op-expired-enterprise-comp-settle',
      meterId: 'ai',
      nativeUnits: 20,
      customerChargeCents: 20,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.customerChargeCents).toBe(20);
      expect(settled.ledger.metadata).toMatchObject({
        polar_ingest_status: 'not_required',
        invoice_cents: 0,
      });
    }
    expect((await scope.getAccount()).billingState).toBe('enterprise_active');
  });

  it('does not apply the Free allowance to an active or contractual Enterprise account', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'comped', shadow_billing = false, plan_id = 'enterprise',
          billing_state = 'enterprise_active', spend_cap_cents = 100000,
          comp_reason = 'internal', comp_expires_at = '2099-01-01T00:00:00Z'
      WHERE team_id = '${TEAM_ID}';
    `);
    const activeComp = await scope.reserve({
      operationId: 'op-active-enterprise-comp',
      meterId: 'ai',
      reservedNativeUnits: 600,
      reservedChargeCents: 600,
    });
    expect(activeComp.ok).toBe(true);

    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'standard', comp_reason = NULL, comp_expires_at = NULL,
          plan_id = 'enterprise', billing_state = 'enterprise_active'
      WHERE team_id = '${TEAM_ID}';
    `);
    const contractual = await scope.reserve({
      operationId: 'op-contract-enterprise',
      meterId: 'ai',
      reservedNativeUnits: 600,
      reservedChargeCents: 600,
    });
    expect(contractual.ok).toBe(true);
  });

  it('bills replayed member-days at the historical plan rate after an Enterprise move', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'enterprise', billing_state = 'enterprise_active', shadow_billing = false,
          price_override = NULL, spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'member_days:historical-rate',
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: 0,
      pricingPlanId: 'team',
      pricingAdditionalMemberCents: 200,
      pricingPeriodYm: '2026-02',
      usageAt: new Date('2026-02-15T12:00:00.000Z'),
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) expect(settled.ledger.customerChargeCents).toBe(7);
  });

  it('enforces the spend cap on the local charge for every plan, comp, and Enterprise combination', async () => {
    // Keep the session within its intended month regardless of the wall clock.
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();

    const cases: {
      name: string;
      sql: string;
      meterId: 'ai' | 'recall_minutes';
      nativeUnits: number;
      chargeCents: number;
      code: 'allow' | 'spend_cap_reached' | 'free_allowance_reached';
    }[] = [
      {
        name: 'standard free in allowance',
        sql: `plan_id = 'free', billing_state = 'free', arrangement = 'standard', comp_reason = NULL, comp_expires_at = NULL, included_discount_remaining_cents = 0, spend_cap_cents = 0`,
        meterId: 'ai',
        nativeUnits: 20,
        chargeCents: 20,
        code: 'allow',
      },
      {
        name: 'standard free over allowance',
        sql: `plan_id = 'free', billing_state = 'free', arrangement = 'standard', comp_reason = NULL, comp_expires_at = NULL, included_discount_remaining_cents = 0, spend_cap_cents = 100000`,
        meterId: 'ai',
        nativeUnits: 600,
        chargeCents: 600,
        code: 'free_allowance_reached',
      },
      {
        name: 'team covered by included credit',
        sql: `plan_id = 'team', billing_state = 'team_active', arrangement = 'standard', comp_reason = NULL, comp_expires_at = NULL, included_discount_remaining_cents = 100000, spend_cap_cents = 0`,
        meterId: 'ai',
        nativeUnits: 40,
        chargeCents: 40,
        code: 'spend_cap_reached',
      },
      {
        name: 'contractual enterprise',
        sql: `plan_id = 'enterprise', billing_state = 'enterprise_active', arrangement = 'standard', comp_reason = NULL, comp_expires_at = NULL, included_discount_remaining_cents = 0, spend_cap_cents = 0`,
        meterId: 'ai',
        nativeUnits: 40,
        chargeCents: 40,
        code: 'allow',
      },
      {
        name: 'active team comp',
        sql: `plan_id = 'team', billing_state = 'team_active', arrangement = 'comped', comp_reason = 'internal', comp_expires_at = NULL, included_discount_remaining_cents = 0, spend_cap_cents = 0`,
        meterId: 'ai',
        nativeUnits: 40,
        chargeCents: 40,
        code: 'spend_cap_reached',
      },
      {
        name: 'active enterprise comp',
        sql: `plan_id = 'enterprise', billing_state = 'enterprise_active', arrangement = 'comped', comp_reason = 'internal', comp_expires_at = '2099-01-01T00:00:00Z', included_discount_remaining_cents = 0, spend_cap_cents = 0`,
        meterId: 'ai',
        nativeUnits: 40,
        chargeCents: 40,
        code: 'spend_cap_reached',
      },
      {
        name: 'expired enterprise comp inside the free allowance',
        sql: `plan_id = 'enterprise', billing_state = 'enterprise_active', arrangement = 'comped', comp_reason = 'internal', comp_expires_at = '2020-01-01T00:00:00Z', included_discount_remaining_cents = 0, spend_cap_cents = 0`,
        meterId: 'ai',
        nativeUnits: 20,
        chargeCents: 20,
        code: 'spend_cap_reached',
      },
      {
        name: 'expired enterprise comp under a positive cap',
        sql: `plan_id = 'enterprise', billing_state = 'enterprise_active', arrangement = 'comped', comp_reason = 'internal', comp_expires_at = '2020-01-01T00:00:00Z', included_discount_remaining_cents = 0, spend_cap_cents = 100000`,
        meterId: 'ai',
        nativeUnits: 20,
        chargeCents: 20,
        code: 'allow',
      },
      {
        name: 'expired enterprise comp over the free allowance',
        sql: `plan_id = 'enterprise', billing_state = 'enterprise_active', arrangement = 'comped', comp_reason = 'internal', comp_expires_at = '2020-01-01T00:00:00Z', included_discount_remaining_cents = 0, spend_cap_cents = 100000`,
        meterId: 'ai',
        nativeUnits: 600,
        chargeCents: 600,
        code: 'free_allowance_reached',
      },
    ];

    for (const [index, row] of cases.entries()) {
      await pg.exec(`
        DELETE FROM billing_usage_ledger WHERE team_id = '${TEAM_ID}';
        DELETE FROM billing_usage_reservations WHERE team_id = '${TEAM_ID}';
        DELETE FROM billing_usage_counters WHERE team_id = '${TEAM_ID}';
        UPDATE team_billing_accounts
        SET shadow_billing = false, ${row.sql}
        WHERE team_id = '${TEAM_ID}';
      `);
      const reserved = await scope.reserve({
        operationId: `op-cap-matrix-${String(index)}`,
        meterId: row.meterId,
        reservedNativeUnits: row.nativeUnits,
        reservedChargeCents: row.chargeCents,
      });
      expect(reserved.ok, row.name).toBe(row.code === 'allow');
      if (!reserved.ok) expect(reserved.code, row.name).toBe(row.code);
    }

    await pg.exec(`
      DELETE FROM billing_usage_ledger WHERE team_id = '${TEAM_ID}';
      DELETE FROM billing_usage_reservations WHERE team_id = '${TEAM_ID}';
      DELETE FROM billing_usage_counters WHERE team_id = '${TEAM_ID}';
      UPDATE team_billing_accounts
      SET arrangement = 'comped', plan_id = 'enterprise', billing_state = 'enterprise_active',
          comp_reason = 'internal', comp_expires_at = '2020-01-01T00:00:00Z',
          spend_cap_cents = 15, shadow_billing = false
      WHERE team_id = '${TEAM_ID}';
    `);
    const first = await scope.reserve({
      operationId: 'op-expired-comp-open',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(first.ok).toBe(true);
    const [open] = await db
      .select()
      .from(billingUsageReservations)
      .where(eq(billingUsageReservations.operationId, 'op-expired-comp-open'));
    expect(open?.metadata).toMatchObject({
      metered_charge_cents: 10,
      billable_charge_cents: 0,
      invoice_reserved_cents: 0,
    });
    const second = await scope.reserve({
      operationId: 'op-expired-comp-over',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('spend_cap_reached');

    delete process.env.BILLING_CHARGES_ENABLED;
    resetEnvForTests();
    const shadow = await scope.reserve({
      operationId: 'op-shadow-cap',
      meterId: 'ai',
      reservedNativeUnits: 40,
      reservedChargeCents: 40,
    });
    expect(shadow.ok).toBe(true);
    enableLiveCharging();
  });

  it('skips Polar price lookups for included credit and caches payable coverage', async () => {
    const provider = createFakeBillingProvider();
    let lookups = 0;
    const listPricedEventNames = provider.listPricedEventNames.bind(provider);
    provider.listPricedEventNames = (productId) => {
      lookups += 1;
      return listPricedEventNames(productId);
    };
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 5000, spend_cap_cents = 100000,
          polar_customer_id = 'cus_team', polar_subscription_id = 'sub_team',
          polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const covered = await scope.settle({
      operationId: 'op-included-credit',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
    });
    expect(covered.ok).toBe(true);
    expect(lookups).toBe(0);
    expect(provider.events).toHaveLength(0);
    if (!covered.duplicate) {
      expect(covered.ledger.metadata).toMatchObject({
        invoice_cents: 0,
        polar_ingest_status: 'not_required',
      });
    }

    await pg.exec(`
      UPDATE team_billing_accounts
      SET included_discount_remaining_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const payable = await scope.settle({
      operationId: 'op-payable-ai',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
    });
    expect(payable.ok).toBe(true);
    expect(lookups).toBe(1);
    const again = await scope.settle({
      operationId: 'op-payable-ai-again',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
    });
    expect(again.ok).toBe(true);
    expect(lookups).toBe(1);
    expect(provider.events.length).toBeGreaterThan(0);
  });

  it('stamps a payable settlement with the reservation instant instead of the month midpoint', async () => {
    vi.setSystemTime(new Date('2026-10-20T12:00:00.000Z'));
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'ai:previous-window-spent',
      kind: 'settlement',
      meterId: 'ai',
      nativeUnits: '5990',
      customerChargeCents: 5_990,
      metadata: { discount_cents: 5_990, usage_at: '2026-09-20T12:00:00.000Z' },
      occurredAt: new Date('2026-10-26T00:00:00.000Z'),
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 10, spend_cap_cents = 100000,
          polar_customer_id = 'cus_team', polar_subscription_id = 'sub_team',
          polar_product_id = '${POLAR_PRODUCT_IDS.team}',
          period_started_at = '2026-10-10T00:00:00Z', period_ends_at = '2026-11-10T00:00:00Z'
      WHERE team_id = '${TEAM_ID}';
    `);
    const operationId = 'ai:live-mid-month';
    const reserved = await scope.reserve({
      operationId,
      meterId: 'ai',
      reservedNativeUnits: 40,
      reservedChargeCents: 40,
    });
    expect(reserved.ok).toBe(true);
    await pg.exec(`
      UPDATE billing_usage_reservations
      SET created_at = '2026-10-05T08:15:00Z'
      WHERE team_id = '${TEAM_ID}' AND operation_id = '${operationId}';
    `);
    const settled = await scope.settle({
      operationId,
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
      operationClass: 'embedding',
      provider: 'openrouter',
    });
    expect(settled.ok).toBe(true);
    expect(settled.duplicate).toBe(false);
    if (settled.duplicate) return;
    expect(settled.ledger.metadata).toMatchObject({
      usage_at: '2026-10-05T08:15:00.000Z',
      polar_ingest_period_ym: '2026-10',
      discount_cents: 10,
      invoice_cents: 30,
    });
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(10);
    const renewal = {
      periodStartedAt: new Date('2026-10-10T00:00:00.000Z'),
      periodEndsAt: new Date('2026-11-10T00:00:00.000Z'),
    };
    await expect(
      includedDiscountRemainingForReplay({
        db,
        teamId: TEAM_ID,
        planId: 'team',
        usageAt: new Date('2026-10-05T08:15:00.000Z'),
        ...renewal,
      }),
    ).resolves.toBe(0);
    await expect(
      includedDiscountRemainingForReplay({
        db,
        teamId: TEAM_ID,
        planId: 'team',
        usageAt: new Date('2026-10-20T12:00:00.000Z'),
        ...renewal,
      }),
    ).resolves.toBe(6_000);
  });

  it('keeps an unsettled failed attempt when a released reservation is reused', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    const operationId = 'embedding:preserve-failed';
    const reserved = await scope.reserve({
      operationId,
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
    });
    expect(reserved.ok).toBe(true);
    await db
      .update(billingUsageReservations)
      .set({
        metadata: {
          pending_failed_attempt_settlement: true,
          pending_failed_attempts: [
            {
              operation_id: `${operationId}:failed:1`,
              openrouter_usd: 0.02,
              usage_at: '2026-10-05T08:15:00.000Z',
              operation_class: 'embedding',
              billable: true,
            },
          ],
        },
      })
      .where(
        and(
          eq(billingUsageReservations.teamId, TEAM_ID),
          eq(billingUsageReservations.operationId, operationId),
        ),
      );
    await scope.release(operationId);
    const again = await scope.reserve({
      operationId,
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
    });
    expect(again.ok).toBe(true);
    if (!again.ok) return;
    expect(again.reservation.metadata).toMatchObject({
      pending_failed_attempt_settlement: true,
    });
    const attempts = again.reservation.metadata.pending_failed_attempts;
    expect(Array.isArray(attempts)).toBe(true);
    expect(Array.isArray(attempts) ? attempts[0] : undefined).toMatchObject({
      operation_id: `${operationId}:failed:1`,
      usage_at: '2026-10-05T08:15:00.000Z',
    });
  });

  it('counts open reservations against a comped Enterprise spend cap', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'comped', shadow_billing = false, plan_id = 'enterprise',
          billing_state = 'enterprise_active', spend_cap_cents = 15, comp_reason = 'internal'
      WHERE team_id = '${TEAM_ID}';
    `);
    const first = await scope.reserve({
      operationId: 'op-comp-enterprise-open',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(first.ok).toBe(true);
    const second = await scope.reserve({
      operationId: 'op-comp-enterprise-over',
      meterId: 'ai',
      reservedNativeUnits: 10,
      reservedChargeCents: 10,
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('spend_cap_reached');
  });

  it('keeps bundled infrastructure counters without Free usage charges', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    for (let i = 0; i < 4; i += 1) {
      await scope.settle({
        operationId: `op-email-${String(i)}`,
        meterId: 'email_units',
        nativeUnits: 1,
        customerChargeCents: 0,
      });
    }
    const dash = await scope.getDashboard();
    expect(dash.meters.email_units?.nativeUnits).toBe(4);
    expect(dash.meters.email_units?.customerChargeCents).toBe(0);
  });

  it('rechecks the Ask-turn cap inside the account lock', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    await pg.exec(`
      INSERT INTO billing_usage_reservations (
        team_id, operation_id, meter_id, reserved_native_units, reserved_charge_cents, expires_at
      )
      SELECT '${TEAM_ID}', 'ask:web:' || g, 'ai', 1, 1, now() + interval '1 hour'
      FROM generate_series(1, 49) AS g;
    `);
    const [first, second] = await Promise.all([
      scope.reserve({
        operationId: 'ask:web:lock-a',
        meterId: 'ai',
        reservedNativeUnits: 1,
        reservedChargeCents: 1,
      }),
      scope.reserve({
        operationId: 'ask:web:lock-b',
        meterId: 'ai',
        reservedNativeUnits: 1,
        reservedChargeCents: 1,
      }),
    ]);
    expect([first, second].filter((row) => row.ok)).toHaveLength(1);
    expect([first, second].some((row) => !row.ok && row.code === 'usage_limit_reached')).toBe(true);
  });

  it('does not count Ask turns that ended without an answer', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    await pg.exec(`
      INSERT INTO billing_usage_reservations (
        team_id, operation_id, meter_id, reserved_native_units, reserved_charge_cents, expires_at, state
      )
      SELECT '${TEAM_ID}', 'ask:web:' || g, 'ai', 1, 1, now() + interval '1 hour', 'settled'
      FROM generate_series(1, 49) AS g;
    `);
    const ask = (operationId: string) =>
      scope.reserve({
        operationId,
        meterId: 'ai',
        reservedNativeUnits: 1,
        reservedChargeCents: 1,
      });
    expect(await ask('ask:web:no-cost')).toMatchObject({ ok: true });
    await scope.release('ask:web:no-cost');
    expect(await ask('ask:web:failed-late')).toMatchObject({ ok: true });
    await settleAskAiFromOpenRouterUsd(scope, {
      operationId: 'ask:web:failed-late',
      openRouterUsd: 0.001,
      deliverySurface: 'web',
      stage: 'agent.turn',
      answerUndelivered: true,
    });
    expect(await ask('ask:web:answered')).toMatchObject({ ok: true });
    await settleAskAiFromOpenRouterUsd(scope, {
      operationId: 'ask:web:answered',
      openRouterUsd: 0.001,
      deliverySurface: 'web',
      stage: 'agent.turn',
    });
    expect(await ask('ask:web:over')).toMatchObject({ ok: false, code: 'usage_limit_reached' });
  });

  it('treats existing shadow rows as live charging once BILLING_CHARGES_ENABLED is on', async () => {
    const previous = process.env.BILLING_CHARGES_ENABLED;
    process.env.BILLING_CHARGES_ENABLED = 'true';
    resetEnvForTests();
    try {
      const scope = createBillingScope({
        db,
        teamId: TEAM_ID,
        userId: USER_ID,
        ensureMember: () => Promise.resolve('owner'),
      });
      await scope.getAccount();
      await pg.exec(`
        UPDATE team_billing_accounts
        SET shadow_billing = true, plan_id = 'team', billing_state = 'team_active',
            wallet_balance_cents = 0, included_discount_remaining_cents = 0,
            spend_cap_cents = 0
        WHERE team_id = '${TEAM_ID}';
      `);
      const dash = await scope.getDashboard();
      expect(dash.account.shadowBilling).toBe(false);
      const reserved = await scope.reserve({
        operationId: 'op-live-toggle',
        meterId: 'ai',
        reservedNativeUnits: 80,
        reservedChargeCents: 80,
      });
      expect(reserved.ok).toBe(false);
      if (!reserved.ok) expect(reserved.code).toBe('spend_cap_reached');
    } finally {
      if (previous === undefined) delete process.env.BILLING_CHARGES_ENABLED;
      else process.env.BILLING_CHARGES_ENABLED = previous;
      resetEnvForTests();
    }
  });

  it('attributes Recall minutes that cross a UTC month to both periods', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 10000, wallet_balance_cents = 5000,
          spend_cap_cents = 100000
      WHERE team_id = '${TEAM_ID}';
    `);
    const reserved = await scope.reserve({
      operationId: 'recall-span',
      meterId: 'recall_minutes',
      reservedNativeUnits: 120,
      reservedChargeCents: 360,
    });
    expect(reserved.ok).toBe(true);
    await pg.exec(`
      UPDATE billing_usage_reservations
      SET created_at = '2026-08-31T23:00:00Z'
      WHERE team_id = '${TEAM_ID}' AND operation_id = 'recall-span';
    `);
    const settled = await scope.settle({
      operationId: 'recall-span',
      meterId: 'recall_minutes',
      nativeUnits: 120,
      customerChargeCents: 360,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.customerChargeCents).toBe(360);
      expect(settled.ledger.metadata).toMatchObject({
        period_segments: [
          { period_ym: '2026-08', native_units: 60, customer_charge_cents: 180 },
          { period_ym: '2026-09', native_units: 60, customer_charge_cents: 180 },
        ],
      });
    }
    const counters = await pg.query<{ period_ym: string; native_units: string }>(
      `SELECT period_ym, native_units::text
       FROM billing_usage_counters
       WHERE team_id = '${TEAM_ID}' AND meter_id = 'recall_minutes'
       ORDER BY period_ym`,
    );
    expect(counters.rows).toEqual([
      { period_ym: '2026-08', native_units: '60.000000' },
      { period_ym: '2026-09', native_units: '60.000000' },
    ]);
  });

  it('splits Recall discount at a renewal the meeting crosses', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const now = new Date();
    const windowStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const windowEnd = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const previousStart = new Date(
      Date.UTC(windowStart.getUTCFullYear(), windowStart.getUTCMonth() - 1, 1),
    );
    const meetingStart = new Date(windowStart.getTime() - 60_000);
    const spentAt = new Date(windowStart.getTime() - 10 * 24 * 60 * 60 * 1000);
    const currentUsageAt = new Date(windowStart.getTime() + 10 * 24 * 60 * 60 * 1000);
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'ai:previous-window-almost-spent',
      kind: 'settlement',
      meterId: 'ai',
      nativeUnits: '5997',
      customerChargeCents: 5_997,
      metadata: { discount_cents: 5_997, usage_at: spentAt.toISOString() },
      occurredAt: spentAt,
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 3, spend_cap_cents = 100000,
          period_started_at = '${windowStart.toISOString()}',
          period_ends_at = '${windowEnd.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'recall:across-renewal',
      meterId: 'recall_minutes',
      nativeUnits: 2,
      customerChargeCents: 6,
      usageAt: meetingStart,
    });
    expect(settled.ok).toBe(true);
    expect(settled.duplicate).toBe(false);
    if (settled.duplicate) return;
    expect(settled.ledger.customerChargeCents).toBe(6);
    expect(settled.ledger.metadata).toMatchObject({
      discount_cents: 6,
      invoice_cents: 0,
      discount_windows: [
        {
          started_at: previousStart.toISOString(),
          ends_at: windowStart.toISOString(),
          discount_cents: 3,
          invoice_cents: 0,
          native_units: 1,
        },
        {
          started_at: windowStart.toISOString(),
          ends_at: windowEnd.toISOString(),
          discount_cents: 3,
          invoice_cents: 0,
          native_units: 1,
        },
      ],
    });
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(0);
    const bounds = { periodStartedAt: windowStart, periodEndsAt: windowEnd };
    await expect(
      includedDiscountRemainingForReplay({
        db,
        teamId: TEAM_ID,
        planId: 'team',
        usageAt: meetingStart,
        ...bounds,
      }),
    ).resolves.toBe(0);
    await expect(
      includedDiscountRemainingForReplay({
        db,
        teamId: TEAM_ID,
        planId: 'team',
        usageAt: currentUsageAt,
        ...bounds,
      }),
    ).resolves.toBe(5_997);
  });

  it('splits Recall discount on a mid-month renewal inside one UTC month', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    const now = new Date();
    const renewal = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15));
    if (now.getTime() < renewal.getTime()) renewal.setUTCMonth(renewal.getUTCMonth() - 1);
    const windowEnd = new Date(renewal);
    windowEnd.setUTCMonth(windowEnd.getUTCMonth() + 1);
    const previousStart = new Date(renewal);
    previousStart.setUTCMonth(previousStart.getUTCMonth() - 1);
    const meetingStart = new Date(renewal.getTime() - 60_000);
    const spentAt = new Date(renewal.getTime() - 10 * 24 * 60 * 60 * 1000);
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'ai:midmonth-previous-almost-spent',
      kind: 'settlement',
      meterId: 'ai',
      nativeUnits: '5997',
      customerChargeCents: 5_997,
      metadata: { discount_cents: 5_997, usage_at: spentAt.toISOString() },
      occurredAt: spentAt,
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 3, spend_cap_cents = 100000,
          period_started_at = '${renewal.toISOString()}',
          period_ends_at = '${windowEnd.toISOString()}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'recall:across-midmonth-renewal',
      meterId: 'recall_minutes',
      nativeUnits: 2,
      customerChargeCents: 6,
      usageAt: meetingStart,
    });
    expect(settled.ok).toBe(true);
    expect(settled.duplicate).toBe(false);
    if (settled.duplicate) return;
    expect(settled.ledger.metadata).not.toHaveProperty('period_segments');
    expect(settled.ledger.metadata).toMatchObject({
      discount_cents: 6,
      invoice_cents: 0,
      discount_windows: [
        {
          started_at: previousStart.toISOString(),
          ends_at: renewal.toISOString(),
          discount_cents: 3,
          invoice_cents: 0,
          native_units: 1,
        },
        {
          started_at: renewal.toISOString(),
          ends_at: windowEnd.toISOString(),
          discount_cents: 3,
          invoice_cents: 0,
          native_units: 1,
        },
      ],
    });
    expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(0);
    const counters = await pg.query<{ period_ym: string; native_units: string }>(
      `SELECT period_ym, native_units::text
       FROM billing_usage_counters
       WHERE team_id = '${TEAM_ID}' AND meter_id = 'recall_minutes'`,
    );
    expect(counters.rows).toEqual([
      {
        period_ym: `${meetingStart.getUTCFullYear()}-${String(meetingStart.getUTCMonth() + 1).padStart(2, '0')}`,
        native_units: '2.000000',
      },
    ]);
  });

  it('holds Enterprise usage that has no subscription price and does not freeze', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'enterprise', billing_state = 'enterprise_active',
          wallet_balance_cents = 500, spend_cap_cents = 0, included_discount_remaining_cents = 0,
          polar_customer_id = 'cus_enterprise'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-enterprise-ai',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(settled.ok).toBe(true);
    const after = await scope.getAccount();
    expect(after.billingState).toBe('enterprise_active');
    expect(after.spendCapCents).toBe(0);
    expect(after.walletBalanceCents).toBe(500);
    expect(provider.events).toHaveLength(0);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({
        polar_ingest_status: 'pending',
        polar_ingest_block: 'missing_subscription_price',
      });
    }
    const alerts = await pg.query<{ meter_id: string }>(
      `SELECT meter_id FROM billing_unbilled_alerts
       WHERE team_id = '${TEAM_ID}' AND resolved_at IS NULL`,
    );
    expect(alerts.rows).toEqual([{ meter_id: 'ai' }]);
  });

  it('ingests Enterprise usage once the subscription product matches', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('enterprise');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'enterprise', billing_state = 'enterprise_active',
          wallet_balance_cents = 500, spend_cap_cents = 0, included_discount_remaining_cents = 0,
          polar_customer_id = 'cus_enterprise',
          polar_subscription_id = 'sub_enterprise',
          polar_product_id = '${POLAR_PRODUCT_IDS.enterprise}'
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-enterprise-covered',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(settled.ok).toBe(true);
    const after = await scope.getAccount();
    expect(after.billingState).toBe('enterprise_active');
    expect(after.spendCapCents).toBe(0);
    expect(provider.events.length).toBeGreaterThan(0);
    const open = await pg.query(
      `SELECT id FROM billing_unbilled_alerts
       WHERE team_id = '${TEAM_ID}' AND resolved_at IS NULL`,
    );
    expect(open.rows).toHaveLength(0);
  });

  it('keeps a held charge pending while shadow billing is on, then ingests it', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, spend_cap_cents = 10000,
          polar_customer_id = 'cus_hold', included_discount_remaining_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-hold-then-cover',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
    });
    expect(settled.ok).toBe(true);
    expect(provider.events).toHaveLength(0);
    delete process.env.BILLING_CHARGES_ENABLED;
    resetEnvForTests();
    await flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID });
    expect(provider.events).toHaveLength(0);
    const held = await pg.query<{ status: string }>(
      `SELECT metadata->>'polar_ingest_status' AS status
       FROM billing_usage_ledger
       WHERE team_id = '${TEAM_ID}' AND operation_id = 'op-hold-then-cover'`,
    );
    expect(held.rows[0]?.status).toBe('pending');
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET polar_subscription_id = 'sub_team', polar_product_id = '${POLAR_PRODUCT_IDS.team}'
      WHERE team_id = '${TEAM_ID}';
    `);
    await flushPendingPolarUsageIngest({ db, provider, teamId: TEAM_ID });
    expect(provider.events).toEqual([
      expect.objectContaining({ name: 'timeline_ai_eur_cents', externalCustomerId: TEAM_ID }),
    ]);
    const open = await pg.query(
      `SELECT id FROM billing_unbilled_alerts
       WHERE team_id = '${TEAM_ID}' AND resolved_at IS NULL`,
    );
    expect(open.rows).toHaveLength(0);
  });

  it('meters a comped team without Polar or wallet charges and still enforces the spend cap', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'comped', plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 500, spend_cap_cents = 100,
          polar_customer_id = 'cus_comp', comp_reason = 'internal'
      WHERE team_id = '${TEAM_ID}';
    `);
    const first = await scope.settle({
      operationId: 'op-comp-1',
      meterId: 'ai',
      nativeUnits: 40,
      customerChargeCents: 40,
    });
    expect(first.ok).toBe(true);
    if (!first.duplicate) {
      expect(first.ledger.metadata).toMatchObject({ polar_ingest_status: 'not_required' });
      expect(first.ledger.customerChargeCents).toBeGreaterThan(0);
    }
    const afterFirst = await scope.getAccount();
    expect(afterFirst.walletBalanceCents).toBe(500);
    expect(afterFirst.billingState).toBe('team_active');
    expect(provider.events).toHaveLength(0);

    const second = await scope.settle({
      operationId: 'op-comp-2',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(second.ok).toBe(true);
    const afterSecond = await scope.getAccount();
    expect(afterSecond.billingState).toBe('read_only');
    expect(afterSecond.walletBalanceCents).toBe(500);
    await expect(scope.setSpendCap(50_000)).rejects.toThrow(/operators/i);
  });

  it('applies a per-team metered discount before the spend cap', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await scope.getAccount();
    enableLiveCharging();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, spend_cap_cents = 10000,
          price_override = '{"meteredDiscountPercent":50}'::jsonb
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-discounted',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) expect(settled.ledger.customerChargeCents).toBe(40);
  });

  it('sends Polar the discounted AI units when included credit is gone', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    enableCoveredPolar('team');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          included_discount_remaining_cents = 0, spend_cap_cents = 100000,
          polar_customer_id = 'cus_discount', polar_subscription_id = 'sub_team',
          polar_product_id = '${POLAR_PRODUCT_IDS.team}',
          price_override = '{"meteredDiscountPercent":50}'::jsonb
      WHERE team_id = '${TEAM_ID}';
    `);
    const settled = await scope.settle({
      operationId: 'op-discount-units',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(settled.ok).toBe(true);
    if (!settled.duplicate) {
      expect(settled.ledger.customerChargeCents).toBe(40);
      expect(settled.ledger.metadata).toMatchObject({
        invoice_cents: 40,
        polar_ingest_units: 40,
        polar_ingest_charge_cents: 40,
        polar_ingest_status: 'pending',
      });
    }
    expect(provider.events).toEqual([
      expect.objectContaining({
        name: 'timeline_ai_eur_cents',
        units: 40,
        externalCustomerId: TEAM_ID,
      }),
    ]);
  });

  it('forces shadow mode when BILLING_CHARGES_ENABLED is off even if the row is live', async () => {
    const provider = createFakeBillingProvider();
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
      provider,
    });
    await scope.getAccount();
    await pg.exec(`
      UPDATE team_billing_accounts
      SET shadow_billing = false, plan_id = 'team', billing_state = 'team_active',
          wallet_balance_cents = 5000, polar_customer_id = 'cus_test'
      WHERE team_id = '${TEAM_ID}';
    `);
    const dash = await scope.getDashboard();
    expect(dash.account.shadowBilling).toBe(true);
    const settled = await scope.settle({
      operationId: 'op-shadow-kill-switch',
      meterId: 'ai',
      nativeUnits: 80,
      customerChargeCents: 80,
    });
    expect(settled.ok).toBe(true);
    expect((await scope.getAccount()).walletBalanceCents).toBe(5000);
    expect(provider.events).toHaveLength(0);
    if (!settled.duplicate) {
      expect(settled.ledger.metadata).toMatchObject({ polar_ingest_status: 'not_required' });
    }
  });

  it('resets reservation createdAt when reactivating a released row', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const first = await scope.reserve({
      operationId: 'op-reactivate',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    expect(first.ok).toBe(true);
    await scope.release('op-reactivate');
    await pg.exec(`
      UPDATE billing_usage_reservations
      SET created_at = '2026-07-01T00:00:00Z'
      WHERE team_id = '${TEAM_ID}' AND operation_id = 'op-reactivate';
    `);
    const retry = await scope.reserve({
      operationId: 'op-reactivate',
      meterId: 'email_units',
      reservedNativeUnits: 1,
      reservedChargeCents: 0,
    });
    expect(retry.ok).toBe(true);
    const [row] = await db
      .select()
      .from(billingUsageReservations)
      .where(eq(billingUsageReservations.operationId, 'op-reactivate'));
    expect(row?.createdAt.getTime()).toBeGreaterThan(Date.parse('2026-07-02T00:00:00Z'));
    expect(row?.admittedPlanId).toBe('free');
  });

  it('rejects a second concurrent worker AI reservation on Free', async () => {
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const first = await scope.reserve({
      operationId: 'op-worker-1',
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
      metadata: { source: 'worker' },
    });
    expect(first.ok).toBe(true);
    const second = await scope.reserve({
      operationId: 'op-worker-2',
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
      metadata: { source: 'worker' },
    });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('costly_worker_busy');
    const search = await scope.reserve({
      operationId: 'op-search-1',
      meterId: 'ai',
      reservedNativeUnits: 1,
      reservedChargeCents: 1,
      metadata: { source: 'search' },
    });
    expect(search.ok).toBe(true);
  });
});

it('explains restricted Free setup without exposing another owner account', async () => {
  const billing = createBillingScope({
    db,
    teamId: TEAM_ID,
    userId: USER_ID,
    ensureMember: () => Promise.resolve('owner'),
  });
  await billing.getAccount();
  await db
    .update(teamBillingAccounts)
    .set({ billingState: 'restricted' })
    .where(eq(teamBillingAccounts.teamId, TEAM_ID));
  expect((await billing.getDashboard()).restrictionReason).toBe('email_unverified');
  await pg.exec(`
    UPDATE users SET "emailVerified" = NOW() WHERE id = '${USER_ID}';
    INSERT INTO teams (id, slug, name) VALUES ('bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee', 'other-grant', 'Other');
    INSERT INTO billing_free_grants (user_id, assigned_team_id)
    VALUES ('${USER_ID}', 'bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee');
  `);
  expect((await billing.getDashboard()).restrictionReason).toBe('free_grant_elsewhere');
  await pg.exec(`UPDATE team_members SET role = 'admin' WHERE team_id = '${TEAM_ID}'`);
  expect((await billing.getDashboard()).restrictionReason).toBe('contact_owner');
  await db
    .update(teamBillingAccounts)
    .set({ billingState: 'free' })
    .where(eq(teamBillingAccounts.teamId, TEAM_ID));
  expect((await billing.getDashboard()).restrictionReason).toBeNull();
});

it('shares recorded billing values only with authorized admins and never resets credit on reads', async () => {
  let role: 'owner' | 'admin' | 'member' = 'owner';
  const scope = createBillingScope({
    db,
    teamId: TEAM_ID,
    userId: USER_ID,
    ensureMember: () => Promise.resolve(role),
  });
  await scope.getAccount();
  const start = new Date(Date.now() - 86400000);
  const end = new Date(Date.now() + 28 * 86400000);
  await db
    .update(teamBillingAccounts)
    .set({
      planId: 'team',
      billingState: 'team_active',
      includedDiscountRemainingCents: 4500,
      periodStartedAt: start,
      periodEndsAt: end,
      spendCapCents: 10000,
    })
    .where(eq(teamBillingAccounts.teamId, TEAM_ID));
  await db.insert(billingUsageLedger).values({
    teamId: TEAM_ID,
    operationId: 'presentation-current',
    kind: 'settlement',
    meterId: 'ai',
    nativeUnits: '2000',
    customerChargeCents: 2000,
    metadata: { usage_at: new Date().toISOString(), discount_cents: 1500, invoice_cents: 500 },
  });
  const owner = await scope.getDashboard({ canManageBilling: true });
  expect(owner.presentation?.charges.amounts?.totalCents).toBe(500);
  expect(owner.presentation?.credit.remainingCents).toBe(4500);
  expect(owner.sidebar.detailLabel).toBe(`${formatCustomerDollars(4500)} credit remaining`);
  role = 'admin';
  expect(
    (await scope.getDashboard({ canManageBilling: true })).presentation?.credit.remainingCents,
  ).toBe(4500);
  role = 'member';
  const member = await scope.getDashboard({ canManageBilling: true });
  expect(member.presentation).toBeNull();
  expect(member.sidebar.presentation).toBeUndefined();
  expect(member.sidebar.canManageBilling).toBe(false);
  role = 'owner';
  await db
    .update(teamBillingAccounts)
    .set({ periodEndsAt: new Date(Date.now() - 1000) })
    .where(eq(teamBillingAccounts.teamId, TEAM_ID));
  expect((await scope.getDashboard({ canManageBilling: true })).presentation?.credit.status).toBe(
    'updating',
  );
  expect((await scope.getAccount()).includedDiscountRemainingCents).toBe(4500);
});

it('leaves an older Enterprise charge unavailable after downgrade unless its currency is recorded', async () => {
  vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
  const scope = createBillingScope({
    db,
    teamId: TEAM_ID,
    userId: USER_ID,
    ensureMember: () => Promise.resolve('owner'),
  });
  await scope.getAccount();
  const operationId = 'presentation-older-enterprise';
  const [admission] = await db
    .insert(billingUsageReservations)
    .values({
      teamId: TEAM_ID,
      operationId,
      meterId: 'ai',
      reservedNativeUnits: '500',
      reservedChargeCents: 500,
      state: 'settled',
      admittedPlanId: 'enterprise',
      expiresAt: new Date(),
    })
    .returning({ id: billingUsageReservations.id });
  if (!admission) throw new Error('Missing billing reservation fixture');
  const metadata = {
    usage_at: '2026-11-23T12:00:00Z',
    discount_cents: 0,
    invoice_cents: 500,
  };
  await db.insert(billingUsageLedger).values({
    teamId: TEAM_ID,
    operationId,
    kind: 'settlement',
    meterId: 'ai',
    nativeUnits: '500',
    customerChargeCents: 500,
    reservationId: admission.id,
    metadata,
  });
  expect(
    (await scope.getDashboard({ canManageBilling: true })).presentation?.charges,
  ).toMatchObject({ status: 'unavailable', amounts: null });
  await db
    .update(billingUsageLedger)
    .set({ metadata: { ...metadata, presentation_currency: 'USD' } })
    .where(
      and(eq(billingUsageLedger.teamId, TEAM_ID), eq(billingUsageLedger.operationId, operationId)),
    );
  expect(
    (await scope.getDashboard({ canManageBilling: true })).presentation?.charges.amounts,
  ).toMatchObject({ currency: 'USD', totalCents: 500 });
});

it('reads a settlement currency from its admission terms, not its stored provider output', async () => {
  vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
  const scope = createBillingScope({
    db,
    teamId: TEAM_ID,
    userId: USER_ID,
    ensureMember: () => Promise.resolve('owner'),
  });
  await scope.getAccount();
  const operationId = 'presentation-seat-priced-admission';
  const [admission] = await db
    .insert(billingUsageReservations)
    .values({
      teamId: TEAM_ID,
      operationId,
      meterId: 'ai',
      reservedNativeUnits: '300',
      reservedChargeCents: 300,
      state: 'settled',
      admittedPlanId: 'team',
      expiresAt: new Date(),
      metadata: {
        team_seat_pricing_at_admission: { includedUsageCents: 1200 },
        provider_value: { text: 'x'.repeat(20000) },
      },
    })
    .returning({ id: billingUsageReservations.id });
  if (!admission) throw new Error('Missing billing reservation fixture');
  await db.insert(billingUsageLedger).values({
    teamId: TEAM_ID,
    operationId,
    kind: 'settlement',
    meterId: 'ai',
    nativeUnits: '300',
    customerChargeCents: 300,
    reservationId: admission.id,
    metadata: { usage_at: '2026-11-23T12:00:00Z', discount_cents: 0, invoice_cents: 300 },
  });
  expect(
    (await scope.getDashboard({ canManageBilling: true })).presentation?.charges.amounts,
  ).toMatchObject({ currency: 'USD', totalCents: 300 });
  await db
    .update(billingUsageReservations)
    .set({
      metadata: { team_seat_pricing_at_admission: null, team_overage_cap_at_admission: 5000 },
    })
    .where(eq(billingUsageReservations.id, admission.id));
  expect(
    (await scope.getDashboard({ canManageBilling: true })).presentation?.charges.amounts,
  ).toMatchObject({ currency: 'EUR', totalCents: 300 });
});

async function seedRecordedChargesTeam(): Promise<ReturnType<typeof createBillingScope>> {
  vi.setSystemTime(new Date('2026-11-24T12:00:00Z'));
  const scope = createBillingScope({
    db,
    teamId: TEAM_ID,
    userId: USER_ID,
    ensureMember: () => Promise.resolve('owner'),
  });
  await scope.getAccount();
  await db
    .update(teamBillingAccounts)
    .set({
      planId: 'team',
      billingState: 'team_active',
      includedDiscountRemainingCents: 4500,
      periodStartedAt: new Date('2026-11-20T00:00:00Z'),
      periodEndsAt: new Date('2026-12-20T00:00:00Z'),
      spendCapCents: 10000,
    })
    .where(eq(teamBillingAccounts.teamId, TEAM_ID));
  const settlement = (operationId: string, metadata: Record<string, unknown>, billable = true) => ({
    teamId: TEAM_ID,
    operationId,
    kind: 'settlement' as const,
    meterId: 'ai' as const,
    nativeUnits: '100',
    customerChargeCents: 100,
    billable,
    metadata: { usage_at: '2026-11-23T12:00:00Z', ...metadata },
  });
  await db.insert(billingUsageLedger).values([
    settlement('counted', { discount_cents: 1500, invoice_cents: 500 }),
    // A string flag is not the boolean the presentation skips on, so it still counts.
    settlement('string-comped-flag', {
      presentation_comped: 'true',
      discount_cents: 0,
      invoice_cents: 100,
    }),
    settlement('null-chargeable-flag', {
      presentation_chargeable: null,
      discount_cents: 0,
      invoice_cents: 200,
    }),
    // Skipped rows carry amounts that would make the period unavailable if they were read.
    settlement('not-billable', { discount_cents: 0, invoice_cents: -1 }, false),
    settlement('comped', { presentation_comped: true, discount_cents: 0, invoice_cents: -1 }),
    settlement('not-chargeable', {
      presentation_chargeable: false,
      discount_cents: 0,
      invoice_cents: -1,
    }),
  ]);
  return scope;
}

it('sums recorded charges exactly as the presentation does over every settlement row', async () => {
  const scope = await seedRecordedChargesTeam();
  const dashboard = await scope.getDashboard({ canManageBilling: true });
  const allRows = await db
    .select()
    .from(billingUsageLedger)
    .where(and(eq(billingUsageLedger.teamId, TEAM_ID), eq(billingUsageLedger.kind, 'settlement')));
  const account = await scope.getAccount();
  const fromAllRows = buildBillingPresentation({
    account,
    meters: dashboard.meters,
    meteredSpendCents: dashboard.meteredSpendCents,
    activeMembers: dashboard.activeMemberCount,
    shadowBilling: dashboard.account.shadowBilling,
    settlements: allRows,
    now: new Date(),
  });
  expect(dashboard.presentation?.charges).toEqual(fromAllRows.charges);
  expect(dashboard.presentation?.charges.amounts).toMatchObject({
    currency: 'EUR',
    creditAppliedCents: 1500,
    totalCents: 800,
  });
});

it('gives the app shell every dashboard field except recorded charges', async () => {
  const scope = await seedRecordedChargesTeam();
  const full = await scope.getDashboard({ canManageBilling: true });
  const summary = await scope.getDashboardSummary({ canManageBilling: true });
  if (!full.presentation) throw new Error('Expected a billing presentation');
  const { charges, ...presentationWithoutCharges } = full.presentation;
  expect(charges.status).toBe('available');
  expect(summary).toEqual({ ...full, presentation: presentationWithoutCharges });
  expect(summary.sidebar.detailLabel).toBe(`${formatCustomerDollars(4500)} credit remaining`);

  const member = createBillingScope({
    db,
    teamId: TEAM_ID,
    userId: USER_ID,
    ensureMember: () => Promise.resolve('member'),
  });
  expect(await member.getDashboardSummary({ canManageBilling: true })).toEqual(
    await member.getDashboard({ canManageBilling: true }),
  );
});

describe('daily usage', () => {
  it('buckets by usage day and adds up to the monthly counters', async () => {
    vi.setSystemTime(new Date('2026-12-04T12:00:00Z'));
    const scope = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    const settle = (
      operationId: string,
      meterId: 'ai' | 'recall_minutes',
      nativeUnits: number,
      usageAt: string,
    ) =>
      scope.settle({
        operationId,
        meterId,
        nativeUnits,
        customerChargeCents: 0,
        usageAt: new Date(usageAt),
      });
    await settle('ai-1', 'ai', 10.5, '2026-12-02T00:00:00Z');
    await settle('ai-2', 'ai', 4, '2026-12-02T23:59:59Z');
    await settle('ai-3', 'ai', 7, '2026-12-04T09:00:00Z');
    await settle('ai-late', 'ai', 99, '2026-11-30T23:00:00Z');
    // Ten of these thirty minutes belong to November.
    await settle('meeting', 'recall_minutes', 30, '2026-11-30T23:50:00Z');
    // Rows from before usage instants were recorded fall back to the ledger time.
    await db.insert(billingUsageLedger).values({
      teamId: TEAM_ID,
      operationId: 'legacy-email',
      kind: 'settlement',
      meterId: 'email_units',
      nativeUnits: '3',
      occurredAt: new Date('2026-12-03T10:00:00Z'),
    });

    const usage = await scope.getDailyUsage();
    expect(usage).toEqual({
      periodYm: '2026-12',
      daysInMonth: 31,
      series: {
        ai: [0, 14.5, 0, 7],
        recall_minutes: [20, 0, 0, 0],
        email_units: [0, 0, 3, 0],
        accepted_sources: [0, 0, 0, 0],
      },
    });
    const { meters } = await scope.getDashboard();
    expect(meters.ai?.nativeUnits).toBe(21.5);
    expect(meters.recall_minutes?.nativeUnits).toBe(20);
  });

  it('excludes other teams and requires an admin', async () => {
    const otherTeam = 'bbbbbbbb-cccc-4ddd-8eee-ffffffffffff';
    await pg.exec(`INSERT INTO teams (id, slug, name) VALUES ('${otherTeam}', 'other', 'Other')`);
    await db.insert(billingUsageLedger).values({
      teamId: otherTeam,
      operationId: 'other-ai',
      kind: 'settlement',
      meterId: 'ai',
      nativeUnits: '50',
    });
    const scopeAs = (role: 'admin' | 'member') =>
      createBillingScope({
        db,
        teamId: TEAM_ID,
        userId: USER_ID,
        ensureMember: (minRole) =>
          minRole === 'admin' && role !== 'admin'
            ? Promise.reject(new Error('Requires admin role'))
            : Promise.resolve(role),
      });
    expect((await scopeAs('admin').getDailyUsage()).series.ai.every((units) => units === 0)).toBe(
      true,
    );
    await expect(scopeAs('member').getDailyUsage()).rejects.toThrow('Requires admin role');
  });
});
