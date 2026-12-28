import {
  type Db,
  billingFreeGrants,
  billingUnbilledAlerts,
  billingUsageCounters,
  billingUsageLedger,
  billingUsageReservations,
  teamBillingAccounts,
  teamMembers,
  teams,
  users,
} from '@timeline/db';
import type { TeamRole } from '@timeline/db/contracts/workspace-access';
import { and, eq, gte, inArray, isNull, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { captureConfiguredProductEvent } from '#src/analytics/posthog-node.js';
import { ensureTeamBillingAccount } from '#src/billing/account.js';
import type { BillingReservationInput } from '#src/billing/admission.js';
import { notifyBillingUsageAlerts } from '#src/billing/alerts.js';
import { getTeamCapacityUsage } from '#src/billing/capacity-usage.js';
import {
  type BillingMeterId,
  type BillingPlanId,
  CAPACITY_BY_PLAN,
  BILLING_EUR_PER_USD,
  FREE_ALLOWANCES,
  MEETING_MAX_DURATION_MINUTES_BY_PLAN,
  OVERAGE_RATES,
  recallChargeCents,
  PLAN_CATALOG,
  polarEventNameForMeter,
  storageGbFromBytes,
} from '#src/billing/catalog.js';
import {
  capEligibleCustomerChargeCents,
  cumulativeBillableChargeCents,
  cumulativeChargeDeltaCents,
  currentPeriodSpendCapExceeded,
  daysInPeriodYm,
  memberDayChargeDelta,
  metersPlusPendingReservations,
  pendingCapEligibleChargeCentsInPeriod,
  pendingDiscountReservedCentsInWindow,
  pendingNativeUnitsInPeriod,
  scaleChargeCents,
  polarIngestDispositionBeforeCoverage,
  billingMeterIdForPolarEvent,
  polarCatalogUnitsForInvoiceCents,
  polarIngestDisposition,
  polarSubscriptionCoversMeter,
  POLAR_INGEST_BLOCK_MISSING_PRICE,
  recallDiscountWindowShares,
  settlementSegmentsForMeter,
  splitDiscountAndWallet,
  type PolarIngestDisposition,
  type PolarPlanProductIds,
  walletLockCentsFromMetadata,
} from '#src/billing/charge.js';
import { BILLING_SYSTEM_USER_ID } from '#src/billing/context.js';
import { assertStoredPolarIdentity } from '#src/billing/customer-identity.js';
import { loadDailyUsage } from '#src/billing/daily-usage.js';
import { FULL_MEMBER_ROLES } from '#src/billing/membership.js';
import {
  applyMeteredDiscountCents,
  compCostBearingPaused,
  compSuppressesPolarCharges,
  contractualEnterpriseAccount,
  effectiveBillingPlanId,
  localChargeSpendCapApplies,
  resolveTeamCommercialTerms,
  spendCapStoredInUsd,
} from '#src/billing/operator.js';
import {
  billingPlanIdForSettlement,
  historicalEnterpriseStorageBundledOnDay,
  historicalTeamSeatPricingOnDay,
  includedDiscountCentsBeforeCurrentWindow,
  rollIncludedDiscountIfElapsed,
} from '#src/billing/plan-history.js';
import {
  bundledInfrastructureMeter,
  freeIncludedUsageRemainingCents,
} from '#src/billing/policy.js';
import {
  buildBillingPresentationSummary,
  recordedBillingCharges,
  type BillingPresentation,
  type PresentationSettlement,
} from '#src/billing/presentation.js';
import type { BillingProvider, PolarUsageEvent } from '#src/billing/provider.js';
import {
  expireStaleBillingReservations,
  failedAttemptSettlementMetadata,
  reservationKeepsProviderResult,
  askTurnCountsTowardAllowance,
} from '#src/billing/reservations.js';
import { accountUsesShadowBilling } from '#src/billing/shadow.js';
import {
  applyBillingPresentationToSidebar,
  billingStateAllowsReservation,
  costBearingPausedFromAccount,
  deriveBillingNudge,
  deriveSidebarBillingSummary,
  freeAllowanceConsumedForMeter,
  freeAllowanceRemaining,
  restoredPaidBillingStateAfterWalletOrCapRecovery,
  spendCapUtilization,
} from '#src/billing/status.js';
import { sumTeamStoredBytes } from '#src/billing/stored-bytes.js';
import {
  loadVisionBudgetUsage,
  VisionBudgetDeferredError,
  VISION_BUDGET_ESTIMATE_CENTS,
} from '#src/billing/vision-budget.js';
import { getEnv } from '#src/env.js';
import { childLogger } from '#src/logger.js';

export type EnsureMember = (minRole?: TeamRole) => Promise<TeamRole>;

export interface BillingScopeDeps {
  db: Db;
  teamId: string;
  userId: string;
  ensureMember: EnsureMember;
  provider?: BillingProvider;
}

const admittedTeamSeatPricingSchema = z
  .object({
    includedUsageCents: z.number().int().nonnegative(),
    periodStartedAt: z.iso.datetime().nullable(),
    periodEndsAt: z.iso.datetime().nullable(),
    subscriptionId: z.string().nullable(),
  })
  .nullable();

const enterpriseUsageTargetSchema = z.object({
  productId: z.string().min(1),
  subscriptionId: z.string().min(1),
});

function confirmedUsdEnterpriseUsageTarget(account: typeof teamBillingAccounts.$inferSelect) {
  const { polarProductId, polarSubscriptionId } = account;
  return account.planId === 'enterprise' &&
    account.billingState === 'enterprise_active' &&
    contractualEnterpriseAccount(account) &&
    account.enterprisePlatformFeeCurrency === 'USD' &&
    polarProductId &&
    polarSubscriptionId
    ? { productId: polarProductId, subscriptionId: polarSubscriptionId }
    : null;
}

const failedAiAdmissionSchema = z.object({
  planId: z
    .custom<BillingPlanId>(
      (value) => typeof value === 'string' && Object.hasOwn(PLAN_CATALOG, value),
    )
    .nullable(),
  actorUserId: z.uuid().nullable(),
  meteredDiscountPercent: z.number().min(0).max(100).optional(),
  seatPricing: admittedTeamSeatPricingSchema.optional(),
  enterpriseUsageTarget: enterpriseUsageTargetSchema.optional(),
  overageCapCents: z.number().int().nonnegative().optional(),
});

const recallTimestamp = z.iso.datetime().transform((value) => new Date(value));

const legacyFailedAiDiscountSchema = z
  .union([z.number(), z.string().trim().min(1).transform(Number)])
  .pipe(z.number().min(0).max(100));

function pendingFailedAiAttempts(metadata: Record<string, unknown>): Record<string, unknown>[] {
  const attempts = metadata.pending_failed_attempts;
  return Array.isArray(attempts)
    ? attempts.filter(
        (attempt): attempt is Record<string, unknown> =>
          attempt !== null && typeof attempt === 'object' && !Array.isArray(attempt),
      )
    : [];
}

function polarPlanProductsFromEnv(): PolarPlanProductIds {
  const env = getEnv();
  return {
    ...(env.POLAR_PRODUCT_ID_TEAM ? { team: env.POLAR_PRODUCT_ID_TEAM } : {}),
    ...(env.POLAR_PRODUCT_ID_ENTERPRISE ? { enterprise: env.POLAR_PRODUCT_ID_ENTERPRISE } : {}),
  };
}

function periodYm(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function polarIngestEventFromMetadata(
  metadata: Record<string, unknown> | null | undefined,
): PolarUsageEvent | null {
  if (!metadata) return null;
  const status = metadata.polar_ingest_status;
  if (status !== 'pending' && status !== 'in_progress') return null;
  const name = metadata.polar_ingest_name;
  const units = metadata.polar_ingest_units;
  const externalCustomerId = metadata.polar_ingest_customer_id;
  if (
    typeof name !== 'string' ||
    typeof units !== 'number' ||
    !Number.isFinite(units) ||
    typeof externalCustomerId !== 'string'
  ) {
    return null;
  }
  const operationId = metadata.polar_ingest_operation_id;
  const chargeCents = metadata.polar_ingest_charge_cents;
  return {
    name,
    units,
    externalCustomerId,
    ...(typeof operationId === 'string'
      ? { id: polarUsageEventId(externalCustomerId, operationId) }
      : {}),
    metadata: {
      ...(typeof operationId === 'string' ? { operation_id: operationId } : {}),
      ...(typeof chargeCents === 'number' ? { charge_cents: chargeCents } : {}),
    },
  };
}

function polarUsageEventId(teamId: string, operationId: string): string {
  return `timeline:${teamId}:${operationId}`;
}

function reservationWorkerSource(
  metadata: Record<string, unknown> | null | undefined,
): string | null {
  if (!metadata) return null;
  const source = metadata.source;
  return typeof source === 'string' && source.length > 0 ? source : null;
}

const POLAR_INGEST_CLAIM_STALE_MS = 15 * 60 * 1000;

async function markPolarIngestStatus(
  db: Db,
  teamId: string,
  operationId: string,
  status: 'pending' | 'completed' | 'not_required' | 'in_progress',
  extra?: Record<string, unknown>,
): Promise<void> {
  await db
    .update(billingUsageLedger)
    .set({
      metadata: sql`${billingUsageLedger.metadata} || ${JSON.stringify({
        polar_ingest_status: status,
        ...extra,
      })}::jsonb`,
    })
    .where(
      and(eq(billingUsageLedger.teamId, teamId), eq(billingUsageLedger.operationId, operationId)),
    );
}

async function claimPolarIngestRow(input: {
  db: Db;
  teamId: string;
  operationId: string;
}): Promise<Record<string, unknown> | null> {
  const staleBefore = new Date(Date.now() - POLAR_INGEST_CLAIM_STALE_MS).toISOString();
  const claimedAt = new Date().toISOString();
  const [row] = await input.db
    .update(billingUsageLedger)
    .set({
      metadata: sql`${billingUsageLedger.metadata} || ${JSON.stringify({
        polar_ingest_status: 'in_progress',
        polar_ingest_claimed_at: claimedAt,
      })}::jsonb`,
    })
    .where(
      and(
        eq(billingUsageLedger.teamId, input.teamId),
        eq(billingUsageLedger.operationId, input.operationId),
        sql`(
          ${billingUsageLedger.metadata}->>'polar_ingest_status' = 'pending'
          OR (
            ${billingUsageLedger.metadata}->>'polar_ingest_status' = 'in_progress'
            AND COALESCE(
              ${billingUsageLedger.metadata}->>'polar_ingest_claimed_at',
              '1970-01-01T00:00:00.000Z'
            ) < ${staleBefore}
          )
        )`,
      ),
    )
    .returning({ metadata: billingUsageLedger.metadata });
  return row?.metadata ?? null;
}

function meterIdFromIngestMetadata(metadata: Record<string, unknown>, eventName: string): string {
  const stored = metadata.polar_ingest_meter;
  if (typeof stored === 'string' && stored.length > 0) return stored;
  return billingMeterIdForPolarEvent(eventName) ?? eventName;
}

function periodYmFromIngestMetadata(metadata: Record<string, unknown>): string {
  const stored = metadata.polar_ingest_period_ym;
  if (typeof stored === 'string' && stored.length > 0) return stored;
  return periodYm();
}

async function recordMissingSubscriptionPriceAlert(
  db: Db,
  input: { teamId: string; meterId: string; periodYm: string; detail: string },
): Promise<void> {
  await db
    .insert(billingUnbilledAlerts)
    .values({
      teamId: input.teamId,
      meterId: input.meterId,
      periodYm: input.periodYm,
      reason: POLAR_INGEST_BLOCK_MISSING_PRICE,
      detail: input.detail,
    })
    .onConflictDoNothing();
}

async function resolveUnbilledAlerts(db: Db, teamId: string, meterId: string): Promise<void> {
  await db
    .update(billingUnbilledAlerts)
    .set({ resolvedAt: new Date() })
    .where(
      and(
        eq(billingUnbilledAlerts.teamId, teamId),
        eq(billingUnbilledAlerts.meterId, meterId),
        isNull(billingUnbilledAlerts.resolvedAt),
      ),
    );
}

const POLAR_COVERAGE_TTL_MS = 60_000;

interface PolarCoverageCacheEntry {
  names: readonly string[] | null;
  expiresAt: number;
}

const polarCoverageCache = new Map<string, PolarCoverageCacheEntry>();
const polarCoverageInflight = new Map<string, Promise<readonly string[] | null>>();

/** Test isolation. Product coverage is cached across settlements in one process. */
export function clearPolarProductCoverageCache(): void {
  polarCoverageCache.clear();
  polarCoverageInflight.clear();
}

function readPolarProductCoverage(productId: string): readonly string[] | null | undefined {
  const hit = polarCoverageCache.get(productId);
  if (!hit) return undefined;
  if (hit.expiresAt <= Date.now()) {
    polarCoverageCache.delete(productId);
    return undefined;
  }
  return hit.names;
}

function storePolarProductCoverage(productId: string, names: readonly string[] | null): void {
  polarCoverageCache.set(productId, {
    names,
    expiresAt: Date.now() + POLAR_COVERAGE_TTL_MS,
  });
}

const log = childLogger('billing:scope');

async function loadPolarProductCoverage(
  provider: BillingProvider,
  productId: string,
): Promise<readonly string[] | null> {
  const cached = readPolarProductCoverage(productId);
  if (cached !== undefined) return cached;
  const existing = polarCoverageInflight.get(productId);
  if (existing) return existing;
  const pending = (async () => {
    try {
      const names = await provider.listPricedEventNames(productId);
      storePolarProductCoverage(productId, names);
      return names;
    } catch (err) {
      log.warn({ err, productId }, 'Polar product coverage could not be read');
      storePolarProductCoverage(productId, null);
      return null;
    }
  })();
  polarCoverageInflight.set(productId, pending);
  try {
    return await pending;
  } finally {
    polarCoverageInflight.delete(productId);
  }
}

async function pricedEventNamesForProduct(
  provider: BillingProvider | undefined,
  productId: string | null | undefined,
): Promise<readonly string[] | null> {
  if (!productId) return [];
  if (!provider?.listPricedEventNames) return null;
  return loadPolarProductCoverage(provider, productId);
}

/**
 * Cached coverage for a payable settlement. A product id means the catalog
 * has not been read yet and the caller must load it outside the account lock.
 */
function cachedCoverageForPayableSettlement(
  provider: BillingProvider | undefined,
  productId: string | null | undefined,
): { names: readonly string[] | null } | { productId: string } {
  if (!productId) return { names: [] };
  if (!provider?.listPricedEventNames) return { names: null };
  const cached = readPolarProductCoverage(productId);
  if (cached === undefined) return { productId };
  return { names: cached };
}

function isSeatPricedTeamAccount(account: typeof teamBillingAccounts.$inferSelect): boolean {
  return spendCapStoredInUsd(account);
}

function countsTowardSpendCap(meterId: BillingMeterId, seatPricedTeam: boolean): boolean {
  // Legacy member-days stay in the monthly history, in EUR. Paid seats
  // replace that meter and the USD cap must not inherit those charges.
  return !seatPricedTeam || meterId !== 'member_days';
}

function countedSpendCents(
  counters: readonly Pick<
    typeof billingUsageCounters.$inferSelect,
    'meterId' | 'capEligibleChargeCents'
  >[],
  seatPricedTeam: boolean,
): number {
  return counters.reduce(
    (sum, row) =>
      sum + (countsTowardSpendCap(row.meterId, seatPricedTeam) ? row.capEligibleChargeCents : 0),
    0,
  );
}

async function dispositionForLiveAccount(
  db: Db,
  account: typeof teamBillingAccounts.$inferSelect,
  event: PolarUsageEvent,
  provider: BillingProvider | undefined,
  metadata: Record<string, unknown>,
): Promise<PolarIngestDisposition> {
  const chargeCents = event.metadata?.charge_cents;
  const invoiceCents = typeof chargeCents === 'number' ? chargeCents : 0;
  const early = polarIngestDispositionBeforeCoverage({
    eventName: event.name,
    polarCustomerId: account.polarCustomerId,
    shadowBilling: accountUsesShadowBilling(account),
    comped: compSuppressesPolarCharges(account),
    billable: true,
    polarUnits: event.units,
    invoiceCents,
  });
  if (early) return early;
  const target = enterpriseUsageTargetSchema.safeParse(
    metadata.polar_ingest_enterprise_target,
  ).data;
  const liveEnterpriseTarget = confirmedUsdEnterpriseUsageTarget(account);
  if (
    target
      ? target.subscriptionId !== liveEnterpriseTarget?.subscriptionId ||
        target.productId !== liveEnterpriseTarget.productId
      : liveEnterpriseTarget !== null ||
        (metadata.pricing_plan_id === 'enterprise' && account.planId !== 'enterprise')
  )
    return 'hold';
  if (isSeatPricedTeamAccount(account)) {
    // A replacement USD product can share meter names with a prior contract.
    if (
      billingMeterIdForPolarEvent(event.name) === 'member_days' ||
      metadata.presentation_currency === 'EUR'
    )
      return 'hold';
    if (metadata.pricing_plan_id === undefined) {
      const usageAt = recallTimestamp.safeParse(metadata.usage_at).data;
      if (
        usageAt &&
        (await billingPlanIdForSettlement({
          db,
          teamId: account.teamId,
          usageAt,
          livePlanId: 'team',
          account,
        })) === 'enterprise'
      )
        return 'hold';
    }
  }
  const pricedEventNames = await pricedEventNamesForProduct(provider, account.polarProductId);
  return polarIngestDisposition({
    eventName: event.name,
    polarCustomerId: account.polarCustomerId,
    shadowBilling: accountUsesShadowBilling(account),
    comped: compSuppressesPolarCharges(account),
    billable: true,
    polarUnits: event.units,
    invoiceCents,
    subscriptionCoversMeter: polarSubscriptionCoversMeter({
      planId: effectiveBillingPlanId(account),
      billingState: account.billingState,
      polarSubscriptionId: account.polarSubscriptionId,
      polarProductId: account.polarProductId,
      eventName: event.name,
      products: polarPlanProductsFromEnv(),
      pricedEventNames,
    }),
  });
}

async function ingestPolarUsageIfPending(input: {
  db: Db;
  teamId: string;
  operationId: string;
  metadata: Record<string, unknown>;
  provider?: BillingProvider;
}): Promise<void> {
  const event = polarIngestEventFromMetadata(input.metadata);
  if (!event) return;
  const [account] = await input.db
    .select()
    .from(teamBillingAccounts)
    .where(eq(teamBillingAccounts.teamId, input.teamId))
    .limit(1);
  const disposition = account
    ? await dispositionForLiveAccount(input.db, account, event, input.provider, input.metadata)
    : 'hold';
  // Shadow and comps are not billed. Leave the row pending so a later live
  // period can still invoice a charge that was payable when it was recorded.
  if (disposition === 'not_required') return;
  if (disposition === 'hold') {
    await recordMissingSubscriptionPriceAlert(input.db, {
      teamId: input.teamId,
      meterId: meterIdFromIngestMetadata(input.metadata, event.name),
      periodYm: periodYmFromIngestMetadata(input.metadata),
      detail: `${event.name} has no matching active subscription price`,
    });
    return;
  }
  if (!input.provider) return;
  const claimed = await claimPolarIngestRow({
    db: input.db,
    teamId: input.teamId,
    operationId: input.operationId,
  });
  if (!claimed) return;
  const claimedEvent = polarIngestEventFromMetadata(claimed) ?? event;
  try {
    if (input.provider.identity)
      await assertStoredPolarIdentity(input.db, input.teamId, input.provider);
    await input.provider.ingestUsage(claimedEvent);
    await markPolarIngestStatus(input.db, input.teamId, input.operationId, 'completed');
    await resolveUnbilledAlerts(
      input.db,
      input.teamId,
      meterIdFromIngestMetadata(claimed, claimedEvent.name),
    );
  } catch (err) {
    await markPolarIngestStatus(input.db, input.teamId, input.operationId, 'pending');
    throw err;
  }
}

/**
 * Settlement rows that can contribute to recorded charges for the charge window.
 * `recordedChargesForPeriod` skips non-billable, comped and non-chargeable rows
 * before reading anything else, so those are left in the database. A missing key
 * reads as NULL, which IS DISTINCT FROM keeps.
 */
async function loadPresentationSettlements(
  tx: Db,
  teamId: string,
  chargeWindowStart: Date,
): Promise<PresentationSettlement[]> {
  // Late settlements are selected by recording time, then attributed by usage time.
  const ledgerSettlements = await tx
    .select({
      operationId: billingUsageLedger.operationId,
      meterId: billingUsageLedger.meterId,
      nativeUnits: billingUsageLedger.nativeUnits,
      occurredAt: billingUsageLedger.occurredAt,
      billable: billingUsageLedger.billable,
      metadata: billingUsageLedger.metadata,
      reservationId: billingUsageLedger.reservationId,
    })
    .from(billingUsageLedger)
    .where(
      and(
        eq(billingUsageLedger.teamId, teamId),
        eq(billingUsageLedger.kind, 'settlement'),
        or(
          gte(billingUsageLedger.createdAt, chargeWindowStart),
          gte(billingUsageLedger.occurredAt, chargeWindowStart),
        ),
        eq(billingUsageLedger.billable, true),
        sql`${billingUsageLedger.metadata} -> 'presentation_comped' IS DISTINCT FROM 'true'::jsonb`,
        sql`${billingUsageLedger.metadata} -> 'presentation_chargeable' IS DISTINCT FROM 'false'::jsonb`,
      ),
    );
  // Reservation metadata is large and only decides the currency of settlements
  // without a presentation_currency stamp, so only those read their reservation.
  const unstampedReservationIds = [
    ...new Set(
      ledgerSettlements.flatMap((row) =>
        row.reservationId && !('presentation_currency' in row.metadata) ? [row.reservationId] : [],
      ),
    ),
  ];
  const admissions = new Map<
    string,
    {
      meterId: string;
      metadata: Record<string, unknown>;
      admittedPlanId: BillingPlanId | null;
    }
  >();
  for (let i = 0; i < unstampedReservationIds.length; i += 1000) {
    const rows = await tx
      .select({
        id: billingUsageReservations.id,
        meterId: billingUsageReservations.meterId,
        metadata: billingUsageReservations.metadata,
        admittedPlanId: billingUsageReservations.admittedPlanId,
      })
      .from(billingUsageReservations)
      .where(
        and(
          eq(billingUsageReservations.teamId, teamId),
          inArray(billingUsageReservations.id, unstampedReservationIds.slice(i, i + 1000)),
        ),
      );
    for (const { id, ...admission } of rows) admissions.set(id, admission);
  }
  return ledgerSettlements.map((row) => {
    const admission = row.reservationId ? admissions.get(row.reservationId) : undefined;
    return admission?.meterId === row.meterId
      ? {
          ...row,
          reservationMetadata: admission.metadata,
          reservationAdmittedPlanId: admission.admittedPlanId,
        }
      : row;
  });
}

export function createBillingScope(deps: BillingScopeDeps) {
  const { db, teamId, userId, ensureMember, provider } = deps;

  const ensureAccount = () => ensureTeamBillingAccount(db, teamId);

  async function loadDashboard(options: {
    canManageBilling?: boolean | undefined;
    recordedCharges: boolean;
  }) {
    const dashboardRole = await ensureMember();
    await ensureAccount();
    return db.transaction(
      async (tx) => {
        const [account] = await tx
          .select()
          .from(teamBillingAccounts)
          .where(eq(teamBillingAccounts.teamId, teamId))
          .limit(1);
        if (!account) throw new Error('Billing account unavailable');
        const now = new Date();
        const commercial = resolveTeamCommercialTerms(account, now);
        const plan = PLAN_CATALOG[commercial.planId];
        const capacity = CAPACITY_BY_PLAN[commercial.planId];
        const ym = periodYm(now);
        const counters = await tx
          .select()
          .from(billingUsageCounters)
          .where(
            and(eq(billingUsageCounters.teamId, teamId), eq(billingUsageCounters.periodYm, ym)),
          );
        const byMeter = Object.fromEntries(
          counters.map((row) => [
            row.meterId,
            {
              nativeUnits: Number(row.nativeUnits),
              customerChargeCents: row.customerChargeCents,
              capEligibleChargeCents: row.capEligibleChargeCents,
            },
          ]),
        ) as Partial<
          Record<
            BillingMeterId,
            { nativeUnits: number; customerChargeCents: number; capEligibleChargeCents: number }
          >
        >;
        const storageMeter = byMeter.storage_gb_month;
        const liveStorageGb = storageGbFromBytes(
          await sumTeamStoredBytes(tx as unknown as Db, teamId),
        );
        // Period GB-month counters stay on `byMeter` for plan-cost preview.
        // Live GiB is display-only (usage meter, remaining, presentation).
        const displayMeters = {
          ...byMeter,
          storage_gb_month: {
            nativeUnits: liveStorageGb,
            customerChargeCents: storageMeter?.customerChargeCents ?? 0,
            capEligibleChargeCents: storageMeter?.capEligibleChargeCents ?? 0,
          },
        };
        const meteredSpendCents = countedSpendCents(counters, isSeatPricedTeamAccount(account));
        const utilization = spendCapUtilization(meteredSpendCents, account.spendCapCents);
        const freeRemaining = {
          ...freeAllowanceRemaining(displayMeters),
          ...(account.planId === 'free' || effectiveBillingPlanId(account) === 'free'
            ? {
                includedUsageCents: freeIncludedUsageRemainingCents(displayMeters),
              }
            : {}),
        };
        const canManageBilling = Boolean(
          options.canManageBilling && (dashboardRole === 'owner' || dashboardRole === 'admin'),
        );
        let restrictionReason:
          'email_unverified' | 'free_grant_elsewhere' | 'contact_owner' | null = null;
        if (account.planId === 'free' && account.billingState === 'restricted') {
          const [owner] = await tx
            .select({ emailVerified: users.emailVerified })
            .from(teamMembers)
            .innerJoin(users, eq(users.id, teamMembers.userId))
            .where(
              and(
                eq(teamMembers.teamId, teamId),
                eq(teamMembers.userId, userId),
                eq(teamMembers.role, 'owner'),
                isNull(teamMembers.removedAt),
              ),
            )
            .limit(1);
          if (!owner) restrictionReason = 'contact_owner';
          else if (!owner.emailVerified) restrictionReason = 'email_unverified';
          else {
            const [grant] = await tx
              .select({ assignedTeamId: billingFreeGrants.assignedTeamId })
              .from(billingFreeGrants)
              .where(and(eq(billingFreeGrants.userId, userId), isNull(billingFreeGrants.revokedAt)))
              .limit(1);
            if (grant?.assignedTeamId && grant.assignedTeamId !== teamId)
              restrictionReason = 'free_grant_elsewhere';
          }
        }

        const sidebar = deriveSidebarBillingSummary({
          planId: commercial.planId,
          canManageBilling,
          meteredSpendCents,
          spendCapCents: account.spendCapCents,
          includedDiscountRemainingCents: account.includedDiscountRemainingCents,
          freeRemaining,
        });
        const [memberCountRow] = await tx
          .select({
            activeMemberCount: sql<number>`count(*)::int`,
          })
          .from(teamMembers)
          .where(
            and(
              eq(teamMembers.teamId, teamId),
              isNull(teamMembers.removedAt),
              inArray(teamMembers.role, FULL_MEMBER_ROLES),
            ),
          );
        const activeMemberCount = memberCountRow?.activeMemberCount ?? 0;
        const nudge = deriveBillingNudge({
          planId: commercial.planId,
          canManageBilling,
          utilization,
          freeRemaining,
          meteredSpendCents,
          spendInUsd: isSeatPricedTeamAccount(account),
        });
        const chargeWindowStart =
          (commercial.planId === 'free' ? null : account.periodStartedAt) ??
          new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
        const presentationInput = {
          account,
          meters: displayMeters,
          meteredSpendCents,
          activeMembers: activeMemberCount,
          shadowBilling: accountUsesShadowBilling(account),
          now,
        };
        const presentation = canManageBilling
          ? buildBillingPresentationSummary(presentationInput)
          : null;
        if (presentation) applyBillingPresentationToSidebar(sidebar, presentation);
        const charges =
          presentation && options.recordedCharges
            ? recordedBillingCharges({
                ...presentationInput,
                settlements: await loadPresentationSettlements(
                  tx as unknown as Db,
                  teamId,
                  chargeWindowStart,
                ),
              })
            : null;
        const shadowBilling = accountUsesShadowBilling(account);
        return {
          presentation,
          charges,
          account: { ...account, shadowBilling },
          plan,
          capacity,
          freeAllowances: FREE_ALLOWANCES,
          freeRemaining,
          utilization,
          nudge,
          sidebar,
          restrictionReason,
          periodYm: ym,
          meters: displayMeters,
          meteredSpendCents,
          activeMemberCount,
          /** True when live charges would block the next costly action. */
          costBearingPaused: compSuppressesPolarCharges(account)
            ? compCostBearingPaused({
                billingState: account.billingState,
                shadowBilling,
                entitlementsPlanId: commercial.planId,
                spendCapCents: account.spendCapCents,
                meteredSpendCents,
                freeAllowanceExhausted: (freeRemaining.includedUsageCents ?? Infinity) <= 0,
              })
            : account.planId === 'team' && account.teamSeatTerms
              ? !billingStateAllowsReservation(account.billingState) ||
                !account.periodEndsAt ||
                account.periodEndsAt <= now ||
                (account.includedDiscountRemainingCents <= 0 &&
                  meteredSpendCents >= account.spendCapCents)
              : costBearingPausedFromAccount({
                  planId: commercial.planId,
                  billingState: account.billingState,
                  shadowBilling,
                  spendCapCents: account.spendCapCents,
                  meteredSpendCents,
                  freeRemaining,
                }),
        };
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    );
  }

  return {
    async isExistingTeam() {
      await ensureMember();
      const [row] = await db
        .select({ id: teams.id })
        .from(teams)
        .where(eq(teams.id, teamId))
        .limit(1);
      return Boolean(row);
    },

    async getAccount() {
      await ensureMember();
      return ensureAccount();
    },

    async getCapacityUsage() {
      await ensureMember();
      const account = await ensureAccount();
      return getTeamCapacityUsage({
        db,
        teamId,
        planId: effectiveBillingPlanId(account),
      });
    },

    /** Usage reports are limited to owners and admins. */
    async getDailyUsage() {
      await ensureMember('admin');
      return loadDailyUsage(db, teamId, new Date());
    },

    /** The billing dashboard, with recorded charges summed from the period's settlements. */
    async getDashboard(options?: { canManageBilling?: boolean }) {
      const { presentation, charges, ...dashboard } = await loadDashboard({
        canManageBilling: options?.canManageBilling,
        recordedCharges: true,
      });
      const full: BillingPresentation | null =
        presentation && charges ? { ...presentation, charges } : null;
      return { presentation: full, ...dashboard };
    },

    /**
     * The dashboard without recorded charges, for the app shell and Home. It skips the
     * settlement scan, which grows with every billed operation in the period; every
     * other field matches `getDashboard`.
     */
    async getDashboardSummary(options?: { canManageBilling?: boolean }) {
      const { charges: _charges, ...dashboard } = await loadDashboard({
        canManageBilling: options?.canManageBilling,
        recordedCharges: false,
      });
      return dashboard;
    },

    async countActiveFullMembers(): Promise<number> {
      await ensureMember();
      const [row] = await db
        .select({ count: sql<number>`count(*)::int` })
        .from(teamMembers)
        .where(
          and(
            eq(teamMembers.teamId, teamId),
            isNull(teamMembers.removedAt),
            inArray(teamMembers.role, FULL_MEMBER_ROLES),
          ),
        );
      return row?.count ?? 0;
    },

    async setSpendCap(spendCapCents: number) {
      await ensureMember('admin');
      if (!Number.isInteger(spendCapCents) || spendCapCents < 0) {
        throw new Error('spendCapCents must be a non-negative integer');
      }
      await ensureAccount();
      return db.transaction(async (tx) => {
        const [account] = await tx
          .select()
          .from(teamBillingAccounts)
          .where(eq(teamBillingAccounts.teamId, teamId))
          .limit(1)
          .for('update');
        if (!account) throw new Error('Failed to update spend cap');
        if (compSuppressesPolarCharges(account)) {
          throw new Error('Spend cap on a comped workspace is set by Timeline operators.');
        }
        const restoredState =
          spendCapCents > 0
            ? restoredPaidBillingStateAfterWalletOrCapRecovery({
                planId: account.planId,
                billingState: account.billingState,
              })
            : null;
        const [row] = await tx
          .update(teamBillingAccounts)
          .set({
            spendCapCents,
            ...(restoredState ? { billingState: restoredState } : {}),
            updatedAt: new Date(),
          })
          .where(eq(teamBillingAccounts.teamId, teamId))
          .returning();
        if (!row) throw new Error('Failed to update spend cap');
        return row;
      });
    },

    /**
     * Claim the person-level Free grant for this team (idempotent). Extra
     * workspaces created by the same user do not receive a second grant.
     */
    async claimFreeGrant() {
      await ensureMember('owner');
      await ensureAccount();
      const existing = await db
        .select()
        .from(billingFreeGrants)
        .where(
          and(eq(billingFreeGrants.userId, userId), sql`${billingFreeGrants.revokedAt} IS NULL`),
        )
        .limit(1);
      if (existing[0]) {
        if (existing[0].assignedTeamId && existing[0].assignedTeamId !== teamId) {
          return {
            ok: false as const,
            reason: 'free_grant_elsewhere' as const,
            grant: existing[0],
          };
        }
        if (!existing[0].assignedTeamId) {
          const [updated] = await db
            .update(billingFreeGrants)
            .set({ assignedTeamId: teamId })
            .where(
              and(
                eq(billingFreeGrants.id, existing[0].id),
                isNull(billingFreeGrants.assignedTeamId),
              ),
            )
            .returning();
          if (!updated) {
            const [raced] = await db
              .select()
              .from(billingFreeGrants)
              .where(
                and(
                  eq(billingFreeGrants.userId, userId),
                  sql`${billingFreeGrants.revokedAt} IS NULL`,
                ),
              )
              .limit(1);
            if (raced?.assignedTeamId && raced.assignedTeamId !== teamId) {
              return {
                ok: false as const,
                reason: 'free_grant_elsewhere' as const,
                grant: raced,
              };
            }
            if (raced?.assignedTeamId === teamId) {
              return { ok: true as const, grant: raced };
            }
            throw new Error('Failed to assign free grant');
          }
          return { ok: true as const, grant: updated };
        }
        return { ok: true as const, grant: existing[0] };
      }
      const [created] = await db
        .insert(billingFreeGrants)
        .values({ userId, assignedTeamId: teamId })
        .onConflictDoNothing({
          target: billingFreeGrants.userId,
          where: sql`${billingFreeGrants.revokedAt} IS NULL`,
        })
        .returning();
      if (created) return { ok: true as const, grant: created };
      const [raced] = await db
        .select()
        .from(billingFreeGrants)
        .where(
          and(eq(billingFreeGrants.userId, userId), sql`${billingFreeGrants.revokedAt} IS NULL`),
        )
        .limit(1);
      if (raced?.assignedTeamId && raced.assignedTeamId !== teamId) {
        return {
          ok: false as const,
          reason: 'free_grant_elsewhere' as const,
          grant: raced,
        };
      }
      if (!raced) throw new Error('Failed to assign free grant');
      return { ok: true as const, grant: raced };
    },

    /**
     * Reserve worst-case customer charge before provider work. Fail-closed for
     * costly paths when the account cannot afford the reservation (unless
     * shadow billing is on — then we record but do not block).
     */
    async getVisionBudget() {
      await ensureMember('owner');
      const account = await ensureAccount();
      const usage = await loadVisionBudgetUsage(db, teamId, new Date());
      return {
        capCents: account.visionBudgetCents,
        estimateCents: VISION_BUDGET_ESTIMATE_CENTS,
        ...usage,
      };
    },

    async setVisionBudget(capCents: number | null) {
      await ensureMember('owner');
      if (
        capCents !== null &&
        (!Number.isInteger(capCents) || capCents < 0 || capCents > 100_000_000)
      ) {
        throw new Error('Invalid OCR budget');
      }
      await ensureAccount();
      await db
        .update(teamBillingAccounts)
        .set({ visionBudgetCents: capCents, updatedAt: new Date() })
        .where(eq(teamBillingAccounts.teamId, teamId));
    },

    async reserve(input: BillingReservationInput) {
      await ensureMember();
      await expireStaleBillingReservations({ db, teamId });
      const account = await ensureAccount();
      if (account.securityState === 'suspended' || account.securityState === 'terminated') {
        return { ok: false as const, code: 'security_blocked' as const };
      }
      const isAskTurn =
        input.operationId.startsWith('ask:') || input.metadata?.operation_class === 'agent_ask';
      const expiresAt = new Date(Date.now() + (input.ttlMs ?? 15 * 60_000));

      const outcome = await db.transaction(async (tx) => {
        const [lockedRow] = await tx
          .select()
          .from(teamBillingAccounts)
          .where(eq(teamBillingAccounts.teamId, teamId))
          .limit(1)
          .for('update');
        if (!lockedRow) throw new Error('Missing billing account');
        if (lockedRow.securityState === 'suspended' || lockedRow.securityState === 'terminated') {
          return { kind: 'reject' as const, code: 'security_blocked' as const };
        }
        const rolled = await rollIncludedDiscountIfElapsed(tx, lockedRow, new Date());
        const locked = rolled.account;
        const [existingReservation] = await tx
          .select()
          .from(billingUsageReservations)
          .where(
            and(
              eq(billingUsageReservations.teamId, teamId),
              eq(billingUsageReservations.operationId, input.operationId),
            ),
          )
          .limit(1)
          .for('update');
        const reuseCompletedProviderWork = async (
          row: typeof billingUsageReservations.$inferSelect,
        ) => {
          if (!reservationKeepsProviderResult(row.metadata)) return null;
          if (row.state === 'reserved') return row;
          const [revived] = await tx
            .update(billingUsageReservations)
            .set({ state: 'reserved', updatedAt: new Date() })
            .where(
              and(
                eq(billingUsageReservations.id, row.id),
                inArray(billingUsageReservations.state, ['expired', 'released']),
              ),
            )
            .returning();
          return revived ?? null;
        };
        if (existingReservation?.state === 'settled') {
          return { kind: 'already_settled' as const, row: existingReservation };
        }
        // Completed inference may still need its downstream write retried. A
        // billing pause blocks new provider work, not replay of a stored result.
        // Membership and the locked security-state check above still apply.
        if (existingReservation?.metadata.provider_completed === true) {
          const completed = await reuseCompletedProviderWork(existingReservation);
          if (completed) return { kind: 'reused' as const, row: completed };
        }
        if (!billingStateAllowsReservation(locked.billingState)) {
          return { kind: 'reject' as const, code: 'usage_limit_reached' as const };
        }
        if (existingReservation) {
          const completed = await reuseCompletedProviderWork(existingReservation);
          if (completed) return { kind: 'reused' as const, row: completed };
        }
        if (
          existingReservation?.state === 'reserved' &&
          existingReservation.expiresAt.getTime() > Date.now()
        ) {
          return { kind: 'reused' as const, row: existingReservation };
        }
        if (input.metadata?.operation_class === 'vision' && locked.visionBudgetCents !== null) {
          const usage = await loadVisionBudgetUsage(tx, teamId, new Date());
          if (
            usage.spentCents + usage.reservedCents + VISION_BUDGET_ESTIMATE_CENTS >
            locked.visionBudgetCents
          ) {
            throw new VisionBudgetDeferredError();
          }
          input.metadata.vision_budget_enforced = true;
        }
        const entitlementsPlanId = effectiveBillingPlanId(locked);
        const commercial = resolveTeamCommercialTerms(locked);
        const comped = compSuppressesPolarCharges(locked);
        const enterpriseContract = contractualEnterpriseAccount(locked);
        if (isAskTurn) {
          const agentTurnCap = CAPACITY_BY_PLAN[entitlementsPlanId].agentTurnsPerMonth;
          if (agentTurnCap !== null) {
            const periodStart = new Date(
              Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1),
            );
            const [turnRow] = await tx
              .select({ n: sql<number>`count(*)::int` })
              .from(billingUsageReservations)
              .where(
                and(
                  eq(billingUsageReservations.teamId, teamId),
                  askTurnCountsTowardAllowance(),
                  gte(billingUsageReservations.createdAt, periodStart),
                ),
              );
            if ((turnRow?.n ?? 0) >= agentTurnCap) {
              return { kind: 'reject' as const, code: 'usage_limit_reached' as const };
            }
          }
        }

        const admissionStartedAt = new Date();
        const ym = periodYm(admissionStartedAt);
        const countersTx = await tx
          .select()
          .from(billingUsageCounters)
          .where(
            and(eq(billingUsageCounters.teamId, teamId), eq(billingUsageCounters.periodYm, ym)),
          );
        const pending = (
          await tx
            .select()
            .from(billingUsageReservations)
            .where(
              and(
                eq(billingUsageReservations.teamId, teamId),
                eq(billingUsageReservations.state, 'reserved'),
              ),
            )
        ).filter((row) => row.operationId !== input.operationId);
        const costlyWorkerCap = CAPACITY_BY_PLAN[entitlementsPlanId].costlyWorkerConcurrency;
        // In-flight worker slots are concurrency, not a monthly allowance.
        if (
          costlyWorkerCap !== null &&
          (input.meterId === 'ai' || input.metadata?.website_crawl === true) &&
          reservationWorkerSource(input.metadata) === 'worker'
        ) {
          const inFlight = pending.filter(
            (row) =>
              (row.meterId === 'ai' || row.metadata.website_crawl === true) &&
              reservationWorkerSource(row.metadata) === 'worker',
          ).length;
          if (inFlight >= costlyWorkerCap) {
            return { kind: 'reject' as const, code: 'costly_worker_busy' as const };
          }
        }
        const byMeter = Object.fromEntries(
          countersTx.map((row) => [
            row.meterId,
            {
              nativeUnits: Number(row.nativeUnits),
              customerChargeCents: row.customerChargeCents,
            },
          ]),
        ) as Partial<Record<BillingMeterId, { nativeUnits: number; customerChargeCents: number }>>;
        const metersForAdmission = metersPlusPendingReservations(byMeter, pending, ym);
        const seatTerms = entitlementsPlanId === 'team' ? locked.teamSeatTerms : null;
        const seatBilling = seatTerms !== null;
        const enterpriseUsageTarget = confirmedUsdEnterpriseUsageTarget(locked);
        const usdUsage = seatBilling || enterpriseUsageTarget !== null;
        const bundledInfrastructure =
          (enterpriseUsageTarget !== null || !enterpriseContract) &&
          bundledInfrastructureMeter(entitlementsPlanId, input.meterId, usdUsage);
        if (
          seatBilling &&
          (input.meterId === 'ai' || input.meterId === 'recall_minutes') &&
          (!locked.periodEndsAt || locked.periodEndsAt <= admissionStartedAt)
        ) {
          return { kind: 'reject' as const, code: 'usage_limit_reached' as const };
        }
        const priceAdmission = (nativeUnits: number, listChargeCents: number) => {
          if (bundledInfrastructure) return 0;
          if (input.meterId === 'ai') {
            // Keep fractional allowance units, but round payable holds up only
            // after discounts so small calls cannot bypass a paid spend cap.
            const billableUnits = Math.max(0, nativeUnits, listChargeCents);
            const discount = commercial.meteredDiscountPercent ?? 0;
            return Math.ceil(
              (billableUnits * (100 - discount)) / (usdUsage ? 100 * BILLING_EUR_PER_USD : 100),
            );
          }
          return applyMeteredDiscountCents(
            Math.max(0, listChargeCents),
            commercial.meteredDiscountPercent,
          );
        };
        const pendingDiscount = pending.reduce(
          (sum, row) => sum + pendingDiscountReservedCentsInWindow(row, locked.periodStartedAt),
          0,
        );
        const remainingDiscount = Math.max(
          0,
          locked.includedDiscountRemainingCents - pendingDiscount,
        );
        const spendBeforeAdmission =
          countedSpendCents(countersTx, seatBilling) +
          pending.reduce(
            (sum, row) =>
              sum +
              (countsTowardSpendCap(row.meterId, seatBilling)
                ? pendingCapEligibleChargeCentsInPeriod(row, ym)
                : 0),
            0,
          );
        const inFreeNativeAllowance = entitlementsPlanId === 'free' && !enterpriseContract;
        let requestedUnits: number;
        let listChargeCents: number;
        if (input.fitRecallToBudget) {
          let minutes = MEETING_MAX_DURATION_MINUTES_BY_PLAN[entitlementsPlanId];
          if (inFreeNativeAllowance) {
            const available = freeIncludedUsageRemainingCents(metersForAdmission);
            minutes = Math.min(minutes, Math.floor(available / OVERAGE_RATES.recallCentsPerMinute));
          }
          if (seatBilling) {
            const available =
              remainingDiscount + Math.max(0, locked.spendCapCents - spendBeforeAdmission);
            while (minutes > 0 && priceAdmission(minutes, recallChargeCents(minutes)) > available) {
              minutes -= 1;
            }
          }
          if (minutes === 0) {
            return {
              kind: 'reject' as const,
              code: seatBilling
                ? ('spend_cap_reached' as const)
                : ('free_allowance_reached' as const),
            };
          }
          requestedUnits = minutes;
          listChargeCents = recallChargeCents(minutes);
        } else {
          requestedUnits = input.reservedNativeUnits;
          listChargeCents = input.reservedChargeCents;
          if (input.fitAiToFreeAllowance && input.meterId === 'ai' && inFreeNativeAllowance) {
            // Rounded down so the hold never reads as a fraction over what is left.
            const available =
              Math.floor(
                freeIncludedUsageRemainingCents(metersForAdmission) * BILLING_EUR_PER_USD * 1e6,
              ) / 1e6;
            if (available > 0) {
              requestedUnits = Math.min(requestedUnits, available);
              listChargeCents = Math.min(listChargeCents, available);
            }
          }
        }
        const sourceCapacity = CAPACITY_BY_PLAN[entitlementsPlanId].acceptedSourcesPerMonth;
        if (
          input.meterId === 'accepted_sources' &&
          sourceCapacity !== null &&
          (metersForAdmission.accepted_sources?.nativeUnits ?? 0) + requestedUnits > sourceCapacity
        )
          return { kind: 'reject' as const, code: 'usage_limit_reached' as const };
        const reservedUnits = Math.max(0, requestedUnits);
        const unitsThisMonth = pendingNativeUnitsInPeriod(
          {
            meterId: input.meterId,
            createdAt: admissionStartedAt,
            reservedNativeUnits: reservedUnits,
          },
          ym,
        );
        // AI is instantaneous and its allowance uses fractional cents. Keep
        // that precision here; payable holds are rounded in priceAdmission.
        const listThisMonth =
          input.meterId === 'ai' || reservedUnits <= 0
            ? Math.max(0, listChargeCents)
            : scaleChargeCents(listChargeCents, unitsThisMonth, reservedUnits);

        if (inFreeNativeAllowance) {
          const pooledMeter = input.meterId === 'ai' || input.meterId === 'recall_minutes';
          const pooledRequestCents =
            input.meterId === 'ai'
              ? Math.max(listThisMonth, unitsThisMonth) / BILLING_EUR_PER_USD
              : recallChargeCents(unitsThisMonth);
          if (
            pooledMeter &&
            pooledRequestCents > freeIncludedUsageRemainingCents(metersForAdmission)
          ) {
            return { kind: 'reject' as const, code: 'free_allowance_reached' as const };
          }
          const allowance = pooledMeter
            ? null
            : freeAllowanceConsumedForMeter(input.meterId, metersForAdmission);
          if (allowance) {
            const next =
              allowance.unit === 'cents'
                ? // AI native units preserve sub-cent budgets; invoice rounding
                  // must not admit a call that exceeds the remaining allowance.
                  allowance.consumed + Math.max(listThisMonth, unitsThisMonth)
                : allowance.consumed + unitsThisMonth;
            if (next > allowance.limit) {
              return { kind: 'reject' as const, code: 'free_allowance_reached' as const };
            }
          }
        }

        const billableChargeCents = priceAdmission(reservedUnits, listChargeCents);
        const billableThisMonth =
          unitsThisMonth >= reservedUnits
            ? billableChargeCents
            : priceAdmission(unitsThisMonth, listThisMonth);
        const invoiceBillableChargeCents = inFreeNativeAllowance ? 0 : billableChargeCents;
        const { invoiceCents, discountCents } = splitDiscountAndWallet({
          chargeCents: invoiceBillableChargeCents,
          includedDiscountRemainingCents: remainingDiscount,
          meterId: input.meterId,
        });
        const walletLockCents = 0;
        const actorUserId =
          userId === BILLING_SYSTEM_USER_ID ? (existingReservation?.actorUserId ?? null) : userId;
        const reservationMetadata = {
          ...(input.metadata ?? {}),
          ...(input.fitRecallToBudget ? { reserved_minutes: requestedUnits } : {}),
          pending_failed_attempts: undefined,
          pending_failed_attempt_settlement: undefined,
          admitted_metered_discount_percent: commercial.meteredDiscountPercent ?? 0,
          bundled_infrastructure_at_admission: bundledInfrastructure,
          enterprise_usage_target_at_admission: enterpriseUsageTarget,
          team_seat_pricing_at_admission: seatTerms
            ? {
                includedUsageCents: seatTerms.includedUsageCents,
                periodStartedAt: locked.periodStartedAt?.toISOString() ?? null,
                periodEndsAt: locked.periodEndsAt?.toISOString() ?? null,
                subscriptionId: locked.polarSubscriptionId,
              }
            : null,
          team_overage_cap_at_admission: seatBilling ? locked.spendCapCents : 0,
          list_charge_cents: listChargeCents,
          metered_charge_cents: billableChargeCents,
          billable_charge_cents: invoiceBillableChargeCents,
          discount_reserved_cents: discountCents,
          invoice_reserved_cents: invoiceCents,
          wallet_lock_cents: walletLockCents,
          cap_eligible_reserved_cents: capEligibleCustomerChargeCents({
            entitlementsPlanId,
            comped,
            enterpriseContract,
            chargeCents: enterpriseUsageTarget
              ? 0
              : seatBilling
                ? invoiceCents
                : billableChargeCents,
          }),
        };

        const enforceSpendCap = seatBilling
          ? invoiceCents > 0
          : localChargeSpendCapApplies({
              shadowBilling: accountUsesShadowBilling(locked),
              comped,
              enterpriseContract,
              entitlementsPlanId,
            }) && billableChargeCents > 0;
        if (enforceSpendCap) {
          const periodSpend =
            spendBeforeAdmission +
            capEligibleCustomerChargeCents({
              entitlementsPlanId,
              comped,
              enterpriseContract,
              chargeCents: seatBilling ? invoiceCents : billableThisMonth,
            });
          if (periodSpend > locked.spendCapCents) {
            return { kind: 'reject' as const, code: 'spend_cap_reached' as const };
          }
        }

        const [created] = await tx
          .insert(billingUsageReservations)
          .values({
            teamId,
            operationId: input.operationId,
            meterId: input.meterId,
            reservedNativeUnits: String(requestedUnits),
            reservedChargeCents: invoiceCents,
            admittedPlanId: entitlementsPlanId,
            actorUserId,
            expiresAt,
            metadata: reservationMetadata,
          })
          .onConflictDoNothing()
          .returning();

        const lockWallet = async (cents: number) => {
          if (cents <= 0) return;
          await tx
            .update(teamBillingAccounts)
            .set({
              reservedBalanceCents: sql`${teamBillingAccounts.reservedBalanceCents} + ${cents}`,
              updatedAt: new Date(),
            })
            .where(eq(teamBillingAccounts.teamId, teamId));
        };

        if (created) {
          await lockWallet(walletLockCents);
          return { kind: 'created' as const, row: created };
        }

        const [existing] = await tx
          .select()
          .from(billingUsageReservations)
          .where(
            and(
              eq(billingUsageReservations.teamId, teamId),
              eq(billingUsageReservations.operationId, input.operationId),
            ),
          )
          .limit(1)
          .for('update');
        if (!existing) throw new Error('Reservation conflict without existing row');
        if (existing.state === 'settled') {
          return { kind: 'already_settled' as const, row: existing };
        }
        const completed = await reuseCompletedProviderWork(existing);
        if (completed) return { kind: 'reused' as const, row: completed };
        if (existing.state === 'reserved' && existing.expiresAt.getTime() > Date.now()) {
          return { kind: 'reused' as const, row: existing };
        }

        if (existing.state === 'reserved') {
          const oldLock = walletLockCentsFromMetadata(existing.metadata);
          if (oldLock > 0) {
            await tx
              .update(teamBillingAccounts)
              .set({
                reservedBalanceCents: sql`GREATEST(0, ${teamBillingAccounts.reservedBalanceCents} - ${oldLock})`,
                updatedAt: new Date(),
              })
              .where(eq(teamBillingAccounts.teamId, teamId));
          }
        }

        const preservedFailedAttempts = failedAttemptSettlementMetadata(existing.metadata);
        const [reactivated] = await tx
          .update(billingUsageReservations)
          .set({
            meterId: input.meterId,
            reservedNativeUnits: String(requestedUnits),
            reservedChargeCents: invoiceCents,
            admittedPlanId: entitlementsPlanId,
            actorUserId,
            state: 'reserved',
            expiresAt,
            metadata: preservedFailedAttempts
              ? { ...reservationMetadata, ...preservedFailedAttempts }
              : reservationMetadata,
            createdAt: new Date(),
            updatedAt: new Date(),
          })
          .where(
            and(
              eq(billingUsageReservations.id, existing.id),
              inArray(billingUsageReservations.state, ['reserved', 'released', 'expired']),
            ),
          )
          .returning();
        if (!reactivated) {
          const [raced] = await tx
            .select()
            .from(billingUsageReservations)
            .where(eq(billingUsageReservations.id, existing.id))
            .limit(1);
          if (raced?.state === 'settled') {
            return { kind: 'already_settled' as const, row: raced };
          }
          if (raced?.state === 'reserved') {
            return { kind: 'reused' as const, row: raced };
          }
          throw new Error('Failed to replace finalized reservation');
        }
        await lockWallet(walletLockCents);
        return { kind: 'created' as const, row: reactivated };
      });

      if (outcome.kind === 'reject') {
        return { ok: false as const, code: outcome.code };
      }
      const row = outcome.row;
      const failedAdmission = failedAiAdmissionSchema.safeParse({
        planId: row.admittedPlanId,
        actorUserId: row.actorUserId,
        meteredDiscountPercent: row.metadata.admitted_metered_discount_percent,
        seatPricing: row.metadata.team_seat_pricing_at_admission,
        enterpriseUsageTarget: row.metadata.enterprise_usage_target_at_admission ?? undefined,
        overageCapCents: row.metadata.team_overage_cap_at_admission,
      }).data;
      const usageAt = row.createdAt.toISOString();
      const result = {
        ok: true as const,
        reservation: row,
        // Capture the admission by value before the provider runs. A renewed
        // reservation under the same operation id may carry different terms.
        async recordFailedAiAttempt(input: {
          openRouterUsd: number;
          operationClass: string;
          billable: boolean;
          model?: string;
          source?: string;
          deliverySurface?: string;
        }) {
          if (row.meterId !== 'ai') throw new Error('Failed AI attempt requires an AI reservation');
          await db.transaction(async (tx) => {
            const [parent] = await tx
              .select({ metadata: billingUsageReservations.metadata })
              .from(billingUsageReservations)
              .where(
                and(
                  eq(billingUsageReservations.id, row.id),
                  eq(billingUsageReservations.teamId, teamId),
                ),
              )
              .limit(1)
              .for('update');
            if (!parent) throw new Error('Missing failed AI attempt reservation');
            const attempts = pendingFailedAiAttempts(parent.metadata);
            const prefix = `${row.operationId}:failed:`;
            const prior = await tx
              .select({ operationId: billingUsageLedger.operationId })
              .from(billingUsageLedger)
              .where(
                and(
                  eq(billingUsageLedger.teamId, teamId),
                  sql`starts_with(${billingUsageLedger.operationId}, ${prefix})`,
                ),
              );
            const issued = new Set([
              ...prior.map((attempt) => attempt.operationId),
              ...attempts.map((attempt) => attempt.operation_id),
            ]);
            const patch = JSON.stringify({
              pending_failed_attempt_settlement: true,
              pending_failed_attempts: [
                ...attempts,
                {
                  operation_id: `${prefix}${issued.size + 1}`,
                  openrouter_usd: input.openRouterUsd,
                  usage_at: usageAt,
                  operation_class: input.operationClass,
                  billable: input.billable,
                  model: input.model,
                  source: input.source,
                  delivery_surface: input.deliverySurface,
                  admitted_metered_discount_percent: failedAdmission?.meteredDiscountPercent,
                  billing_admission: failedAdmission,
                },
              ],
            });
            await tx
              .update(billingUsageReservations)
              .set({
                metadata: sql`${billingUsageReservations.metadata} || ${patch}::jsonb`,
                updatedAt: new Date(),
              })
              .where(eq(billingUsageReservations.id, row.id));
          });
        },
      };
      return {
        ...result,
        reused: outcome.kind !== 'created',
        ...(outcome.kind === 'already_settled' ? { alreadySettled: true as const } : {}),
      };
    },

    async settle(input: {
      operationId: string;
      meterId: BillingMeterId;
      nativeUnits: number;
      customerChargeCents: number;
      providerCostCents?: number;
      billable?: boolean;
      nonBillableReason?: string;
      operationClass?: string;
      provider?: string;
      model?: string;
      source?: string;
      deliverySurface?: string;
      metadata?: Record<string, unknown>;
      /**
       * Price this settlement on a caller-selected plan. When omitted, the
       * reservation's admitted plan wins, then the plan in effect at the usage
       * instant. A recovered charge keeps the plan that admitted it.
       */
      pricingPlanId?: BillingPlanId;
      /**
       * Extra-member price of that historical plan, in cents per member-month.
       * Live settlement omits this and uses the current commercial rate.
       */
      pricingAdditionalMemberCents?: number | null;
      /** Historical member-day discount, resolved by the server from operator history. */
      pricingMemberDiscountPercent?: number | null;
      /** The server resolves the failed attempt from its owning AI reservation. */
      failedAiAttemptFor?: string;
      pricingPeriodYm?: string;
      /** When the usage happened. Backfills use this instead of reservation time. */
      usageAt?: Date;
      recallEndedAt?: Date;
    }) {
      await ensureMember();
      await ensureAccount();
      let settled:
        | {
            kind: 'done';
            duplicate: boolean;
            ledger: typeof billingUsageLedger.$inferSelect | null;
            planId: BillingPlanId;
            spendCapCents: number;
            usd?: boolean;
          }
        | undefined;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const written = await db.transaction(async (tx) => {
          const [lockedAccount] = await tx
            .select()
            .from(teamBillingAccounts)
            .where(eq(teamBillingAccounts.teamId, teamId))
            .limit(1)
            .for('update');
          if (!lockedAccount) throw new Error('Missing billing account');
          const now = new Date();
          const rolled = await rollIncludedDiscountIfElapsed(tx, lockedAccount, now);
          const account = rolled.account;
          const reservation = await tx
            .select()
            .from(billingUsageReservations)
            .where(
              and(
                eq(billingUsageReservations.teamId, teamId),
                eq(
                  billingUsageReservations.operationId,
                  input.failedAiAttemptFor ?? input.operationId,
                ),
              ),
            )
            .limit(1)
            .for('update');
          const [linkedReservation] = reservation;
          const failedAttempt =
            input.failedAiAttemptFor &&
            input.meterId === 'ai' &&
            linkedReservation?.meterId === 'ai'
              ? pendingFailedAiAttempts(linkedReservation.metadata).find(
                  (attempt) => attempt.operation_id === input.operationId,
                )
              : undefined;
          if (input.failedAiAttemptFor && !failedAttempt) {
            const [existing] = await tx
              .select()
              .from(billingUsageLedger)
              .where(
                and(
                  eq(billingUsageLedger.teamId, teamId),
                  eq(billingUsageLedger.operationId, input.operationId),
                ),
              )
              .limit(1);
            if (existing?.metadata.failed_attempt_for !== input.failedAiAttemptFor) {
              throw new Error('Missing stored failed AI attempt');
            }
            return {
              kind: 'done' as const,
              duplicate: true,
              ledger: existing,
              planId: effectiveBillingPlanId(account),
              spendCapCents: account.spendCapCents,
            };
          }
          const failedAdmission = failedAiAdmissionSchema.safeParse(
            failedAttempt?.billing_admission,
          ).data;
          const admission = input.failedAiAttemptFor ? undefined : linkedReservation;
          const admittedPlanId = failedAdmission?.planId ?? admission?.admittedPlanId;
          const pendingRecall =
            input.meterId === 'recall_minutes' &&
            admission?.meterId === 'recall_minutes' &&
            admission.metadata.pending_meter === 'recall_minutes'
              ? admission.metadata
              : undefined;
          const startedAt =
            input.usageAt ??
            (pendingRecall
              ? recallTimestamp.safeParse(pendingRecall.pending_started_at).data
              : undefined) ??
            admission?.createdAt ??
            now;
          const endedAt =
            input.recallEndedAt ??
            (pendingRecall
              ? recallTimestamp.safeParse(pendingRecall.pending_ended_at).data
              : undefined);
          const segments =
            input.pricingPeriodYm && input.meterId !== 'recall_minutes'
              ? [{ periodYm: input.pricingPeriodYm, nativeUnits: Math.max(0, input.nativeUnits) }]
              : settlementSegmentsForMeter({
                  meterId: input.meterId,
                  nativeUnits: input.nativeUnits,
                  startedAt,
                  ...(endedAt ? { endedAt } : {}),
                });
          const primaryYm = segments[0]?.periodYm ?? periodYm(startedAt);
          const uniquePeriods = [...new Set(segments.map((row) => row.periodYm))];
          const countersBeforeRows = await tx
            .select()
            .from(billingUsageCounters)
            .where(
              and(
                eq(billingUsageCounters.teamId, teamId),
                inArray(billingUsageCounters.periodYm, uniquePeriods),
              ),
            );
          const metersByPeriod = new Map<
            string,
            Partial<Record<BillingMeterId, { nativeUnits: number; customerChargeCents: number }>>
          >();
          for (const row of countersBeforeRows) {
            const current = metersByPeriod.get(row.periodYm) ?? {};
            current[row.meterId] = {
              nativeUnits: Number(row.nativeUnits),
              customerChargeCents: row.customerChargeCents,
            };
            metersByPeriod.set(row.periodYm, current);
          }
          const livePlanId = effectiveBillingPlanId(account);
          const entitlementsPlanId = await billingPlanIdForSettlement({
            db: tx,
            teamId,
            usageAt: startedAt,
            livePlanId,
            account,
            ...(!failedAttempt && input.pricingPlanId
              ? { explicitPlanId: input.pricingPlanId }
              : {}),
            ...(admittedPlanId ? { admittedPlanId } : {}),
          });
          const commercial = resolveTeamCommercialTerms(account);
          // Admission stamps this after caller metadata under the account lock.
          // Explicit zero prevents a later promotion from repricing completed work.
          const admittedDiscount =
            failedAdmission?.meteredDiscountPercent ??
            legacyFailedAiDiscountSchema.safeParse(failedAttempt?.admitted_metered_discount_percent)
              .data ??
            admission?.metadata.admitted_metered_discount_percent;
          const meteredDiscountPercent =
            input.meterId === 'member_days' && input.pricingMemberDiscountPercent !== undefined
              ? input.pricingMemberDiscountPercent
              : typeof admittedDiscount === 'number'
                ? admittedDiscount
                : entitlementsPlanId !== livePlanId
                  ? 0
                  : commercial.meteredDiscountPercent;
          const comped = compSuppressesPolarCharges(account);
          const enterpriseContract = contractualEnterpriseAccount(account);
          const retiredEnterpriseCharge =
            entitlementsPlanId === 'enterprise' && livePlanId !== 'enterprise';
          // member_days ignore the caller's customerChargeCents and recompute from
          // the commercial extra-member price so a custom rate cannot be bypassed.
          // A replay passes the historical plan's rate instead of the live price.
          const memberRateCents =
            input.pricingAdditionalMemberCents !== undefined
              ? Math.max(0, input.pricingAdditionalMemberCents ?? 0)
              : entitlementsPlanId !== livePlanId
                ? (PLAN_CATALOG[entitlementsPlanId].additionalMemberCents ?? 0)
                : (commercial.additionalMemberCents ?? 0);
          const admittedPricing = failedAdmission
            ? {
                bundled_infrastructure_at_admission: false,
                team_seat_pricing_at_admission: failedAdmission.seatPricing,
                enterprise_usage_target_at_admission: failedAdmission.enterpriseUsageTarget,
                team_overage_cap_at_admission: failedAdmission.overageCapCents,
              }
            : admission?.meterId === input.meterId &&
                (admission.admittedPlanId === entitlementsPlanId ||
                  (admission.admittedPlanId === null && !input.pricingPlanId))
              ? admission.metadata
              : undefined;
          const parsedSeatPricing = admittedTeamSeatPricingSchema.safeParse(
            admittedPricing?.team_seat_pricing_at_admission,
          );
          const seatPricing = parsedSeatPricing.data;
          const admittedBundle = admittedPricing?.bundled_infrastructure_at_admission;
          const admittedCap = admittedPricing?.team_overage_cap_at_admission;
          const liveSeatBilling = isSeatPricedTeamAccount(account);
          const legacyMemberDayOnSeatPlan = input.meterId === 'member_days' && liveSeatBilling;
          // Older rows can prove seat pricing through a positive seat-only cap or
          // bundled Team infrastructure. A zero cap alone identifies neither pricing mode.
          const admittedSeatBilling = parsedSeatPricing.success
            ? seatPricing !== null
            : admittedBundle === true || (typeof admittedCap === 'number' && admittedCap > 0);
          const historicalStorageSeatPricing =
            !admission &&
            input.meterId === 'storage_gb_month' &&
            input.pricingPeriodYm &&
            entitlementsPlanId === 'team'
              ? await historicalTeamSeatPricingOnDay({
                  db: tx,
                  teamId,
                  day: startedAt.toISOString().slice(0, 10),
                })
              : undefined;
          // Confirmed USD seats do not accrue daily member usage. Preserve
          // the legacy rate on replayed member-day facts.
          const seatBilling =
            input.meterId !== 'member_days' &&
            entitlementsPlanId === 'team' &&
            (admission || failedAdmission
              ? admittedSeatBilling
              : (historicalStorageSeatPricing ?? liveSeatBilling));
          const usesLiveEnterpriseTerms =
            entitlementsPlanId === 'enterprise' &&
            livePlanId === 'enterprise' &&
            enterpriseContract &&
            account.periodStartedAt &&
            startedAt >= account.periodStartedAt &&
            (!account.periodEndsAt || startedAt < account.periodEndsAt);
          const enterpriseUsageTarget =
            entitlementsPlanId !== 'enterprise'
              ? null
              : admission || failedAdmission
                ? (enterpriseUsageTargetSchema.safeParse(
                    admittedPricing?.enterprise_usage_target_at_admission,
                  ).data ?? null)
                : usesLiveEnterpriseTerms
                  ? confirmedUsdEnterpriseUsageTarget(account)
                  : null;
          const usdUsage = seatBilling || enterpriseUsageTarget !== null;
          const presentationCurrency = usdUsage
            ? 'USD'
            : entitlementsPlanId !== 'enterprise'
              ? 'EUR'
              : usesLiveEnterpriseTerms
                ? account.enterprisePlatformFeeCurrency
                : null;
          const needsAdmissionCap =
            seatBilling ||
            (entitlementsPlanId === 'team' && !parsedSeatPricing.success && admittedCap === 0);
          const matchesLiveSubscription =
            !seatPricing || seatPricing.subscriptionId === account.polarSubscriptionId;
          const admittedSeatAllowance =
            seatBilling && seatPricing?.periodStartedAt && seatPricing.periodEndsAt
              ? {
                  budgetCents: seatPricing.includedUsageCents,
                  periodStartedAt: new Date(seatPricing.periodStartedAt),
                  periodEndsAt: new Date(seatPricing.periodEndsAt),
                  matchesLiveSubscription,
                }
              : needsAdmissionCap && admittedPricing
                ? null
                : undefined;
          const historicalStorageBundled =
            !admission &&
            input.meterId === 'storage_gb_month' &&
            entitlementsPlanId === 'enterprise' &&
            (await historicalEnterpriseStorageBundledOnDay({
              db: tx,
              teamId,
              day: startedAt.toISOString().slice(0, 10),
            }));
          const bundledInfrastructure =
            typeof admittedBundle === 'boolean'
              ? admittedBundle
              : historicalStorageBundled === true ||
                ((enterpriseUsageTarget !== null || !enterpriseContract) &&
                  bundledInfrastructureMeter(entitlementsPlanId, input.meterId, usdUsage));
          const segmentCharges = segments.map((segment) => {
            const metersBefore = metersByPeriod.get(segment.periodYm) ?? {};
            const previousNative = metersBefore[input.meterId]?.nativeUnits ?? 0;
            const nextNative = previousNative + segment.nativeUnits;
            const listChargeCents =
              input.meterId === 'member_days'
                ? memberDayChargeDelta({
                    previousNativeUnits: previousNative,
                    nextNativeUnits: nextNative,
                    centsPerMemberMonth: memberRateCents,
                    daysInMonth: daysInPeriodYm(segment.periodYm),
                  })
                : cumulativeChargeDeltaCents({
                    meterId: input.meterId,
                    previousNativeUnits: previousNative,
                    nextNativeUnits: nextNative,
                  });
            const billableInput = {
              planId: entitlementsPlanId,
              meterId: input.meterId,
              centsPerMemberMonth: memberRateCents,
              daysInMonth: daysInPeriodYm(segment.periodYm),
            };
            const billableAt = (nativeUnits: number) =>
              cumulativeBillableChargeCents({
                ...billableInput,
                nativeUnits:
                  usdUsage && input.meterId === 'ai'
                    ? nativeUnits / BILLING_EUR_PER_USD
                    : nativeUnits,
              });
            const previousBillableCents = billableAt(previousNative);
            const nextBillableCents = billableAt(nextNative);
            const actualChargeCents = bundledInfrastructure
              ? 0
              : Math.max(
                  0,
                  applyMeteredDiscountCents(nextBillableCents, meteredDiscountPercent) -
                    applyMeteredDiscountCents(previousBillableCents, meteredDiscountPercent),
                );
            const capEligibleChargeCents = capEligibleCustomerChargeCents({
              entitlementsPlanId,
              comped,
              enterpriseContract,
              chargeCents:
                needsAdmissionCap ||
                retiredEnterpriseCharge ||
                enterpriseUsageTarget !== null ||
                (legacyMemberDayOnSeatPlan && segment.periodYm === periodYm(now))
                  ? 0
                  : actualChargeCents,
            });
            return {
              ...segment,
              listChargeCents,
              actualChargeCents,
              capEligibleChargeCents,
              metersBefore,
            };
          });
          const listChargeCents = segmentCharges.reduce((sum, row) => sum + row.listChargeCents, 0);
          const actualChargeCents = segmentCharges.reduce(
            (sum, row) => sum + row.actualChargeCents,
            0,
          );
          const freeAllowanceSettlement = entitlementsPlanId === 'free' && !enterpriseContract;
          const recallWindow =
            admittedSeatAllowance?.matchesLiveSubscription === false
              ? admittedSeatAllowance
              : account;
          const windowShares =
            input.meterId === 'recall_minutes'
              ? recallDiscountWindowShares({
                  startedAt,
                  ...(endedAt ? { endedAt } : {}),
                  nativeUnits: Math.max(0, input.nativeUnits),
                  periodStartedAt: recallWindow.periodStartedAt,
                  periodEndsAt: recallWindow.periodEndsAt,
                  segments: segmentCharges.map((row) => ({
                    periodYm: row.periodYm,
                    nativeUnits: row.nativeUnits,
                    actualChargeCents: row.actualChargeCents,
                  })),
                })
              : [];
          const splitRecallDiscount =
            windowShares.length > 1 ||
            (windowShares[0] && windowShares[0].usageAt.getTime() !== startedAt.getTime());
          let discountCents = 0;
          let invoiceCents = 0;
          let currentWindowDiscountCents = 0;
          let discountWindows:
            | {
                started_at: string;
                ends_at: string;
                discount_cents: number;
                invoice_cents: number;
                native_units: number;
              }[]
            | undefined;
          if (splitRecallDiscount) {
            discountWindows = [];
            let liveRemaining = account.includedDiscountRemainingCents;
            const historicalRemainingByWindow = new Map<number, number>();
            for (const share of windowShares) {
              const windowStart = share.windowStartedAt.getTime();
              const historicalDiscount =
                historicalRemainingByWindow.get(windowStart) ??
                (await includedDiscountCentsBeforeCurrentWindow({
                  db: tx,
                  teamId,
                  account,
                  usageAt: share.usageAt,
                  now,
                  pricingPlanId: entitlementsPlanId,
                  livePlanId,
                  ...(admittedSeatAllowance !== undefined ? { admittedSeatAllowance } : {}),
                }));
              const split = splitDiscountAndWallet({
                chargeCents: freeAllowanceSettlement ? 0 : share.chargeCents,
                includedDiscountRemainingCents: historicalDiscount ?? liveRemaining,
                meterId: input.meterId,
              });
              discountCents += split.discountCents;
              invoiceCents += split.invoiceCents;
              if (historicalDiscount === undefined) {
                currentWindowDiscountCents += split.discountCents;
                liveRemaining -= split.discountCents;
              } else {
                historicalRemainingByWindow.set(
                  windowStart,
                  historicalDiscount - split.discountCents,
                );
              }
              discountWindows.push({
                started_at: share.windowStartedAt.toISOString(),
                ends_at: share.windowEndsAt.toISOString(),
                discount_cents: split.discountCents,
                invoice_cents: split.invoiceCents,
                native_units: share.nativeUnits,
              });
            }
          } else {
            const historicalDiscount = await includedDiscountCentsBeforeCurrentWindow({
              db: tx,
              teamId,
              account,
              usageAt: startedAt,
              now,
              pricingPlanId: entitlementsPlanId,
              livePlanId,
              ...(admittedSeatAllowance !== undefined ? { admittedSeatAllowance } : {}),
            });
            const split = splitDiscountAndWallet({
              chargeCents: freeAllowanceSettlement ? 0 : actualChargeCents,
              includedDiscountRemainingCents:
                historicalDiscount ?? account.includedDiscountRemainingCents,
              meterId: input.meterId,
            });
            discountCents = split.discountCents;
            invoiceCents = split.invoiceCents;
            if (historicalDiscount === undefined) currentWindowDiscountCents = discountCents;
          }
          const capCountersBefore = countersBeforeRows.filter((row) =>
            countsTowardSpendCap(row.meterId, liveSeatBilling),
          );
          const invoicePeriodYm = needsAdmissionCap ? periodYm(now) : primaryYm;
          if (needsAdmissionCap) {
            const spent = capCountersBefore.reduce(
              (total, row) =>
                total + (row.periodYm === invoicePeriodYm ? row.capEligibleChargeCents : 0),
              0,
            );
            let room =
              seatBilling &&
              liveSeatBilling &&
              seatPricing &&
              matchesLiveSubscription &&
              input.billable !== false &&
              typeof admittedCap === 'number'
                ? Math.max(0, Math.min(admittedCap, account.spendCapCents) - spent)
                : 0;
            const collect = (usageAt: Date, candidate: number) => {
              if (
                periodYm(usageAt) !== invoicePeriodYm ||
                !account.periodStartedAt ||
                !account.periodEndsAt ||
                usageAt < account.periodStartedAt ||
                usageAt >= account.periodEndsAt
              )
                return 0;
              const charged = Math.min(room, candidate);
              room -= charged;
              return charged;
            };
            if (discountWindows && discountWindows.length > 0) {
              invoiceCents = 0;
              for (const [index, split] of discountWindows.entries()) {
                const share = windowShares[index];
                split.invoice_cents = share ? collect(share.usageAt, split.invoice_cents) : 0;
                invoiceCents += split.invoice_cents;
              }
            } else {
              invoiceCents = collect(startedAt, invoiceCents);
            }
            const current = segmentCharges.find((row) => row.periodYm === invoicePeriodYm);
            if (current) current.capEligibleChargeCents = invoiceCents;
          }
          const eventName = polarEventNameForMeter(input.meterId);
          const unitsToInvoice = polarCatalogUnitsForInvoiceCents(input.meterId, invoiceCents);
          const coverageInput = {
            eventName,
            polarCustomerId: account.polarCustomerId,
            shadowBilling: accountUsesShadowBilling(account),
            comped,
            billable: input.billable !== false,
            polarUnits: unitsToInvoice,
            invoiceCents,
          };
          const earlyDisposition = polarIngestDispositionBeforeCoverage(coverageInput);
          const liveEnterpriseTarget = confirmedUsdEnterpriseUsageTarget(account);
          const matchesEnterpriseTarget = enterpriseUsageTarget
            ? enterpriseUsageTarget.productId === liveEnterpriseTarget?.productId &&
              enterpriseUsageTarget.subscriptionId === liveEnterpriseTarget.subscriptionId
            : liveEnterpriseTarget === null &&
              (entitlementsPlanId !== 'enterprise' || livePlanId === 'enterprise');
          const coverage =
            earlyDisposition === null && !legacyMemberDayOnSeatPlan && matchesEnterpriseTarget
              ? cachedCoverageForPayableSettlement(provider, account.polarProductId)
              : { names: null as readonly string[] | null };
          if ('productId' in coverage) {
            return { kind: 'lookup' as const, productId: coverage.productId };
          }
          const disposition =
            earlyDisposition ??
            polarIngestDisposition({
              ...coverageInput,
              subscriptionCoversMeter:
                !legacyMemberDayOnSeatPlan &&
                matchesEnterpriseTarget &&
                polarSubscriptionCoversMeter({
                  planId: effectiveBillingPlanId(account),
                  billingState: account.billingState,
                  polarSubscriptionId: account.polarSubscriptionId,
                  polarProductId: account.polarProductId,
                  eventName,
                  products: polarPlanProductsFromEnv(),
                  pricedEventNames: coverage.names,
                }),
            });
          const polarIngestMetadata =
            disposition === 'not_required' || !eventName
              ? { polar_ingest_status: 'not_required' as const }
              : {
                  polar_ingest_status: 'pending' as const,
                  polar_ingest_name: eventName,
                  polar_ingest_units: unitsToInvoice,
                  polar_ingest_customer_id: teamId,
                  polar_ingest_operation_id: input.operationId,
                  polar_ingest_charge_cents: invoiceCents,
                  polar_ingest_meter: input.meterId,
                  polar_ingest_period_ym: invoicePeriodYm,
                  ...(disposition === 'hold'
                    ? { polar_ingest_block: POLAR_INGEST_BLOCK_MISSING_PRICE }
                    : {}),
                };

          const applyCharges = !accountUsesShadowBilling(account);
          const collectDiscount =
            currentWindowDiscountCents > 0 &&
            (applyCharges || seatBilling) &&
            !enterpriseContract &&
            !comped;
          const spendCapExceeded =
            localChargeSpendCapApplies({
              shadowBilling: !applyCharges,
              comped,
              enterpriseContract,
              entitlementsPlanId,
            }) &&
            currentPeriodSpendCapExceeded({
              currentPeriodYm: periodYm(now),
              spendCapCents: account.spendCapCents,
              segments: segmentCharges.map((row) => ({
                periodYm: row.periodYm,
                chargeCents: row.capEligibleChargeCents,
              })),
              counterChargeCents: capCountersBefore.map((row) => ({
                periodYm: row.periodYm,
                chargeCents: row.capEligibleChargeCents,
              })),
            });
          const freezeAccount = spendCapExceeded;

          const admittedActorUserId = failedAdmission?.actorUserId;
          const [failedActor] = admittedActorUserId
            ? await tx
                .select({ id: users.id })
                .from(users)
                .where(eq(users.id, admittedActorUserId))
                .for('key share')
            : [];
          const [ledgerRow] = await tx
            .insert(billingUsageLedger)
            .values({
              teamId,
              operationId: input.operationId,
              kind: 'settlement',
              meterId: input.meterId,
              nativeUnits: String(input.nativeUnits),
              providerCostCents: input.providerCostCents ?? null,
              customerChargeCents: actualChargeCents,
              billable: input.billable ?? true,
              nonBillableReason: input.nonBillableReason ?? null,
              operationClass: input.operationClass ?? null,
              provider: input.provider ?? null,
              model: input.model ?? null,
              actorUserId: failedAdmission
                ? (failedActor?.id ?? null)
                : (linkedReservation?.actorUserId ??
                  (userId === BILLING_SYSTEM_USER_ID ? null : userId)),
              source: input.source ?? null,
              deliverySurface: input.deliverySurface ?? null,
              reservationId: linkedReservation?.id ?? null,
              metadata: {
                ...(input.metadata ?? {}),
                ...(input.failedAiAttemptFor
                  ? { failed_attempt_for: input.failedAiAttemptFor }
                  : {}),
                ...(input.pricingPlanId ||
                entitlementsPlanId !== livePlanId ||
                entitlementsPlanId === 'enterprise' ||
                seatBilling
                  ? { pricing_plan_id: entitlementsPlanId }
                  : {}),
                ...(input.pricingPeriodYm ? { pricing_period_ym: input.pricingPeriodYm } : {}),
                presentation_comped: comped,
                presentation_currency: presentationCurrency,
                polar_ingest_enterprise_target: enterpriseUsageTarget ?? undefined,
                presentation_chargeable:
                  !comped && !accountUsesShadowBilling(account) && input.billable !== false,
                usage_at: startedAt.toISOString(),
                ...(input.meterId === 'recall_minutes'
                  ? {
                      usage_ended_at: endedAt && endedAt > startedAt ? endedAt.toISOString() : null,
                    }
                  : {}),
                list_charge_cents: listChargeCents,
                discount_cents: discountCents,
                invoice_cents: invoiceCents,
                ...(discountWindows ? { discount_windows: discountWindows } : {}),
                cap_eligible_cents: segmentCharges.reduce(
                  (sum, row) => sum + row.capEligibleChargeCents,
                  0,
                ),
                ...(segmentCharges.length > 1
                  ? {
                      period_segments: segmentCharges.map((row) => ({
                        period_ym: row.periodYm,
                        native_units: row.nativeUnits,
                        customer_charge_cents: row.actualChargeCents,
                      })),
                    }
                  : {}),
                ...polarIngestMetadata,
              },
            })
            .onConflictDoNothing()
            .returning();

          if (!ledgerRow) {
            const [existingLedger] = await tx
              .select()
              .from(billingUsageLedger)
              .where(
                and(
                  eq(billingUsageLedger.teamId, teamId),
                  eq(billingUsageLedger.operationId, input.operationId),
                ),
              )
              .limit(1);
            return {
              kind: 'done' as const,
              duplicate: true as const,
              ledger: existingLedger ?? null,
              planId: effectiveBillingPlanId(account),
              spendCapCents: account.spendCapCents,
            };
          }

          for (const segment of segmentCharges) {
            await tx
              .insert(billingUsageCounters)
              .values({
                teamId,
                periodYm: segment.periodYm,
                meterId: input.meterId,
                nativeUnits: String(segment.nativeUnits),
                customerChargeCents: segment.actualChargeCents,
                capEligibleChargeCents: segment.capEligibleChargeCents,
              })
              .onConflictDoUpdate({
                target: [
                  billingUsageCounters.teamId,
                  billingUsageCounters.periodYm,
                  billingUsageCounters.meterId,
                ],
                set: {
                  nativeUnits: sql`${billingUsageCounters.nativeUnits} + ${String(segment.nativeUnits)}`,
                  customerChargeCents: sql`${billingUsageCounters.customerChargeCents} + ${segment.actualChargeCents}`,
                  capEligibleChargeCents: sql`${billingUsageCounters.capEligibleChargeCents} + ${segment.capEligibleChargeCents}`,
                  updatedAt: new Date(),
                },
              });
          }

          const walletLockCents =
            admission?.state === 'reserved' ? walletLockCentsFromMetadata(admission.metadata) : 0;
          if (admission?.state === 'reserved') {
            await tx
              .update(billingUsageReservations)
              .set({ state: 'settled', updatedAt: new Date() })
              .where(
                and(
                  eq(billingUsageReservations.id, admission.id),
                  eq(billingUsageReservations.state, 'reserved'),
                ),
              );
          }

          if (walletLockCents > 0 || collectDiscount || freezeAccount) {
            await tx
              .update(teamBillingAccounts)
              .set({
                ...(walletLockCents > 0
                  ? {
                      reservedBalanceCents: sql`GREATEST(0, ${teamBillingAccounts.reservedBalanceCents} - ${walletLockCents})`,
                    }
                  : {}),
                ...(collectDiscount
                  ? {
                      includedDiscountRemainingCents: sql`GREATEST(0, ${teamBillingAccounts.includedDiscountRemainingCents} - ${currentWindowDiscountCents})`,
                    }
                  : {}),
                ...(freezeAccount ? { billingState: 'read_only' as const, spendCapCents: 0 } : {}),
                updatedAt: new Date(),
              })
              .where(eq(teamBillingAccounts.teamId, teamId));
          }

          if (disposition === 'hold' && eventName) {
            await recordMissingSubscriptionPriceAlert(tx as unknown as Db, {
              teamId,
              meterId: input.meterId,
              periodYm: invoicePeriodYm,
              detail: `${eventName} has no matching active subscription price`,
            });
          }

          return {
            kind: 'done' as const,
            duplicate: false as const,
            ledger: ledgerRow,
            planId: effectiveBillingPlanId(account),
            spendCapCents: freezeAccount ? 0 : account.spendCapCents,
            usd: liveSeatBilling,
          };
        });
        if (written.kind === 'lookup') {
          if (!provider) break;
          await loadPolarProductCoverage(provider, written.productId);
          continue;
        }
        settled = written;
        break;
      }
      if (!settled) throw new Error('Polar product coverage was not available for settlement');

      try {
        if (settled.ledger) {
          await ingestPolarUsageIfPending({
            db,
            teamId,
            operationId: input.operationId,
            metadata: settled.ledger.metadata,
            ...(provider ? { provider } : {}),
          });
        }
      } catch (err) {
        log.warn({ err, teamId, operationId: input.operationId }, 'polar usage ingest deferred');
      }

      if (settled.duplicate) {
        return { ok: true as const, duplicate: true as const };
      }
      if (!settled.ledger) throw new Error('Missing settlement ledger');
      const settlementMetadata = settled.ledger.metadata;
      if (
        settlementMetadata.presentation_chargeable === true &&
        Number(settlementMetadata.invoice_cents) > 0
      ) {
        await captureConfiguredProductEvent({ kind: 'team', teamId }, 'paid_usage_recorded', {
          meter: input.meterId,
        });
      }

      try {
        const ymNow = periodYm();
        const countersAfter = await db
          .select()
          .from(billingUsageCounters)
          .where(
            and(eq(billingUsageCounters.teamId, teamId), eq(billingUsageCounters.periodYm, ymNow)),
          );
        const byMeter = Object.fromEntries(
          countersAfter.map((row) => [
            row.meterId,
            {
              nativeUnits: Number(row.nativeUnits),
              customerChargeCents: row.customerChargeCents,
            },
          ]),
        );
        const meteredSpendCents = countedSpendCents(countersAfter, settled.usd ?? false);
        await notifyBillingUsageAlerts({
          db,
          teamId,
          planId: settled.planId,
          spendCapCents: settled.spendCapCents,
          usd: settled.usd ?? false,
          meteredSpendCents,
          meters: byMeter,
        });
      } catch (err) {
        log.warn({ err, teamId }, 'billing usage alert notification failed');
      }

      return { ok: true as const, duplicate: false as const, ledger: settled.ledger };
    },

    /** Release an unused reservation (failed work, cancelled meeting, etc.). */
    async release(operationId: string) {
      await ensureMember();
      await ensureAccount();
      return db.transaction(async (tx) => {
        // Account before reservation. Expiry, reserve, and settle take the
        // account lock first; the opposite order deadlocks a release against
        // the TTL sweep.
        const [account] = await tx
          .select()
          .from(teamBillingAccounts)
          .where(eq(teamBillingAccounts.teamId, teamId))
          .limit(1)
          .for('update');
        if (!account) throw new Error('Missing billing account');
        const [reservation] = await tx
          .update(billingUsageReservations)
          .set({ state: 'released', updatedAt: new Date() })
          .where(
            and(
              eq(billingUsageReservations.teamId, teamId),
              eq(billingUsageReservations.operationId, operationId),
              eq(billingUsageReservations.state, 'reserved'),
              sql`coalesce(${billingUsageReservations.metadata}->>'pending_settlement', '') <> 'true'`,
            ),
          )
          .returning();
        if (!reservation) {
          const [existing] = await tx
            .select({ metadata: billingUsageReservations.metadata })
            .from(billingUsageReservations)
            .where(
              and(
                eq(billingUsageReservations.teamId, teamId),
                eq(billingUsageReservations.operationId, operationId),
              ),
            )
            .limit(1);
          return {
            ok: true as const,
            missing: !existing,
            alreadyFinal: Boolean(existing),
          };
        }
        const lockCents = walletLockCentsFromMetadata(reservation.metadata);
        if (lockCents > 0) {
          await tx
            .update(teamBillingAccounts)
            .set({
              reservedBalanceCents: sql`GREATEST(0, ${teamBillingAccounts.reservedBalanceCents} - ${lockCents})`,
              updatedAt: new Date(),
            })
            .where(eq(teamBillingAccounts.teamId, teamId));
        }
        return { ok: true as const, missing: false as const, alreadyFinal: false as const };
      });
    },

    async patchReservationMetadata(operationId: string, metadata: Record<string, unknown>) {
      await ensureMember();
      await ensureAccount();
      const patch = JSON.stringify({
        ...metadata,
        pending_failed_attempts: undefined,
        pending_failed_attempt_settlement: undefined,
        admitted_metered_discount_percent: undefined,
        bundled_infrastructure_at_admission: undefined,
        enterprise_usage_target_at_admission: undefined,
        team_seat_pricing_at_admission: undefined,
        team_overage_cap_at_admission: undefined,
      });
      await db
        .update(billingUsageReservations)
        .set({
          metadata: sql`COALESCE(${billingUsageReservations.metadata}, '{}'::jsonb) || ${patch}::jsonb`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(billingUsageReservations.teamId, teamId),
            eq(billingUsageReservations.operationId, operationId),
            eq(billingUsageReservations.state, 'reserved'),
          ),
        );
    },

    async reservedNativeUnits(
      meterId: BillingMeterId,
      exceptOperationId?: string,
    ): Promise<number> {
      await ensureMember();
      const rows = await db
        .select({
          units: billingUsageReservations.reservedNativeUnits,
          createdAt: billingUsageReservations.createdAt,
        })
        .from(billingUsageReservations)
        .where(
          and(
            eq(billingUsageReservations.teamId, teamId),
            eq(billingUsageReservations.meterId, meterId),
            eq(billingUsageReservations.state, 'reserved'),
            exceptOperationId
              ? sql`${billingUsageReservations.operationId} <> ${exceptOperationId}`
              : sql`true`,
          ),
        );
      const ym = periodYm();
      return rows.reduce(
        (sum, row) =>
          sum +
          pendingNativeUnitsInPeriod(
            { meterId, createdAt: row.createdAt, reservedNativeUnits: row.units },
            ym,
          ),
        0,
      );
    },
  };
}

export type BillingScope = ReturnType<typeof createBillingScope>;

export async function flushPendingPolarUsageIngest(input: {
  db: Db;
  provider?: BillingProvider | null;
  teamId?: string;
}): Promise<number> {
  if (!input.provider) return 0;
  const rows = await input.db
    .select({
      teamId: billingUsageLedger.teamId,
      operationId: billingUsageLedger.operationId,
      metadata: billingUsageLedger.metadata,
    })
    .from(billingUsageLedger)
    .where(
      and(
        sql`(
          ${billingUsageLedger.metadata}->>'polar_ingest_status' = 'pending'
          OR ${billingUsageLedger.metadata}->>'polar_ingest_status' = 'in_progress'
        )`,
        ...(input.teamId ? [eq(billingUsageLedger.teamId, input.teamId)] : []),
      ),
    );
  let flushed = 0;
  for (const row of rows) {
    try {
      await ingestPolarUsageIfPending({
        db: input.db,
        teamId: row.teamId,
        operationId: row.operationId,
        metadata: row.metadata,
        provider: input.provider,
      });
      flushed += 1;
    } catch (err) {
      log.warn(
        { err, teamId: row.teamId, operationId: row.operationId },
        'Polar usage ingest failed; pending for the next maintenance tick',
      );
    }
  }
  return flushed;
}
