import {
  exhaustedFreeAllowanceNotice,
  resolveTeamCommercialTerms,
  type BillingPresentation,
} from '@timeline/shared/billing';
import type { Metadata } from 'next';
import Link from 'next/link';

import { BillingUsageOverview } from '@/components/billing/billing-benefits-summary';
import {
  BILLING_NOTICE_TITLE,
  customerBillingState,
} from '@/components/billing/billing-customer-state';
import { BillingRestrictionNotice } from '@/components/billing/billing-restriction-notice';
import { BillingStateBanner } from '@/components/billing/billing-state-banner';
import { BillingUsageSummary } from '@/components/billing/billing-usage-summary';
import { DailyUsageChart } from '@/components/billing/daily-usage-chart';
import { PageHeader } from '@/components/page-header';
import { RegionalDate } from '@/components/regional-date';
import { Button } from '@/components/ui/button';
import { requirePageScope } from '@/lib/action-scope';

export const metadata: Metadata = {
  title: 'Usage',
  description: 'Metered usage for this workspace.',
};

function recordedCalendarMeterCharges(
  planId: BillingPresentation['planId'],
  presentation: BillingPresentation | null,
): BillingPresentation['charges']['amounts'] | undefined {
  if (planId !== 'free' && planId !== 'enterprise' && presentation?.paidSeats === undefined)
    return undefined;
  if (!presentation) return null;
  const { charges, calendarPeriod } = presentation;
  return charges.period?.start === calendarPeriod.start && charges.period.end === calendarPeriod.end
    ? charges.amounts
    : null;
}

export default async function UsagePage() {
  const { canManage, planId, dashboard, notice, state, commercial, capacityUsage, dailyUsage } =
    await loadUsagePage();

  if (!canManage) {
    const meterNotice =
      planId === 'free' ? exhaustedFreeAllowanceNotice(dashboard.freeRemaining) : null;
    const memberNotice = notice ?? meterNotice;
    return (
      <div className="space-y-5">
        <PageHeader variant="collection" title="Usage" />
        <section className="space-y-2 text-sm" aria-labelledby="member-usage-heading">
          <h2 id="member-usage-heading" className="font-semibold">
            Your workspace usage
          </h2>
          <p className="max-w-prose text-fg-muted">
            Usage reports and billing controls are available to workspace owners and admins. Contact
            a workspace admin if you need a usage report or a plan change.
          </p>
          <Link
            href="/app/team"
            className="inline-flex min-h-11 items-center underline underline-offset-4"
          >
            View your team
          </Link>
        </section>
        {dashboard.restrictionReason ? (
          <BillingRestrictionNotice reason={dashboard.restrictionReason} />
        ) : memberNotice ? (
          <BillingStateBanner title={memberNotice} />
        ) : null}
      </div>
    );
  }

  const { presentation } = dashboard;
  const dailyChart = dailyUsage ? <DailyUsageChart usage={dailyUsage} /> : null;
  const meterCards = (
    <BillingUsageSummary
      layout="cards"
      usdCharges={presentation?.paidSeats !== undefined}
      recordedCharges={recordedCalendarMeterCharges(planId, presentation)}
      planId={planId}
      comped={dashboard.account.arrangement === 'comped'}
      meters={dashboard.meters}
      capacityUsage={capacityUsage}
      includedActiveMembers={commercial.includedActiveMembers}
      additionalMemberCents={commercial.additionalMemberCents}
    />
  );
  return (
    <div className="space-y-8">
      <PageHeader
        variant="collection"
        title="Usage"
        metadata={[
          {
            value: <RegionalDate value={`${dashboard.periodYm}-01`} variant="month" />,
          },
        ]}
        trailing={
          <Button asChild variant="outline">
            <Link href="/app/team?section=billing">Manage plan</Link>
          </Button>
        }
      />
      {dashboard.restrictionReason ? (
        <BillingRestrictionNotice reason={dashboard.restrictionReason} />
      ) : notice ? (
        <UsageBillingNotice notice={notice} state={state} />
      ) : null}
      {presentation ? (
        <BillingUsageOverview summary={presentation} dailyUsage={dailyChart}>
          {meterCards}
        </BillingUsageOverview>
      ) : (
        <>
          {dailyChart}
          {meterCards}
        </>
      )}
    </div>
  );
}

function UsageBillingNotice({ notice, state }: { notice: string; state: string | null }) {
  return (
    <BillingStateBanner title={notice}>
      {state === 'spend_cap' ? (
        <Link
          href="/app/team?section=billing#billing-spend-cap"
          className="text-sm font-medium text-fg underline-offset-4 hover:underline"
        >
          Raise cap
        </Link>
      ) : state === 'payment_failed' ? (
        <Link
          href="/app/team?section=billing"
          className="text-sm font-medium text-fg underline-offset-4 hover:underline"
        >
          Update payment method
        </Link>
      ) : null}
    </BillingStateBanner>
  );
}
async function loadUsagePage() {
  const { active, scope } = await requirePageScope();
  const role = await scope.requireMembership();
  const canManage = role === 'owner' || role === 'admin';
  const dashboard = await scope.billing.getDashboard({ canManageBilling: canManage });
  const commercial = resolveTeamCommercialTerms(dashboard.account);
  const planId = commercial.planId;
  const state = customerBillingState({
    planId,
    billingState: dashboard.account.billingState,
    costBearingPaused: dashboard.costBearingPaused,
    freeRemaining: dashboard.freeRemaining,
    spendCapCents: dashboard.account.spendCapCents,
    meteredSpendCents: dashboard.meteredSpendCents,
    warnPercent: dashboard.utilization.percent,
    usesSeatBilling: Boolean(dashboard.account.teamSeatTerms),
  });
  const notice = state ? BILLING_NOTICE_TITLE[state] : null;
  const [capacityUsage, dailyUsage] = canManage
    ? await Promise.all([scope.billing.getCapacityUsage(), scope.billing.getDailyUsage()])
    : [[], null];

  return {
    canManage,
    planId,
    dashboard,
    notice,
    state,
    active,
    commercial,
    capacityUsage,
    dailyUsage,
  };
}
