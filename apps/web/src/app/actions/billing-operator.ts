'use server';
import { assertStoredPolarIdentity } from '@timeline/shared/billing';
import { createPolarBillingProvider } from '@timeline/shared/billing';
import { eurCentsFromUsdCents, parseUsdAmountToCents } from '@timeline/shared/billing/catalog';
import { isBillingPlanId, parseOperatorExpiry } from '@timeline/shared/billing/operator';
import {
  assignCompedPlan,
  BillingOperatorError,
  clearCompedPlan,
  clearTeamPolarDiscount,
  clearTeamPriceOverride,
  setOperatorSpendCap,
  setTeamPolarDiscount,
  setTeamPriceOverride,
  startEnterpriseCheckout,
} from '@timeline/shared/billing/operator-store';
import { getEnv } from '@timeline/shared/env';
import { redirect } from 'next/navigation';

import { realAuth as auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { runSentryServerAction } from '@/lib/sentry-action';

async function actor() {
  const session = await auth();
  if (!session?.user.id || !session.user.email) redirect('/sign-in');
  return { userId: session.user.id, email: session.user.email };
}

function formString(value: FormDataEntryValue | null): string {
  return typeof value === 'string' ? value.trim() : '';
}

function teamIdFrom(formData: FormData): string {
  const teamId = formString(formData.get('teamId'));
  if (!teamId) throw new BillingOperatorError('Team id is required.');
  return teamId;
}

function usdCents(raw: FormDataEntryValue | null, label: string): number {
  const value = optionalUsdCents(raw);
  if (value === undefined) throw new BillingOperatorError(`${label} is required.`);
  return value;
}

function optionalUsdCents(raw: FormDataEntryValue | null): number | undefined {
  const value = formString(raw);
  if (!value) return undefined;
  try {
    return parseUsdAmountToCents(value);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : 'Prices must be non-negative dollar amounts.';
    throw new BillingOperatorError(message);
  }
}

/** Operators enter dollars; comps, overrides and Enterprise terms keep the euro-cent ledger. */
function ledgerCents(raw: FormDataEntryValue | null, label: string): number {
  return eurCentsFromUsdCents(usdCents(raw, label));
}

function optionalLedgerCents(raw: FormDataEntryValue | null): number | undefined {
  const value = optionalUsdCents(raw);
  return value === undefined ? undefined : eurCentsFromUsdCents(value);
}

function optionalInt(raw: FormDataEntryValue | null): number | undefined {
  const value = formString(raw);
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed)) throw new BillingOperatorError('Enter a whole number.');
  return parsed;
}

function back(teamId: string, error?: string): never {
  const params = new URLSearchParams({ team: teamId });
  if (error) params.set('error', error);
  else params.set('notice', 'saved');
  redirect(`/app/admin/billing?${params.toString()}`);
}

function isNextRedirect(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'digest' in error &&
    String(error.digest).startsWith('NEXT_REDIRECT')
  );
}

function run(teamId: string, work: () => Promise<void>): Promise<void> {
  return work().then(
    () => {
      back(teamId);
    },
    (error: unknown) => {
      if (isNextRedirect(error)) throw error;
      const message = error instanceof Error ? error.message : 'Operator change failed.';
      back(teamId, message);
    },
  );
}

export async function assignCompedPlanAction(formData: FormData): Promise<void> {
  return runSentryServerAction(
    'assign_comped_plan',
    async () => {
      const teamId = teamIdFrom(formData);
      const plan = formString(formData.get('plan'));
      if (!isBillingPlanId(plan)) {
        back(teamId, 'Choose a plan.');
      }
      await run(teamId, async () => {
        const provider = createPolarBillingProvider();
        await assignCompedPlan({
          db,
          actor: await actor(),
          teamId,
          entitlementsPlanId: plan,
          spendCapCents: ledgerCents(formData.get('spendCapUsd'), 'Spend cap'),
          reason: formString(formData.get('reason')),
          expiresAt: parseOperatorExpiry(formString(formData.get('expires'))),
          ...(provider
            ? {
                cancelPolarSubscription: async (subscriptionId: string) =>
                  provider.revokeSubscription(
                    subscriptionId,
                    await assertStoredPolarIdentity(db, teamId, provider),
                  ),
                expireCheckout: (checkoutId: string) => provider.expireCheckout(checkoutId),
              }
            : {}),
        });
      });
    },
    { blockDuringImpersonation: true },
  );
}

export async function clearCompedPlanAction(formData: FormData): Promise<void> {
  return runSentryServerAction('clear_comped_plan', async () => {
    const teamId = teamIdFrom(formData);
    await run(teamId, async () => {
      await clearCompedPlan({ db, actor: await actor(), teamId });
    });
  });
}

export async function setPriceOverrideAction(formData: FormData): Promise<void> {
  return runSentryServerAction('set_price_override', async () => {
    const teamId = teamIdFrom(formData);
    await run(teamId, async () => {
      const platformFeeCents = optionalLedgerCents(formData.get('platformFeeUsd'));
      const includedActiveMembers = optionalInt(formData.get('includedMembers'));
      const additionalMemberCents = optionalLedgerCents(formData.get('memberUsd'));
      const meteredDiscountPercent = optionalInt(formData.get('meteredDiscountPercent'));
      await setTeamPriceOverride({
        db,
        actor: await actor(),
        teamId,
        override: {
          ...(platformFeeCents !== undefined ? { platformFeeCents } : {}),
          ...(includedActiveMembers !== undefined ? { includedActiveMembers } : {}),
          ...(additionalMemberCents !== undefined ? { additionalMemberCents } : {}),
          ...(meteredDiscountPercent !== undefined ? { meteredDiscountPercent } : {}),
        },
        expiresAt: parseOperatorExpiry(formString(formData.get('expires'))),
      });
    });
  });
}

export async function clearPriceOverrideAction(formData: FormData): Promise<void> {
  return runSentryServerAction('clear_price_override', async () => {
    const teamId = teamIdFrom(formData);
    await run(teamId, async () => {
      await clearTeamPriceOverride({ db, actor: await actor(), teamId });
    });
  });
}

export async function setPolarDiscountAction(formData: FormData): Promise<void> {
  return runSentryServerAction('set_polar_discount', async () => {
    const teamId = teamIdFrom(formData);
    await run(teamId, async () => {
      await setTeamPolarDiscount({
        db,
        actor: await actor(),
        teamId,
        polarDiscountId: formString(formData.get('polarDiscountId')),
        expiresAt: parseOperatorExpiry(formString(formData.get('expires'))),
      });
    });
  });
}

export async function clearPolarDiscountAction(formData: FormData): Promise<void> {
  return runSentryServerAction('clear_polar_discount', async () => {
    const teamId = teamIdFrom(formData);
    await run(teamId, async () => {
      await clearTeamPolarDiscount({ db, actor: await actor(), teamId });
    });
  });
}

async function prepareEnterpriseCheckout(teamId: string, formData: FormData): Promise<string> {
  const env = getEnv();
  const productId = env.POLAR_PRODUCT_ID_ENTERPRISE;
  if (!productId) {
    throw new BillingOperatorError('POLAR_PRODUCT_ID_ENTERPRISE is not configured.');
  }
  const provider = createPolarBillingProvider();
  if (!provider) throw new BillingOperatorError('Polar billing is not configured.');
  const includedActiveMembers = optionalInt(formData.get('includedMembers'));
  const additionalMemberCents = optionalLedgerCents(formData.get('memberUsd'));
  const meteredDiscountPercent = optionalInt(formData.get('meteredDiscountPercent'));
  const spendCapRaw = formString(formData.get('spendCapUsd'));
  const result = await startEnterpriseCheckout({
    db,
    actor: await actor(),
    teamId,
    // Polar charges this amount as-is in the Enterprise product's checkout currency.
    platformFeeCents: usdCents(formData.get('platformFee'), 'Platform fee'),
    ...(includedActiveMembers !== undefined ? { includedActiveMembers } : {}),
    ...(additionalMemberCents !== undefined ? { additionalMemberCents } : {}),
    ...(meteredDiscountPercent !== undefined ? { meteredDiscountPercent } : {}),
    ...(spendCapRaw
      ? { spendCapCents: ledgerCents(formData.get('spendCapUsd'), 'Spend cap') }
      : {}),
    productId,
    successUrl: `${env.AUTH_URL}/app/team?section=billing&checkout=success`,
    provider,
  });
  return result.url;
}

export async function startEnterpriseCheckoutAction(formData: FormData): Promise<void> {
  return runSentryServerAction('start_enterprise_checkout', async () => {
    const teamId = teamIdFrom(formData);
    const checkoutUrl = await prepareEnterpriseCheckout(teamId, formData).catch(
      (error: unknown): string => {
        if (isNextRedirect(error)) throw error;
        const message = error instanceof Error ? error.message : 'Operator change failed.';
        back(teamId, message);
      },
    );
    const params = new URLSearchParams({
      team: teamId,
      notice: 'saved',
      checkout: checkoutUrl,
    });
    redirect(`/app/admin/billing?${params.toString()}`);
  });
}

export async function setOperatorSpendCapAction(formData: FormData): Promise<void> {
  return runSentryServerAction('set_operator_spend_cap', async () => {
    const teamId = teamIdFrom(formData);
    await run(teamId, async () => {
      await setOperatorSpendCap({
        db,
        actor: await actor(),
        teamId,
        spendCapUsdCents: usdCents(formData.get('spendCapUsd'), 'Spend cap'),
      });
    });
  });
}
