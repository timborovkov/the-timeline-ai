import { PGlite } from '@electric-sql/pglite';
import {
  billingOperatorAudit,
  teamBillingAccounts,
  teamMembers,
  teams,
  type Db,
} from '@timeline/db';
import { expect } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it, spyOn } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { withTeamBillingIdentity } from '#src/billing/customer-identity.js';
import {
  BillingOperatorError,
  readOperatorBillingAccount,
  assignCompedPlan,
  clearCompedPlan,
  listBillingOperatorAudit,
  clearTeamPriceOverride,
  setOperatorSpendCap,
  setTeamPolarDiscount,
  setTeamPriceOverride,
  startEnterpriseCheckout,
} from '#src/billing/operator-store.js';
import { resolveTeamCommercialTerms } from '#src/billing/operator.js';
import { handlePolarWebhookEvent } from '#src/billing/polar-webhook.js';
import * as polar from '#src/billing/polar.js';
import {
  createFakeBillingProvider,
  type PendingEnterpriseCheckout,
} from '#src/billing/provider.js';
import { resetIncludedDiscountIfPeriodElapsed } from '#src/billing/runtime.js';
import { createBillingScope } from '#src/billing/scope.js';
import { resetEnvForTests } from '#src/env.js';
import { applyDbMigrations } from '#src/test/pglite.js';

const TEAM_ID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const ADMIN_ID = '11111111-2222-4333-8444-555555555555';
const OWNER_ID = '22222222-3333-4444-8555-666666666666';

let pg: PGlite;
let db: Db;

beforeEach(async () => {
  pg = new PGlite();
  await applyDbMigrations(pg);
  await pg.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES ('${TEAM_ID}', 'taylor-labs', 'Taylor Labs');
    INSERT INTO users (id, email, "emailVerified")
    VALUES
      ('${ADMIN_ID}', 'ops@example.test', '2026-01-01T00:00:00Z'),
      ('${OWNER_ID}', 'owner@example.test', '2026-01-01T00:00:00Z');
  `);
  db = drizzle(pg) as unknown as Db;
  process.env.PLATFORM_ADMIN_EMAILS = 'ops@example.test';
  resetEnvForTests();
});

afterEach(async () => {
  delete process.env.PLATFORM_ADMIN_EMAILS;
  resetEnvForTests();
  await pg.close();
});

describe('billing operator store', () => {
  it('rejects an unknown comp plan', async () => {
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'unknown' as never,
        spendCapCents: 0,
        reason: 'retired plan',
        expiresAt: null,
      }),
    ).rejects.toThrow('unavailable for new comps');
  });

  it('keeps a Team comp usable after revoking its old paid-seat subscription and renewal window', async () => {
    const billing = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: OWNER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await billing.getAccount();
    await pg.exec(
      `UPDATE team_billing_accounts SET plan_id='team', billing_state='team_active', polar_subscription_id='sub_old_seats', included_discount_remaining_cents=0, period_started_at='2020-01-01', period_ends_at='2020-02-01', team_seat_terms='{"paidSeats":2,"highWaterSeats":2,"includedUsageCents":2400}' WHERE team_id='${TEAM_ID}'`,
    );
    const revoked: string[] = [];
    await assignCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 10000,
      reason: 'approved internal access',
      expiresAt: null,
      cancelPolarSubscription: (id) => {
        revoked.push(id);
        return Promise.resolve();
      },
    });
    expect(revoked).toEqual(['sub_old_seats']);
    expect(await resetIncludedDiscountIfPeriodElapsed({ db, teamId: TEAM_ID })).toBe(true);
    expect(await billing.getAccount()).toMatchObject({
      arrangement: 'comped',
      polarSubscriptionId: null,
      teamSeatTerms: null,
      includedDiscountRemainingCents: 6000,
    });
    for (const meterId of ['ai', 'recall_minutes'] as const) {
      const result = await billing.reserve({
        operationId: `comp-${meterId}`,
        meterId,
        reservedNativeUnits: 1,
        reservedChargeCents: 1,
      });
      expect(result.ok).toBe(true);
    }
  });

  it('rejects an allowlisted platform admin until their email is verified', async () => {
    await pg.exec(`UPDATE users SET "emailVerified" = NULL WHERE id = '${ADMIN_ID}'`);
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'unverified admin',
        expiresAt: null,
      }),
    ).rejects.toThrow('Platform admin email must be verified.');
  });

  it('rejects a team owner who is not on the platform allowlist', async () => {
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: OWNER_ID, email: 'owner@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'owner attempt',
        expiresAt: null,
      }),
    ).rejects.toBeInstanceOf(BillingOperatorError);
  });

  it('allows verified operator billing on suspended teams without restoring customer access', async () => {
    await db.insert(teamBillingAccounts).values({ teamId: TEAM_ID, securityState: 'suspended' });
    const actor = { userId: ADMIN_ID, email: 'ops@example.test' };
    expect((await readOperatorBillingAccount({ db, actor, teamId: TEAM_ID }))?.securityState).toBe(
      'suspended',
    );
    await assignCompedPlan({
      db,
      actor,
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 2500,
      reason: 'approved billing adjustment',
      expiresAt: null,
    });
    const account = await readOperatorBillingAccount({ db, actor, teamId: TEAM_ID });
    expect(account?.arrangement).toBe('comped');
    expect(account?.securityState).toBe('suspended');
    await expect(
      readOperatorBillingAccount({
        db,
        actor: { userId: OWNER_ID, email: 'owner@example.test' },
        teamId: TEAM_ID,
      }),
    ).rejects.toBeInstanceOf(BillingOperatorError);
  });

  it('records comp and price overrides with the previous and next values', async () => {
    await assignCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 2_500,
      reason: 'Taylor internal',
      expiresAt: new Date('2026-12-31T23:59:59.999Z'),
    });
    await setTeamPriceOverride({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      override: { meteredDiscountPercent: 25, includedActiveMembers: 10 },
      expiresAt: null,
    });

    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.arrangement).toBe('comped');
    expect(account?.planId).toBe('team');
    expect(account?.spendCapCents).toBe(2_500);
    expect(account?.compReason).toBe('Taylor internal');
    expect(account?.priceOverride).toEqual({
      meteredDiscountPercent: 25,
      includedActiveMembers: 10,
    });

    const audit = await db.select().from(billingOperatorAudit);
    expect(audit).toHaveLength(2);
    const comp = audit.find((row) => row.action === 'assign_comp');
    expect(comp?.actorEmail).toBe('ops@example.test');
    expect(comp?.before).toMatchObject({ arrangement: 'standard', planId: 'free' });
    expect(comp?.after).toMatchObject({
      arrangement: 'comped',
      planId: 'team',
      spendCapCents: 2_500,
    });
    const price = audit.find((row) => row.action === 'set_price_override');
    expect(price?.before).toMatchObject({ priceOverride: null });
    expect(price?.after).toMatchObject({
      priceOverride: { meteredDiscountPercent: 25, includedActiveMembers: 10 },
    });
  });

  it('rejects an actor email that does not match the user row', async () => {
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'other@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'spoofed session',
        expiresAt: null,
      }),
    ).rejects.toThrow(/identity/i);
  });

  it('refuses a comp that would leave a live Polar subscription in place', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, polar_subscription_id, spend_cap_cents, shadow_billing)
      VALUES ('${TEAM_ID}', 'team', 'team_active', 'sub_live', 10000, false);
    `);
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'internal comp',
        expiresAt: null,
      }),
    ).rejects.toThrow(/Configure Polar/);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.arrangement).toBe('standard');
    expect(account?.polarSubscriptionId).toBe('sub_live');
  });

  it('revokes an existing Polar subscription after the comp is saved', async () => {
    const revoked: string[] = [];
    await pg.exec(`
      INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, polar_subscription_id, spend_cap_cents, shadow_billing)
      VALUES ('${TEAM_ID}', 'team', 'team_active', 'sub_live', 10000, false);
    `);
    await assignCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 2_500,
      reason: 'internal comp',
      expiresAt: null,
      cancelPolarSubscription: (subscriptionId) => {
        revoked.push(subscriptionId);
        return Promise.resolve();
      },
    });
    expect(revoked).toEqual(['sub_live']);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.arrangement).toBe('comped');
    expect(account?.polarSubscriptionId).toBeNull();
  });

  it('keeps the comp when Polar revoke fails so a retry can stop the fee', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, polar_subscription_id, spend_cap_cents, shadow_billing)
      VALUES ('${TEAM_ID}', 'team', 'team_active', 'sub_stuck', 2500, false);
    `);
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'internal comp',
        expiresAt: null,
        cancelPolarSubscription: () =>
          Promise.reject(new Error('Polar subscription revoke failed: 500')),
      }),
    ).rejects.toThrow(/could not be revoked/);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.arrangement).toBe('comped');
    expect(account?.polarSubscriptionId).toBe('sub_stuck');
  });

  it('closes an expired Enterprise checkout before saving a comp', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (
        team_id, plan_id, billing_state, spend_cap_cents, shadow_billing, pending_enterprise_terms
      ) VALUES (
        '${TEAM_ID}', 'free', 'free', 0, true,
        '{"byCheckoutId":{"chk_open":{"platformFeeCents":250000,"spendCapCents":80000}}}'::jsonb
      );
    `);
    const expired: string[] = [];
    await assignCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 2_500,
      reason: 'internal comp',
      expiresAt: null,
      expireCheckout: (checkoutId) => {
        expired.push(checkoutId);
        return Promise.resolve('expired');
      },
    });
    expect(expired).toEqual(['chk_open']);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.arrangement).toBe('comped');
    expect(account?.planId).toBe('team');
    expect(account?.pendingEnterpriseTerms).toBeNull();
  });

  it('refuses a comp while an Enterprise checkout is still payable or already paid', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (
        team_id, plan_id, billing_state, spend_cap_cents, shadow_billing, pending_enterprise_terms
      ) VALUES (
        '${TEAM_ID}', 'free', 'free', 0, true,
        '{"byCheckoutId":{"chk_open":{"platformFeeCents":250000,"spendCapCents":80000}}}'::jsonb
      );
    `);
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'internal comp',
        expiresAt: null,
      }),
    ).rejects.toThrow(/Configure Polar/);
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'internal comp',
        expiresAt: null,
        expireCheckout: () => Promise.resolve('still_open'),
      }),
    ).rejects.toThrow(/still payable/);
    await expect(
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 2_500,
        reason: 'internal comp',
        expiresAt: null,
        expireCheckout: () => Promise.resolve('already_paid'),
      }),
    ).rejects.toThrow(/already started payment/);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.arrangement).toBe('standard');
    expect(account?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: { chk_open: { platformFeeCents: 250000, spendCapCents: 80000 } },
    });
  });

  it('restores a spend-cap freeze and leaves past_due paused', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, spend_cap_cents, shadow_billing)
      VALUES ('${TEAM_ID}', 'team', 'read_only', 0, false);
    `);
    await setOperatorSpendCap({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      spendCapCents: 2_500,
    });
    const [restored] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(restored?.billingState).toBe('team_active');
    expect(restored?.spendCapCents).toBe(2_500);

    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'past_due'
      WHERE team_id = '${TEAM_ID}';
    `);
    await setOperatorSpendCap({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      spendCapCents: 8_000,
    });
    const [stillDue] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(stillDue?.billingState).toBe('past_due');
    expect(stillDue?.spendCapCents).toBe(8_000);
  });

  it('stores a dollar operator cap in the account cap currency', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (team_id, plan_id, billing_state, spend_cap_cents, shadow_billing)
      VALUES ('${TEAM_ID}', 'team', 'team_active', 0, false);
    `);
    const actor = { userId: ADMIN_ID, email: 'ops@example.test' };
    const readCap = async () =>
      (
        await db
          .select({ spendCapCents: teamBillingAccounts.spendCapCents })
          .from(teamBillingAccounts)
          .where(eq(teamBillingAccounts.teamId, TEAM_ID))
      )[0]?.spendCapCents;

    await setOperatorSpendCap({ db, actor, teamId: TEAM_ID, spendCapUsdCents: 2_000 });
    expect(await readCap()).toBe(1_840);

    await pg.exec(
      `UPDATE team_billing_accounts SET team_seat_terms='{"paidSeats":1,"highWaterSeats":1,"includedUsageCents":1200}' WHERE team_id='${TEAM_ID}'`,
    );
    await setOperatorSpendCap({ db, actor, teamId: TEAM_ID, spendCapUsdCents: 2_000 });
    expect(await readCap()).toBe(2_000);

    const [latest, first] = await listBillingOperatorAudit({ db, actor, teamId: TEAM_ID });
    expect(first?.after).toMatchObject({ spendCapCents: 1_840, spendCapCurrency: 'EUR' });
    expect(latest?.after).toMatchObject({ spendCapCents: 2_000, spendCapCurrency: 'USD' });
  });

  it('rejects a Polar discount id with unexpected characters', async () => {
    await expect(
      setTeamPolarDiscount({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        polarDiscountId: 'disc id',
        expiresAt: null,
      }),
    ).rejects.toThrow(/discount id/);
  });

  it('opens an Enterprise checkout at the negotiated fee and can be retried', async () => {
    await pg.exec(`
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner');
    `);
    const failing = createFakeBillingProvider({ teamIdentity: true });
    const workingCheckout = failing.createCheckoutSession.bind(failing);
    failing.createCheckoutSession = () => Promise.reject(new Error('polar down'));
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 150_000,
        includedActiveMembers: 40,
        additionalMemberCents: 300,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing&checkout=success',
        provider: failing,
      }),
    ).rejects.toThrow(/retry/i);
    const [prepared] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(prepared?.planId).toBe('free');
    expect(prepared?.billingState).toBe('free');
    expect(prepared?.polarSubscriptionId).toBeNull();
    expect(prepared?.priceOverride).toBeNull();
    expect(prepared?.pendingEnterpriseTerms).toBeNull();

    const provider = failing;
    provider.createCheckoutSession = workingCheckout;
    const result = await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 150_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing&checkout=success',
      provider,
    });
    expect(result.url).toContain('https://sandbox.polar.sh/');
    expect(provider.checkouts).toEqual([
      expect.objectContaining({
        amount: 150_000,
        productId: 'prod_enterprise',
        externalCustomerId: TEAM_ID,
        customerEmail: 'owner@example.test',
      }),
    ]);
    expect(provider.customers.get(TEAM_ID)?.email).toBe('owner@example.test');
    const [saved] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(saved?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: {
        chk_fake_1: { platformFeeCents: 150_000 },
      },
    });
  });

  it('recovers the exact Enterprise quote after its association, terms and audit roll back', async () => {
    await db.insert(teamMembers).values({ teamId: TEAM_ID, userId: OWNER_ID, role: 'owner' });
    const provider = createFakeBillingProvider({ teamIdentity: true });
    const input = {
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 150_000,
      includedActiveMembers: 23,
      spendCapCents: 32_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    };
    await pg.exec(`
      ALTER TABLE billing_operator_audit ADD CONSTRAINT reject_checkout_audit
      CHECK (action <> 'start_enterprise_checkout');
    `);
    await expect(startEnterpriseCheckout(input)).rejects.toThrow(/retry/i);

    const [before] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    const [workspaceBefore] = await db.select().from(teams).where(eq(teams.id, TEAM_ID));
    expect(before?.pendingEnterpriseTerms).toBeNull();
    expect(workspaceBefore?.lifecycleWork.pendingCheckoutIds).toBeUndefined();
    expect(await db.select().from(billingOperatorAudit)).toHaveLength(0);
    expect(provider.checkouts).toHaveLength(1);

    const first = provider.checkouts[0];
    if (!first?.enterpriseQuoteKey)
      throw new Error('The provider did not receive the quote identity.');
    const remoteUrl = 'https://sandbox.polar.sh/checkout/recovered';
    const remote: PendingEnterpriseCheckout = {
      id: 'chk_fake_1',
      url: remoteUrl,
      status: 'open',
      productId: first.productId,
      amount: 150_000,
      currency: 'usd',
      discountId: null,
      expiresAt: new Date('2099-01-01'),
      quoteKey: first.enterpriseQuoteKey,
    };
    provider.listPendingEnterpriseCheckouts = (id) => {
      expect(id).toBe(first.customerId);
      return Promise.resolve([remote]);
    };
    provider.expireCheckout = () => Promise.resolve('still_open');
    await pg.exec('ALTER TABLE billing_operator_audit DROP CONSTRAINT reject_checkout_audit');
    await expect(startEnterpriseCheckout({ ...input, spendCapCents: 32_001 })).rejects.toThrow(
      'still payable or awaiting confirmation',
    );
    remote.status = 'confirmed';
    await expect(startEnterpriseCheckout(input)).rejects.toThrow(
      'still payable or awaiting confirmation',
    );
    remote.status = 'open';
    await expect(
      withTeamBillingIdentity(
        { db, teamId: TEAM_ID, userId: OWNER_ID, provider },
        (_identity, context) => context.prepareTeamCheckout({ productId: 'prod_team', seats: 1 }),
      ),
    ).resolves.toEqual({ status: 'blocked' });

    await expect(startEnterpriseCheckout(input)).resolves.toEqual({ url: remoteUrl });
    await expect(startEnterpriseCheckout(input)).resolves.toEqual({ url: remoteUrl });
    await expect(startEnterpriseCheckout({ ...input, spendCapCents: 32_001 })).rejects.toThrow(
      'still open',
    );
    expect(provider.checkouts).toHaveLength(1);
    const [after] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    const [workspaceAfter] = await db.select().from(teams).where(eq(teams.id, TEAM_ID));
    expect(after?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: {
        chk_fake_1: { platformFeeCents: 150_000, includedActiveMembers: 23, spendCapCents: 32_000 },
      },
    });
    expect(workspaceAfter?.lifecycleWork.pendingCheckoutIds).toEqual(['chk_fake_1']);
    expect(await db.select().from(billingOperatorAudit)).toMatchObject([
      { action: 'start_enterprise_checkout', actorUserId: ADMIN_ID },
    ]);
  });

  it('keeps both Enterprise and comp transitions behind a payable Team quote', async () => {
    await db.insert(teamMembers).values({ teamId: TEAM_ID, userId: OWNER_ID, role: 'owner' });
    const provider = createFakeBillingProvider({ teamIdentity: true });
    const billing = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: OWNER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await billing.getAccount();
    await withTeamBillingIdentity(
      { db, teamId: TEAM_ID, userId: OWNER_ID, provider },
      (_identity, context) => context.recordCheckout('payable-team'),
    );
    provider.expireCheckout = () => Promise.resolve('still_open');
    const providerMock = spyOn(polar, 'createPolarBillingProvider').mockReturnValue(provider);
    const actor = { userId: ADMIN_ID, email: 'ops@example.test' };
    const comp = () =>
      assignCompedPlan({
        db,
        actor,
        teamId: TEAM_ID,
        entitlementsPlanId: 'team',
        spendCapCents: 0,
        reason: 'approved internal access',
        expiresAt: null,
        cancelPolarSubscription: () => Promise.resolve(),
      });
    try {
      await expect(
        startEnterpriseCheckout({
          db,
          actor,
          teamId: TEAM_ID,
          platformFeeCents: 100_000,
          productId: 'prod_enterprise',
          successUrl: 'https://thetimeline.cc/app/team?section=billing',
          provider,
        }),
      ).rejects.toThrow('still payable or awaiting confirmation');
      expect(provider.checkouts).toEqual([]);
      await expect(comp()).rejects.toThrow('still payable or awaiting confirmation');
      expect((await billing.getAccount()).arrangement).toBe('standard');

      await db
        .update(teamBillingAccounts)
        .set({
          planId: 'team',
          billingState: 'payment_retry',
          polarSubscriptionId: 'sub_unactivated',
        })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      provider.expireCheckout = () => Promise.resolve('already_paid');
      provider.listReconciledCheckoutIds = ({ currentSubscriptionId }) =>
        Promise.resolve(currentSubscriptionId === 'sub_unactivated' ? ['payable-team'] : []);
      await expect(comp()).rejects.toThrow('still payable or awaiting confirmation');

      provider.listReconciledCheckoutIds = () => Promise.resolve(['payable-team']);
      await expect(comp()).resolves.toBeUndefined();
      expect((await billing.getAccount()).arrangement).toBe('comped');
      const [workspace] = await db.select().from(teams).where(eq(teams.id, TEAM_ID));
      expect(workspace?.lifecycleWork.pendingCheckoutIds).toEqual([]);
    } finally {
      providerMock.mockRestore();
    }
  });

  it('allows a comp after Enterprise activation and dunning while holding first payments open', async () => {
    await db.insert(teamMembers).values({ teamId: TEAM_ID, userId: OWNER_ID, role: 'owner' });
    const provider = createFakeBillingProvider({ teamIdentity: true });
    const billing = createBillingScope({
      db,
      teamId: TEAM_ID,
      userId: OWNER_ID,
      ensureMember: () => Promise.resolve('owner'),
    });
    await billing.getAccount();
    const { customerId } = await withTeamBillingIdentity(
      { db, teamId: TEAM_ID, userId: OWNER_ID, provider },
      (identity) => Promise.resolve(identity),
    );
    const productId = 'product-enterprise';
    const checkoutId = 'checkout-for-enterprise';
    const subscriptionId = 'subscription-for-enterprise';
    provider.listPendingEnterpriseCheckouts = () =>
      Promise.resolve([
        {
          id: checkoutId,
          url: 'https://sandbox.polar.sh/checkout/enterprise',
          status: 'succeeded',
          productId,
          amount: 100_000,
          currency: 'usd',
          discountId: null,
          expiresAt: new Date('2099-01-01'),
          quoteKey: 'enterprise-quote',
        },
      ]);
    const knownAppliedIds: (string | null)[] = [];
    provider.listReconciledCheckoutIds = ({ currentSubscriptionId, checkoutIds }) => {
      knownAppliedIds.push(currentSubscriptionId);
      return Promise.resolve(
        currentSubscriptionId === subscriptionId && checkoutIds.includes(checkoutId)
          ? [checkoutId]
          : [],
      );
    };
    const send = (status: string, hour: string, eventCheckoutId?: string) =>
      handlePolarWebhookEvent({
        db,
        provider,
        chargesEnabled: true,
        products: { enterprise: productId },
        payload: {
          type: 'subscription.updated',
          data: {
            id: subscriptionId,
            status,
            product_id: productId,
            customer: { id: customerId, external_id: TEAM_ID },
            modified_at: `2026-02-01T${hour}:00:00Z`,
            ...(eventCheckoutId ? { checkout_id: eventCheckoutId } : {}),
          },
        },
      });
    const comp = () =>
      assignCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        entitlementsPlanId: 'enterprise',
        spendCapCents: 0,
        reason: 'approved comp',
        expiresAt: null,
        cancelPolarSubscription: (id) => provider.revokeSubscription(id, customerId),
      });
    const savedProduct = process.env.POLAR_PRODUCT_ID_ENTERPRISE;
    process.env.POLAR_PRODUCT_ID_ENTERPRISE = productId;
    resetEnvForTests();
    const providerMock = spyOn(polar, 'createPolarBillingProvider').mockReturnValue(provider);
    try {
      await send('incomplete', '00', checkoutId);
      expect((await billing.getAccount()).billingState).toBe('payment_retry');
      await db
        .update(teams)
        .set({ lifecycleWork: { appliedPolarSubscriptionId: 'older-subscription' } })
        .where(eq(teams.id, TEAM_ID));
      await expect(comp()).rejects.toThrow('still payable or awaiting confirmation');

      await send('past_due', '01', checkoutId);
      expect((await billing.getAccount()).billingState).toBe('past_due');
      await expect(comp()).rejects.toThrow('still payable or awaiting confirmation');

      await send('active', '02', checkoutId);
      const [activeWorkspace] = await db.select().from(teams).where(eq(teams.id, TEAM_ID));
      expect(activeWorkspace?.lifecycleWork.appliedPolarSubscriptionId).toBe(subscriptionId);
      // Simulate an existing active workspace whose activation predates the proof marker.
      await db.update(teams).set({ lifecycleWork: {} }).where(eq(teams.id, TEAM_ID));
      await send('past_due', '03');
      expect((await billing.getAccount()).billingState).toBe('past_due');

      await expect(comp()).resolves.toBeUndefined();
      expect(knownAppliedIds).toEqual([null, null, subscriptionId]);
      expect(provider.revokedSubscriptionIds).toEqual([subscriptionId]);
      expect((await billing.getAccount()).arrangement).toBe('comped');
    } finally {
      providerMock.mockRestore();
      if (savedProduct === undefined) delete process.env.POLAR_PRODUCT_ID_ENTERPRISE;
      else process.env.POLAR_PRODUCT_ID_ENTERPRISE = savedProduct;
      resetEnvForTests();
    }
  });

  it('rechecks a comp applied after Enterprise preparation before creating a payable checkout', async () => {
    await pg.exec(
      `INSERT INTO team_members (team_id, user_id, role) VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner')`,
    );
    const provider = createFakeBillingProvider({ teamIdentity: true });
    const input = {
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 100_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    };
    await startEnterpriseCheckout(input);
    provider.expireCheckout = async () => {
      await db
        .update(teamBillingAccounts)
        .set({ arrangement: 'comped', planId: 'team', billingState: 'team_active' })
        .where(eq(teamBillingAccounts.teamId, TEAM_ID));
      return 'expired';
    };
    await expect(startEnterpriseCheckout(input)).rejects.toThrow('Clear the comp');
    expect(provider.checkouts).toHaveLength(1);
  });

  it('expires the earlier Enterprise checkout before storing a replacement link', async () => {
    await pg.exec(`
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner');
    `);
    const provider = createFakeBillingProvider({ teamIdentity: true });
    await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 100_000,
      spendCapCents: 40_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    });
    const failing = createFakeBillingProvider({ teamIdentity: true });
    failing.createCheckoutSession = () => Promise.reject(new Error('polar down'));
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 250_000,
        spendCapCents: 80_000,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider: failing,
      }),
    ).rejects.toThrow(/retry/i);
    expect(failing.expiredCheckoutIds).toEqual(['chk_fake_1']);
    expect(failing.checkouts).toHaveLength(0);
    const [afterFailure] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(afterFailure?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: {
        chk_fake_1: { platformFeeCents: 100_000, spendCapCents: 40_000 },
      },
    });

    await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 250_000,
      includedActiveMembers: 12,
      spendCapCents: 80_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    });
    expect(provider.expiredCheckoutIds).toEqual(['chk_fake_1']);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.planId).toBe('free');
    expect(account?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: {
        chk_fake_2: {
          platformFeeCents: 250_000,
          includedActiveMembers: 12,
          spendCapCents: 80_000,
        },
      },
    });
  });

  it('replaces a payment-started Enterprise checkout only after Polar verifies its termination', async () => {
    await pg.exec(`
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner');
    `);
    const provider = createFakeBillingProvider({ teamIdentity: true });
    await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 100_000,
      spendCapCents: 40_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    });

    const stillOpen = createFakeBillingProvider({ teamIdentity: true });
    stillOpen.expireCheckout = (checkoutId) => {
      stillOpen.expiredCheckoutIds.push(checkoutId);
      return Promise.resolve('still_open');
    };
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 250_000,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider: stillOpen,
      }),
    ).rejects.toThrow(/still open/i);
    expect(stillOpen.checkouts).toHaveLength(0);

    const paid = createFakeBillingProvider({ teamIdentity: true });
    paid.expireCheckout = (checkoutId) => {
      paid.expiredCheckoutIds.push(checkoutId);
      return Promise.resolve('already_paid');
    };
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 250_000,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider: paid,
      }),
    ).rejects.toThrow(/started payment/i);
    expect(paid.checkouts).toHaveLength(0);

    const broken = createFakeBillingProvider({ teamIdentity: true });
    broken.expireCheckout = () => Promise.reject(new Error('polar down'));
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 250_000,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider: broken,
      }),
    ).rejects.toThrow(/could not be closed/i);
    expect(broken.checkouts).toHaveLength(0);

    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: {
        chk_fake_1: { platformFeeCents: 100_000, spendCapCents: 40_000 },
      },
    });

    provider.expireCheckout = () => Promise.resolve('already_paid');
    provider.listReconciledCheckoutIds = (request) => {
      expect(request).toEqual({
        customerId: account?.polarCustomerId,
        currentSubscriptionId: null,
        checkoutIds: ['chk_fake_1'],
      });
      return Promise.resolve(['chk_fake_1']);
    };
    await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 250_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    });
    const [replaced] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(replaced?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: { chk_fake_2: { platformFeeCents: 250_000 } },
    });
  });

  it('refuses Enterprise checkout for a comp or a live subscription', async () => {
    await pg.exec(`
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner');
    `);
    await assignCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 2_500,
      reason: 'internal',
      expiresAt: null,
    });
    const provider = createFakeBillingProvider({ teamIdentity: true });
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 100,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider,
      }),
    ).rejects.toThrow(/comp/i);
    expect(provider.checkouts).toHaveLength(0);

    await pg.exec(`
      UPDATE team_billing_accounts
      SET arrangement = 'standard', plan_id = 'team', billing_state = 'team_active',
          polar_subscription_id = 'sub_live'
      WHERE team_id = '${TEAM_ID}';
    `);
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 100,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider,
      }),
    ).rejects.toThrow(/Cancel the current Polar subscription/);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.planId).toBe('team');
    expect(account?.polarSubscriptionId).toBe('sub_live');

    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'canceled', polar_subscription_id = 'sub_old',
          polar_product_id = 'prod_team'
      WHERE team_id = '${TEAM_ID}';
    `);
    const opened = await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 100,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    });
    expect(opened.url).toContain('https://sandbox.polar.sh/');
    const [replaced] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(replaced?.planId).toBe('team');
    expect(replaced?.billingState).toBe('canceled');
    expect(replaced?.polarSubscriptionId).toBe('sub_old');
    expect(replaced?.polarProductId).toBe('prod_team');

    await pg.exec(`
      UPDATE team_billing_accounts
      SET plan_id = 'free', billing_state = 'restricted', polar_subscription_id = 'sub_revoked',
          polar_product_id = 'prod_enterprise'
      WHERE team_id = '${TEAM_ID}';
    `);
    await expect(
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents: 100,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider,
      }),
    ).rejects.toThrow(/Cancel the current Polar subscription/);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET polar_subscription_id = NULL, polar_product_id = NULL
      WHERE team_id = '${TEAM_ID}';
    `);
    const afterRevoke = await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 100,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    });
    expect(afterRevoke.url).toContain('https://sandbox.polar.sh/');
    expect(replaced?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: { chk_fake_1: { platformFeeCents: 100 } },
    });
  });

  it('rejects a platform fee override that Polar would not charge', async () => {
    await expect(
      setTeamPriceOverride({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        override: { platformFeeCents: 100 },
        expiresAt: null,
      }),
    ).rejects.toThrow(/Enterprise checkout/);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.priceOverride ?? null).toBeNull();
  });

  it('keeps the contracted Enterprise fee when a usage override is replaced or cleared', async () => {
    await pg.exec(`
      INSERT INTO team_billing_accounts (
        team_id, plan_id, billing_state, price_override
      ) VALUES (
        '${TEAM_ID}', 'enterprise', 'enterprise_active',
        '{"platformFeeCents":250000,"includedActiveMembers":4}'::jsonb
      );
    `);
    const actor = { userId: ADMIN_ID, email: 'ops@example.test' };
    await setTeamPriceOverride({
      db,
      actor,
      teamId: TEAM_ID,
      override: { meteredDiscountPercent: 25 },
      expiresAt: new Date('2099-01-01T00:00:00.000Z'),
    });
    const [replaced] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(replaced?.enterprisePlatformFeeCents).toBe(250_000);
    expect(replaced?.priceOverride).toEqual({ meteredDiscountPercent: 25 });

    await clearTeamPriceOverride({ db, actor, teamId: TEAM_ID });
    const [cleared] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(cleared?.enterprisePlatformFeeCents).toBe(250_000);
    expect(cleared?.priceOverride).toBeNull();
    expect(
      resolveTeamCommercialTerms({
        planId: 'enterprise',
        billingState: 'enterprise_active',
        spendCapCents: cleared?.spendCapCents ?? 0,
        enterprisePlatformFeeCents: cleared?.enterprisePlatformFeeCents ?? null,
        priceOverride: cleared?.priceOverride ?? null,
        priceOverrideExpiresAt: cleared?.priceOverrideExpiresAt ?? null,
      }).platformFeeCents,
    ).toBe(250_000);

    await pg.exec(`
      UPDATE team_billing_accounts
      SET enterprise_platform_fee_cents = NULL,
          price_override = '{"platformFeeCents":180000}'::jsonb
      WHERE team_id = '${TEAM_ID}';
    `);
    await clearTeamPriceOverride({ db, actor, teamId: TEAM_ID });
    const [moved] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(moved?.priceOverride).toBeNull();
    expect(moved?.enterprisePlatformFeeCents).toBe(180_000);
    expect(
      resolveTeamCommercialTerms({
        planId: 'enterprise',
        billingState: 'enterprise_active',
        spendCapCents: 0,
        enterprisePlatformFeeCents: moved?.enterprisePlatformFeeCents ?? null,
        priceOverride: null,
        priceOverrideExpiresAt: new Date('2020-01-01T00:00:00.000Z'),
      }).platformFeeCents,
    ).toBe(180_000);
  });

  it('keeps every concurrent Enterprise checkout id when the links overlap', async () => {
    await pg.exec(`
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner');
    `);
    const provider = createFakeBillingProvider({ teamIdentity: true });
    provider.expireCheckout = () => Promise.resolve('still_open');
    const open = (platformFeeCents: number) =>
      startEnterpriseCheckout({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
        platformFeeCents,
        productId: 'prod_enterprise',
        successUrl: 'https://thetimeline.cc/app/team?section=billing',
        provider,
      });
    const results = await Promise.allSettled([open(100_000), open(250_000)]);
    expect(results.some((result) => result.status === 'fulfilled')).toBe(true);
    expect(provider.customers.size).toBe(1);
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    // Every issued link remains tracked even when preparation overlaps; no
    // reentrant provider callback is needed now that session issuance is locked.
    const pending = account?.pendingEnterpriseTerms;
    const terms = pending && 'byCheckoutId' in pending ? pending.byCheckoutId : {};
    expect(Object.keys(terms)).toHaveLength(provider.checkouts.length);
    for (let index = 0; index < provider.checkouts.length; index++) {
      expect(terms[`chk_fake_${index + 1}`]?.platformFeeCents).toBe(
        provider.checkouts[index]?.amount,
      );
    }
  });

  it('does not copy an expired override into Enterprise checkout', async () => {
    await pg.exec(`
      INSERT INTO team_members (team_id, user_id, role)
      VALUES ('${TEAM_ID}', '${OWNER_ID}', 'owner');
      INSERT INTO team_billing_accounts (
        team_id, plan_id, billing_state, price_override, price_override_expires_at
      ) VALUES (
        '${TEAM_ID}', 'team', 'team_active',
        '{"includedActiveMembers":4,"meteredDiscountPercent":80,"additionalMemberCents":900}'::jsonb,
        '2020-01-01T00:00:00Z'
      );
    `);
    const provider = createFakeBillingProvider({ teamIdentity: true });
    await startEnterpriseCheckout({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      platformFeeCents: 250_000,
      productId: 'prod_enterprise',
      successUrl: 'https://thetimeline.cc/app/team?section=billing',
      provider,
    });
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.planId).toBe('team');
    expect(account?.priceOverrideExpiresAt?.toISOString()).toBe('2020-01-01T00:00:00.000Z');
    expect(account?.pendingEnterpriseTerms).toEqual({
      byCheckoutId: { chk_fake_1: { platformFeeCents: 250_000 } },
    });
  });

  it('clears a comp to restricted Free when the workspace has no grant and a subscription remains', async () => {
    await assignCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 2_500,
      reason: 'internal',
      expiresAt: null,
    });
    await pg.exec(`
      UPDATE team_billing_accounts
      SET polar_subscription_id = 'sub_left'
      WHERE team_id = '${TEAM_ID}';
    `);
    await expect(
      clearCompedPlan({
        db,
        actor: { userId: ADMIN_ID, email: 'ops@example.test' },
        teamId: TEAM_ID,
      }),
    ).rejects.toThrow(/Revoke the Polar subscription/);
    await pg.exec(`
      UPDATE team_billing_accounts
      SET polar_subscription_id = NULL
      WHERE team_id = '${TEAM_ID}';
    `);
    await clearCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
    });
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.arrangement).toBe('standard');
    expect(account?.planId).toBe('free');
    expect(account?.billingState).toBe('restricted');
    expect(account?.spendCapCents).toBe(0);
  });

  it('restores unrestricted Free when the cleared comp still holds the grant', async () => {
    await assignCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
      entitlementsPlanId: 'team',
      spendCapCents: 4_000,
      reason: 'internal',
      expiresAt: null,
    });
    await pg.exec(`
      INSERT INTO billing_free_grants (user_id, assigned_team_id)
      VALUES ('${OWNER_ID}', '${TEAM_ID}');
    `);
    await clearCompedPlan({
      db,
      actor: { userId: ADMIN_ID, email: 'ops@example.test' },
      teamId: TEAM_ID,
    });
    const [account] = await db
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, TEAM_ID));
    expect(account?.billingState).toBe('free');
    expect(account?.planId).toBe('free');
  });
});
