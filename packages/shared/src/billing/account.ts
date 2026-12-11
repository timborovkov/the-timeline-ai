import { teamBillingAccounts, type Db } from '@timeline/db';
import { eq } from 'drizzle-orm';

import { BILLING_ENTITLEMENTS_VERSION, PLAN_CATALOG } from '#src/billing/catalog.js';
import { recordBillingPlan } from '#src/billing/plan-history.js';

/** Read the team's billing account, creating a free account with current catalog defaults. */
export async function ensureTeamBillingAccount(db: Db, teamId: string) {
  const existing = await db
    .select()
    .from(teamBillingAccounts)
    .where(eq(teamBillingAccounts.teamId, teamId))
    .limit(1);
  if (existing[0]) return existing[0];
  const [created] = await db
    .insert(teamBillingAccounts)
    .values({
      teamId,
      planId: 'free',
      billingState: 'free',
      securityState: 'normal',
      entitlementsVersion: BILLING_ENTITLEMENTS_VERSION,
      spendCapCents: PLAN_CATALOG.free.defaultSpendCapCents,
      shadowBilling: true,
    })
    .onConflictDoNothing()
    .returning();
  if (created) {
    await recordBillingPlan(db, teamId, 'free', created.createdAt);
    return created;
  }
  const again = await db
    .select()
    .from(teamBillingAccounts)
    .where(eq(teamBillingAccounts.teamId, teamId))
    .limit(1);
  if (!again[0]) throw new Error('Failed to ensure team billing account');
  return again[0];
}
