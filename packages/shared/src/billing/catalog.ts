/**
 * Historical billing terms and current launch prices.
 */

export const BILLING_ENTITLEMENTS_VERSION = 'v1' as const;

export const TEAM_MONTHLY_SEAT_CENTS = 1_000;
export const TEAM_MONTHLY_USAGE_PER_SEAT_CENTS = 1_200;
export const FREE_MONTHLY_USAGE_CENTS = 400;

export type BillingPlanId = 'free' | 'team' | 'enterprise';

export { polarEventNameForMeter, type BillingMeterId } from '#src/billing/meters.js';

export interface PlanCommercial {
  id: BillingPlanId;
  name: string;
  tagline: string;
  /** Monthly platform fee in euro cents. Null = custom. */
  platformFeeCents: number | null;
  /** Included active members in the base fee. */
  includedActiveMembers: number | null;
  /** Additional active member rate euro cents / member-month. */
  additionalMemberCents: number | null;
  /** Self-serve active-member ceiling. */
  maxActiveMembers: number | null;
  /** Monthly invoice discount against eligible meters, euro cents. */
  includedUsageDiscountCents: number;
  /** Default overage spend cap, euro cents. 0 is a hard stop on paid plans. */
  defaultSpendCapCents: number;
  paymentMethodRequired: boolean;
  supportLabel: string;
  highlighted?: boolean;
  cta: { label: string; href: string };
}

/** Native overage rates (paid self-serve). Free hard-stops at allowances. */
export const OVERAGE_RATES = {
  /** Customer AI charge = provider EUR cost × multiplier (after FX). */
  aiCustomerMultiplier: 2,
  recallCentsPerMinute: 3,
  emailCentsPerThousandUnits: 250,
  storageCentsPerGbMonth: 25,
  acceptedSourcesCentsPerThousand: 50,
  additionalMemberCentsPerMonth: 200,
} as const;

/** Binary MiB/GiB used by storage capacity, meters, and copy. */
export const BYTES_PER_MIB = 1024 ** 2;
export const BYTES_PER_GIB = 1024 ** 3;

/** Free storage ceiling: 100 MiB. */
export const FREE_STORAGE_MIB = 100;
export const FREE_STORAGE_GB = FREE_STORAGE_MIB / 1024;

/** Free-plan native allowances. */
export const FREE_ALLOWANCES = {
  aiChargeCents: 200,
  recallMinutes: 60,
  emailUnits: 500,
  storageGb: FREE_STORAGE_GB,
  acceptedSources: 1_000,
  agentTurns: 50,
  activeMembers: 3,
} as const;

/** Convert stored bytes into GiB for capacity and the storage meter. */
export function storageGbFromBytes(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return bytes / BYTES_PER_GIB;
}

/**
 * Format a GiB quantity. Values below 1 GiB use MB so 20 MiB is not "0 GB".
 */
export function formatStorageGb(gb: number): string {
  if (!Number.isFinite(gb) || gb === 0) return '0 MB';
  const abs = Math.abs(gb);
  if (abs < 1) {
    const mb = gb * 1024;
    const rounded = Math.abs(mb) >= 10 ? mb.toFixed(0) : mb.toFixed(1);
    return `${Number(rounded).toLocaleString('en-IE')} MB`;
  }
  const rounded = abs >= 10 ? gb.toFixed(0) : gb.toFixed(2);
  return `${Number(rounded).toLocaleString('en-IE')} GB`;
}

export const PLAN_CATALOG: Record<BillingPlanId, PlanCommercial> = {
  free: {
    id: 'free',
    name: 'Free',
    tagline: 'Enough to try it with one channel.',
    platformFeeCents: 0,
    includedActiveMembers: 3,
    additionalMemberCents: null,
    maxActiveMembers: 3,
    includedUsageDiscountCents: 0,
    defaultSpendCapCents: 0,
    paymentMethodRequired: false,
    supportLabel: 'Best effort',
    cta: { label: 'Start free', href: '/sign-up' },
  },
  team: {
    id: 'team',
    name: 'Team',
    tagline: 'Included usage for each paid member, with optional additional spending.',
    platformFeeCents: 4_900,
    includedActiveMembers: 25,
    additionalMemberCents: 200,
    maxActiveMembers: 500,
    includedUsageDiscountCents: 6_000,
    defaultSpendCapCents: 10_000,
    paymentMethodRequired: true,
    supportLabel: 'Priority email target',
    cta: { label: 'Choose Team', href: '/sign-up' },
  },
  enterprise: {
    id: 'enterprise',
    name: 'Enterprise',
    tagline: 'Governance, procurement, committed volume, SLA, or dedicated support.',
    platformFeeCents: null,
    includedActiveMembers: null,
    additionalMemberCents: null,
    maxActiveMembers: null,
    includedUsageDiscountCents: 0,
    defaultSpendCapCents: 0,
    paymentMethodRequired: true,
    supportLabel: 'Contractual',
    cta: { label: 'Contact sales', href: '/help/support' },
  },
};

export function isBillingPlanId(value: unknown): value is BillingPlanId {
  return typeof value === 'string' && Object.hasOwn(PLAN_CATALOG, value);
}

export function billingPlanOrFree(value: unknown): BillingPlanId {
  return isBillingPlanId(value) ? value : 'free';
}

export const PUBLIC_PLAN_ORDER = ['free', 'team', 'enterprise'] as const;
export const SELF_SERVE_PLAN_ORDER = ['free', 'team'] as const;

/** Spend-cap warning thresholds (percent of monthly cap). */
export const SPEND_CAP_WARN_THRESHOLDS = [50, 75, 90, 100] as const;

export interface CapacityEntitlements {
  agentTurnsPerMonth: number | null;
  acceptedSourcesPerMonth: number | null;
  webhookRequestsPerMonth: number | null;
  inboundEmailPerMonth: number | null;
  storageGb: number | null;
  documents: number | null;
  indexedChunks: number | null;
  semanticSearchesPerMonth: number | null;
  recallMinutesPerMonth: number | null;
  concurrentRecallBots: number | null;
  costlyWorkerConcurrency: number | null;
}

export const CAPACITY_BY_PLAN: Record<BillingPlanId, CapacityEntitlements> = {
  free: {
    agentTurnsPerMonth: FREE_ALLOWANCES.agentTurns,
    acceptedSourcesPerMonth: 1_000,
    webhookRequestsPerMonth: 10_000,
    inboundEmailPerMonth: 100,
    storageGb: FREE_STORAGE_GB,
    documents: 10_000,
    indexedChunks: 20_000,
    semanticSearchesPerMonth: 2_000,
    recallMinutesPerMonth: 60,
    concurrentRecallBots: 1,
    costlyWorkerConcurrency: 1,
  },
  team: {
    agentTurnsPerMonth: 10_000,
    acceptedSourcesPerMonth: 250_000,
    webhookRequestsPerMonth: 500_000,
    inboundEmailPerMonth: 10_000,
    storageGb: 50,
    documents: 10_000,
    indexedChunks: 100_000,
    semanticSearchesPerMonth: 50_000,
    recallMinutesPerMonth: 6_000,
    concurrentRecallBots: 3,
    costlyWorkerConcurrency: 10,
  },
  enterprise: {
    agentTurnsPerMonth: null,
    acceptedSourcesPerMonth: null,
    webhookRequestsPerMonth: null,
    inboundEmailPerMonth: null,
    storageGb: null,
    documents: null,
    indexedChunks: null,
    semanticSearchesPerMonth: null,
    recallMinutesPerMonth: null,
    concurrentRecallBots: null,
    costlyWorkerConcurrency: null,
  },
};

/** Editable EUR/USD planning rate for AI FX (replace with live rate later). */
export const BILLING_EUR_PER_USD = 0.92;

/**
 * Customer-facing dollars for an amount stored as euro cents.
 * AI usage and legacy fees stay in euro cents; screens divide by this rate.
 */
export function usdCentsFromEurCents(eurCents: number): number {
  return eurCents / BILLING_EUR_PER_USD;
}

/** Store a dollar amount a person entered into the euro-cent ledger. */
export function eurCentsFromUsdCents(usdCents: number): number {
  return Math.round(usdCents * BILLING_EUR_PER_USD);
}

export function formatEuroFromCents(cents: number): string {
  const euros = cents / 100;
  return new Intl.NumberFormat('en-IE', {
    style: 'currency',
    currency: 'EUR',
    maximumFractionDigits: euros % 1 === 0 ? 0 : 2,
  }).format(euros);
}

const USD_INTEGER = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const USD_CENTS = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function formatUsdFromCents(cents: number): string {
  return (cents % 100 === 0 ? USD_INTEGER : USD_CENTS).format(cents / 100);
}

const AMOUNT_RE = /^(?:0|[1-9]\d{0,11})(?:\.\d{1,2})?$/u;

/**
 * Parse a non-negative euro amount into integer cents.
 * Rejects extra decimal places and binary-float inputs such as 1.005.
 */
export function parseEuroAmountToCents(raw: string): number {
  return parseAmountToCents(raw, 'euro');
}

/** Parse a non-negative dollar amount, as people enter it, into integer USD cents. */
export function parseUsdAmountToCents(raw: string): number {
  return parseAmountToCents(raw, 'dollar');
}

function parseAmountToCents(raw: string, unit: 'euro' | 'dollar'): number {
  const value = raw.trim();
  if (!AMOUNT_RE.test(value)) {
    throw new Error(`Enter a non-negative ${unit} amount with at most two decimal places.`);
  }
  const [whole, frac = ''] = value.split('.');
  return Number(whole) * 100 + Number(frac.padEnd(2, '0'));
}

/**
 * Convert OpenRouter `usage.cost` (USD, already includes the OpenRouter fee)
 * into Timeline customer AI charge euro cents: FX, then `aiCustomerMultiplier`.
 * Do not apply an extra OpenRouter markup on top of `usage.cost`.
 */
export function customerAiChargeCentsFromOpenRouterUsd(providerUsd: number): {
  providerCostCents: number;
  customerChargeCents: number;
  /** Unrounded customer cents so settlement can accumulate sub-cent calls. */
  customerChargeExactCents: number;
} {
  const providerEur = providerUsd * BILLING_EUR_PER_USD;
  const customerChargeExactCents = providerEur * OVERAGE_RATES.aiCustomerMultiplier * 100;
  const providerCostCents = Math.round(providerEur * 100);
  const customerChargeCents = Math.round(customerChargeExactCents);
  return { providerCostCents, customerChargeCents, customerChargeExactCents };
}

export function recallChargeCents(minutes: number): number {
  return Math.round(minutes * OVERAGE_RATES.recallCentsPerMinute);
}

/**
 * Per-meeting active-bot duration ceiling (joining + waiting-room + call).
 * Auto-leave / reservation uses the smaller of this and remaining Free minutes.
 */
export const MEETING_MAX_DURATION_MINUTES_BY_PLAN: Record<BillingPlanId, number> = {
  free: 120,
  team: 360,
  enterprise: 360,
};

/** Small admission hold (0.1 cent), not a worst-case turn cost. Settle actual usage. */
export const ASK_AI_RESERVE_CUSTOMER_CHARGE_CENTS = 0.1;

/** Conservative admission budget for the pinned embedding model, not settlement pricing. */
export const EMBEDDING_AI_RESERVE_USD_PER_MILLION_TOKENS = 0.1;

/** Worst-case reservation for background LLM (extract, digest, vision). */
export const BACKGROUND_AI_RESERVE_CUSTOMER_CHARGE_CENTS = 100;

/** Reservation TTL for Ask turns (covers long tool loops + presentation pass). */
export const ASK_AI_RESERVATION_TTL_MS = 30 * 60_000;

/** Reservation TTL for Recall bots (max meeting duration + buffer). */
export const RECALL_RESERVATION_TTL_MS = 8 * 60 * 60_000;

export function emailRecipientCount(toHeader: string): number {
  return toHeader
    .split(/[,;]/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0).length;
}

export function emailChargeCents(units: number): number {
  return Math.round((units * OVERAGE_RATES.emailCentsPerThousandUnits) / 1000);
}

export function storageChargeCents(gbMonth: number): number {
  return Math.round(gbMonth * OVERAGE_RATES.storageCentsPerGbMonth);
}

export function acceptedSourcesChargeCents(items: number): number {
  return Math.round((items * OVERAGE_RATES.acceptedSourcesCentsPerThousand) / 1000);
}
