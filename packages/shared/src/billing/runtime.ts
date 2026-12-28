import { randomUUID } from 'node:crypto';

import {
  billingMemberDayLedger,
  billingReservationSettlementPending,
  billingOperatorAudit,
  billingUsageCounters,
  billingUsageLedger,
  billingUsageReservations,
  documentVersions,
  documents,
  rawEvents,
  teamBillingAccounts,
  teamMembers,
  teams,
  type Db,
  type TeamMemberPriorInterval,
} from '@timeline/db';
import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';

import {
  settleAskAiFromOpenRouterUsd,
  type BillingReserveFailureCode,
} from '#src/billing/admission.js';
import { scopedAiOperationId } from '#src/billing/ai-call.js';
import { reconcileTeamPaidSeats } from '#src/billing/capacity.js';
import {
  BACKGROUND_AI_RESERVE_CUSTOMER_CHARGE_CENTS,
  type BillingMeterId,
  type BillingPlanId,
  isBillingPlanId,
  customerAiChargeCentsFromOpenRouterUsd,
  recallChargeCents,
  storageGbFromBytes,
} from '#src/billing/catalog.js';
import {
  cumulativeChargeDeltaCents,
  daysInPeriodYm,
  memberDayChargeDelta,
} from '#src/billing/charge.js';
import {
  BILLING_SYSTEM_USER_ID,
  getBillingContext,
  runWithBillingContext,
  type BillingAlsContext,
} from '#src/billing/context.js';
import { BillingAdmissionError } from '#src/billing/errors.js';
import { FULL_MEMBER_ROLES } from '#src/billing/membership.js';
import {
  aiTokenUsageFromFinishEvent,
  openRouterFinishFromCaughtError,
  openRouterUsdCostFromFinishEvent,
  type AiTokenUsage,
  type OpenRouterFinishEvent,
} from '#src/billing/openrouter-usage.js';
import {
  assertPriceOverride,
  effectiveBillingPlanId,
  resolveTeamCommercialTerms,
  type BillingOperatorAccount,
} from '#src/billing/operator.js';
import {
  billingPlanIdOnDay,
  historicalTeamSeatPricingOnDay,
  includedDiscountMayRoll,
  rollIncludedDiscountIfElapsed,
} from '#src/billing/plan-history.js';
import { applyElapsedScheduledCancellations } from '#src/billing/polar-webhook.js';
import { createPolarBillingProvider } from '#src/billing/polar.js';
import { leaveOverdueRecallBots } from '#src/billing/recall-leave.js';
import {
  expireStaleBillingReservations,
  reservationKeepsProviderResult,
} from '#src/billing/reservations.js';
import { createBillingScope, flushPendingPolarUsageIngest } from '#src/billing/scope.js';
import { shadowBillingFromChargesEnabled } from '#src/billing/shadow.js';
import { VISION_BUDGET_ESTIMATE_CENTS } from '#src/billing/vision-budget.js';
import type { AiStage } from '#src/llm/stage.js';
import { childLogger } from '#src/logger.js';
import { reportModelCall } from '#src/monitoring/model-call.js';
import { BILLING_ENRICHMENT_DEFERRED } from '#src/raw-events/billing-deferral.js';

const log = childLogger('billing:runtime');

export function periodYm(date = new Date()): string {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function utcDay(date = new Date()): string {
  return date.toISOString().slice(0, 10);
}

function daysInUtcMonth(date = new Date()): number {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
}

function billingScope(ctx: Pick<BillingAlsContext, 'db' | 'teamId' | 'userId'>) {
  const provider = createPolarBillingProvider() ?? undefined;
  return createBillingScope({
    db: ctx.db,
    teamId: ctx.teamId,
    userId: ctx.userId,
    ensureMember: () => Promise.resolve('owner'),
    ...(provider ? { provider } : {}),
  });
}

/** Whether the next costly action in this workspace would be refused. For sweeps that re-queue AI work. */
export async function teamCostBearingPaused(db: Db, teamId: string): Promise<boolean> {
  const dashboard = await billingScope({
    db,
    teamId,
    userId: BILLING_SYSTEM_USER_ID,
  }).getDashboard();
  return dashboard.costBearingPaused;
}

export interface CostBearingPauseReader {
  isPaused(teamId: string): Promise<boolean>;
  /** Workspaces already read as paused, for excluding their rows from a sweep's next page. */
  pausedTeamIds(): string[];
  /** Records a pause the caller learned from a refused job, ahead of the next billing read. */
  markPaused(teamId: string): void;
}

/**
 * Remembers each workspace's answer so a sweep asks once per workspace, not
 * once per row. A long-lived caller passes `maxAgeMs` so a workspace is read
 * again and its waiting work resumes once usage returns.
 */
export function createCostBearingPauseReader(
  db: Db,
  options: { maxAgeMs?: number; now?: () => number } = {},
): CostBearingPauseReader {
  const now = options.now ?? Date.now;
  const known = new Map<string, { paused: boolean; readAt: number }>();
  const fresh = (entry: { readAt: number }) =>
    options.maxAgeMs === undefined || now() - entry.readAt < options.maxAgeMs;
  return {
    async isPaused(teamId) {
      const entry = known.get(teamId);
      if (entry && fresh(entry)) return entry.paused;
      let paused = false;
      try {
        paused = await teamCostBearingPaused(db, teamId);
      } catch (err: unknown) {
        // An unreadable billing state must not strand work; the job itself is still gated.
        log.warn({ err, teamId }, 'could not read billing state; treating usage as available');
      }
      known.set(teamId, { paused, readAt: now() });
      return paused;
    },
    pausedTeamIds() {
      return [...known].filter(([, entry]) => entry.paused && fresh(entry)).map(([id]) => id);
    },
    markPaused(teamId) {
      known.set(teamId, { paused: true, readAt: now() });
    },
  };
}

/**
 * One page of a cross-workspace sweep without the rows of paused workspaces.
 * Their rows are left out of the next read rather than skipped in place, so a
 * paused workspace's old work cannot fill the page ahead of everyone else.
 */
export async function readSweepPageWithUsage<T extends { teamId: string }>(
  usage: CostBearingPauseReader,
  read: (excludeTeamIds: string[]) => Promise<T[]>,
  maxPasses = 3,
): Promise<T[]> {
  for (let pass = 0; pass < maxPasses; pass++) {
    const rows = await read(usage.pausedTeamIds());
    const runnable: T[] = [];
    for (const row of rows) {
      if (!(await usage.isPaused(row.teamId))) runnable.push(row);
    }
    if (runnable.length > 0 || rows.length === 0) return runnable;
  }
  return [];
}

async function currentMeterNativeUnits(
  db: Db,
  teamId: string,
  meterId: BillingMeterId,
  period = periodYm(),
): Promise<number> {
  const [row] = await db
    .select()
    .from(billingUsageCounters)
    .where(
      and(
        eq(billingUsageCounters.teamId, teamId),
        eq(billingUsageCounters.periodYm, period),
        eq(billingUsageCounters.meterId, meterId),
      ),
    )
    .limit(1);
  return row ? Number(row.nativeUnits) : 0;
}

export async function runWorkerBilling<T>(
  db: Db,
  teamId: string,
  operationClass: string,
  fn: () => Promise<T>,
  options?: { skipMeters?: ReadonlySet<BillingMeterId>; operationId?: string },
): Promise<T> {
  return runWithBillingContext(
    {
      db,
      teamId,
      userId: BILLING_SYSTEM_USER_ID,
      operationClass,
      source: 'worker',
      deliverySurface: 'worker',
      ...(options?.skipMeters ? { skipMeters: options.skipMeters } : {}),
      ...(options?.operationId ? { operationId: options.operationId } : {}),
    },
    fn,
  );
}

export async function settleTeamMeter(input: {
  db: Db;
  teamId: string;
  userId?: string;
  operationId: string;
  meterId: BillingMeterId;
  nativeUnits: number;
  customerChargeCents: number;
  operationClass?: string;
  provider?: string;
  source?: string;
  billable?: boolean;
  /**
   * Extra member-days already happened. Skip the allowance reserve, and still
   * refuse paused billing states so the janitor retries after billing recovers.
   */
  persistWhenDenied?: boolean;
  /**
   * Usage already happened on an earlier day, plan, or period. Keep the
   * suspended/terminated block and skip today's allowance, spend cap, and
   * billing-state admission. Pending Recall, email, Ask, worker, and
   * failed-attempt drains already settle their reservation and do not reserve
   * again. Member-days stay on `persistWhenDenied`.
   */
  recoverHistorical?: boolean;
  /** Price a replayed day on the plan in force then, not the live plan. */
  pricingPlanId?: BillingPlanId;
  /** Extra-member price of that historical plan. Null means the plan has no seat price. */
  pricingAdditionalMemberCents?: number | null;
  pricingMemberDiscountPercent?: number | null;
  pricingPeriodYm?: string;
  usageAt?: Date;
}): Promise<{ ok: true; duplicate: boolean } | { ok: false; code: BillingReserveFailureCode }> {
  const userId = input.userId ?? BILLING_SYSTEM_USER_ID;
  const billing = billingScope({ db: input.db, teamId: input.teamId, userId });
  const settleInput = {
    operationId: input.operationId,
    meterId: input.meterId,
    nativeUnits: input.nativeUnits,
    customerChargeCents: input.customerChargeCents,
    ...(input.operationClass ? { operationClass: input.operationClass } : {}),
    ...(input.provider ? { provider: input.provider } : {}),
    ...(input.source ? { source: input.source } : {}),
    ...(input.billable !== undefined ? { billable: input.billable } : {}),
    ...(input.pricingPlanId ? { pricingPlanId: input.pricingPlanId } : {}),
    ...(input.pricingAdditionalMemberCents !== undefined
      ? { pricingAdditionalMemberCents: input.pricingAdditionalMemberCents }
      : {}),
    ...(input.pricingMemberDiscountPercent !== undefined
      ? { pricingMemberDiscountPercent: input.pricingMemberDiscountPercent }
      : {}),
    ...(input.pricingPeriodYm ? { pricingPeriodYm: input.pricingPeriodYm } : {}),
    ...(input.usageAt ? { usageAt: input.usageAt } : {}),
  };
  if (input.recoverHistorical || input.persistWhenDenied) {
    const account = await billing.getAccount();
    if (account.securityState === 'suspended' || account.securityState === 'terminated') {
      return { ok: false, code: 'security_blocked' };
    }
    if (
      !input.recoverHistorical &&
      (account.billingState === 'past_due' ||
        account.billingState === 'payment_retry' ||
        account.billingState === 'canceled' ||
        account.billingState === 'deletion_scheduled' ||
        account.billingState === 'restricted')
    ) {
      return { ok: false, code: 'usage_limit_reached' };
    }
    const settled = await billing.settle(settleInput);
    return { ok: true, duplicate: settled.duplicate };
  }
  const reserved = await billing.reserve({
    operationId: input.operationId,
    meterId: input.meterId,
    reservedNativeUnits: input.nativeUnits,
    reservedChargeCents: input.customerChargeCents,
  });
  if (!reserved.ok) return reserved;
  if (reserved.alreadySettled) return { ok: true, duplicate: true };
  const settled = await billing.settle(settleInput);
  return { ok: true, duplicate: settled.duplicate };
}

export async function meterAcceptedSources(input: {
  db: Db;
  teamId: string;
  userId?: string;
  rawEventIds: string[];
}): Promise<{ ok: true; duplicate: boolean } | { ok: false; code: BillingReserveFailureCode }> {
  if (input.rawEventIds.length === 0) return { ok: true, duplicate: true };
  let previous = await currentMeterNativeUnits(input.db, input.teamId, 'accepted_sources');
  let duplicate = true;
  for (const rawEventId of input.rawEventIds) {
    const next = previous + 1;
    const result = await settleTeamMeter({
      db: input.db,
      teamId: input.teamId,
      ...(input.userId ? { userId: input.userId } : {}),
      operationId: `accepted_source:${rawEventId}`,
      meterId: 'accepted_sources',
      nativeUnits: 1,
      customerChargeCents: cumulativeChargeDeltaCents({
        meterId: 'accepted_sources',
        previousNativeUnits: previous,
        nextNativeUnits: next,
      }),
      operationClass: 'ingest',
      source: 'event_writer',
    });
    if (!result.ok) return result;
    if (!result.duplicate) duplicate = false;
    previous = next;
  }
  return { ok: true, duplicate };
}

/**
 * One accepted-source settlement under a caller-chosen operation id.
 * Meeting capture uses `accepted_source:meeting:<id>` so live utterance
 * embeds and the consolidated transcript share one source item.
 */
export async function meterAcceptedSourceOperation(input: {
  db: Db;
  teamId: string;
  userId?: string;
  operationId: string;
}): Promise<{ ok: true; duplicate: boolean } | { ok: false; code: BillingReserveFailureCode }> {
  const previous = await currentMeterNativeUnits(input.db, input.teamId, 'accepted_sources');
  return settleTeamMeter({
    db: input.db,
    teamId: input.teamId,
    ...(input.userId ? { userId: input.userId } : {}),
    operationId: input.operationId,
    meterId: 'accepted_sources',
    nativeUnits: 1,
    customerChargeCents: cumulativeChargeDeltaCents({
      meterId: 'accepted_sources',
      previousNativeUnits: previous,
      nextNativeUnits: previous + 1,
    }),
    operationClass: 'ingest',
    source: 'event_writer',
  });
}

async function mergeRawEventMetadata(
  db: Db,
  rawEventId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const json = JSON.stringify(patch);
  await db
    .update(rawEvents)
    .set({
      sourceMetadata: sql`COALESCE(${rawEvents.sourceMetadata}, '{}'::jsonb) || ${json}::jsonb`,
    })
    .where(eq(rawEvents.id, rawEventId));
}

/**
 * Count one ingested raw event before AI enrichment. A denied meter keeps the
 * row and stamps `billing_enrichment_deferred` for the janitor flush.
 */
export async function admitAcceptedSourceEnrichment(input: {
  db: Db;
  teamId: string;
  userId?: string;
  rawEventId: string;
}): Promise<boolean> {
  const metered = await meterAcceptedSources({
    db: input.db,
    teamId: input.teamId,
    ...(input.userId ? { userId: input.userId } : {}),
    rawEventIds: [input.rawEventId],
  });
  if (!metered.ok) {
    log.warn(
      { teamId: input.teamId, code: metered.code, rawEventId: input.rawEventId },
      'accepted-source billing admission failed; storing raw event without AI enrichment',
    );
    await mergeRawEventMetadata(input.db, input.rawEventId, {
      [BILLING_ENRICHMENT_DEFERRED]: true,
    });
    return false;
  }
  return true;
}

/**
 * One accepted source for a meeting, shared by live chunk embeds and the
 * consolidated transcript. When `rawEventId` is set, denial defers that row.
 */
export async function admitMeetingSourceEnrichment(input: {
  db: Db;
  teamId: string;
  meetingId: string;
  userId?: string;
  rawEventId?: string;
}): Promise<boolean> {
  const metered = await meterAcceptedSourceOperation({
    db: input.db,
    teamId: input.teamId,
    ...(input.userId ? { userId: input.userId } : {}),
    operationId: `accepted_source:meeting:${input.meetingId}`,
  });
  if (!metered.ok) {
    log.warn(
      { teamId: input.teamId, code: metered.code, meetingId: input.meetingId },
      'meeting accepted-source admission failed; skipping transcript enrichment',
    );
    if (input.rawEventId) {
      await mergeRawEventMetadata(input.db, input.rawEventId, {
        [BILLING_ENRICHMENT_DEFERRED]: true,
      });
    }
    return false;
  }
  return true;
}

/**
 * Count an audio capture before transcription. Denial stamps
 * `transcription_deferred` so the audio flush can retry the same meter.
 */
export async function admitAudioTranscription(input: {
  db: Db;
  teamId: string;
  userId?: string;
  rawEventId: string;
}): Promise<boolean> {
  const metered = await meterAcceptedSources({
    db: input.db,
    teamId: input.teamId,
    ...(input.userId ? { userId: input.userId } : {}),
    rawEventIds: [input.rawEventId],
  });
  if (!metered.ok) {
    log.warn(
      { teamId: input.teamId, code: metered.code, rawEventId: input.rawEventId },
      'accepted-source billing admission failed; deferring audio transcription',
    );
    await mergeRawEventMetadata(input.db, input.rawEventId, { transcription_deferred: true });
    return false;
  }
  return true;
}

export async function reserveEmailUnits(input: {
  db: Db;
  teamId: string;
  userId?: string;
  operationId: string;
  units: number;
}): Promise<
  { ok: true; alreadySettled?: boolean } | { ok: false; code: BillingReserveFailureCode }
> {
  const units = Math.max(0, Math.trunc(input.units));
  if (units === 0) return { ok: true };
  const previous = await currentMeterNativeUnits(input.db, input.teamId, 'email_units');
  const billing = billingScope({
    db: input.db,
    teamId: input.teamId,
    userId: input.userId ?? BILLING_SYSTEM_USER_ID,
  });
  const reserved = await billing.reserve({
    operationId: input.operationId,
    meterId: 'email_units',
    reservedNativeUnits: units,
    reservedChargeCents: cumulativeChargeDeltaCents({
      meterId: 'email_units',
      previousNativeUnits: previous,
      nextNativeUnits: previous + units,
    }),
  });
  if (!reserved.ok) return reserved;
  return { ok: true, ...(reserved.alreadySettled ? { alreadySettled: true as const } : {}) };
}

export async function settleEmailUnits(input: {
  db: Db;
  teamId: string;
  userId?: string;
  operationId: string;
  units: number;
  operationClass: string;
}): Promise<{ ok: true } | { ok: false; code: BillingReserveFailureCode }> {
  const units = Math.max(0, Math.trunc(input.units));
  if (units === 0) return { ok: true };
  const previous = await currentMeterNativeUnits(input.db, input.teamId, 'email_units');
  const billing = billingScope({
    db: input.db,
    teamId: input.teamId,
    userId: input.userId ?? BILLING_SYSTEM_USER_ID,
  });
  // Stamp before settle. A throw after Resend already accepted the mail
  // leaves the reservation for the janitor instead of expiring the charge.
  await billing.patchReservationMetadata(input.operationId, {
    pending_settlement: true,
    pending_meter: 'email_units',
    pending_email_units: units,
    pending_operation_class: input.operationClass,
  });
  await billing.settle({
    operationId: input.operationId,
    meterId: 'email_units',
    nativeUnits: units,
    customerChargeCents: cumulativeChargeDeltaCents({
      meterId: 'email_units',
      previousNativeUnits: previous,
      nextNativeUnits: previous + units,
    }),
    operationClass: input.operationClass,
    provider: 'resend',
    source: 'email',
  });
  return { ok: true };
}

export async function releaseEmailUnits(input: {
  db: Db;
  teamId: string;
  userId?: string;
  operationId: string;
}): Promise<void> {
  const billing = billingScope({
    db: input.db,
    teamId: input.teamId,
    userId: input.userId ?? BILLING_SYSTEM_USER_ID,
  });
  await billing.release(input.operationId);
}

export async function meterEmailUnits(input: {
  db: Db;
  teamId: string;
  userId?: string;
  operationId: string;
  units: number;
  operationClass: string;
}): Promise<{ ok: true } | { ok: false; code: BillingReserveFailureCode }> {
  const units = Math.max(0, Math.trunc(input.units));
  if (units === 0) return { ok: true };
  const reserved = await reserveEmailUnits(input);
  if (!reserved.ok) return reserved;
  return settleEmailUnits(input);
}

// Postgres jsonb rejects U+0000, and models occasionally emit it. Without
// stripping, the post-call metadata patch fails after the provider was paid.
function jsonSafeProviderValue(value: unknown): unknown {
  try {
    const json = JSON.stringify(value, (_key, item: unknown) =>
      typeof item === 'string' ? item.replaceAll('\u0000', '') : item,
    );
    return JSON.parse(json) as unknown;
  } catch {
    return undefined;
  }
}

function reservationMetadataRecord(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  return metadata ?? {};
}

interface StoredFailedAttempt {
  operationId: string;
  openRouterUsd: number;
  usageAt: string;
  operationClass: string;
  model?: string;
  source?: string;
  deliverySurface?: string;
  billable: boolean;
}

function storedFailedAttempts(metadata: Record<string, unknown>): {
  attempts: StoredFailedAttempt[];
  observedIds: string[];
} {
  const raw = metadata.pending_failed_attempts;
  const attempts: StoredFailedAttempt[] = [];
  const observedIds: string[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    if (typeof row.operation_id !== 'string') continue;
    observedIds.push(row.operation_id);
    if (row.operation_id.length === 0) continue;
    const usd = metadataNumber({ openrouter_usd: row.openrouter_usd }, 'openrouter_usd');
    if (usd === undefined || usd <= 0) continue;
    if (typeof row.usage_at !== 'string' || Number.isNaN(new Date(row.usage_at).getTime())) {
      continue;
    }
    const attempt: StoredFailedAttempt = {
      operationId: row.operation_id,
      openRouterUsd: usd,
      usageAt: row.usage_at,
      operationClass: typeof row.operation_class === 'string' ? row.operation_class : 'worker_ai',
      billable: row.billable !== false,
    };
    if (typeof row.model === 'string') attempt.model = row.model;
    if (typeof row.source === 'string') attempt.source = row.source;
    if (typeof row.delivery_surface === 'string') attempt.deliverySurface = row.delivery_surface;
    attempts.push(attempt);
  }
  return { attempts, observedIds };
}

/**
 * Write every saved failed attempt to the ledger, then clear the marker.
 * The marker stays when settle throws, so a later retry can commit it
 * without calling the provider again for that attempt.
 */
async function commitStoredFailedAttempts(input: {
  db: Db;
  teamId: string;
  operationId: string;
  billing: ReturnType<typeof billingScope>;
}): Promise<void> {
  const [row] = await input.db
    .select()
    .from(billingUsageReservations)
    .where(
      and(
        eq(billingUsageReservations.teamId, input.teamId),
        eq(billingUsageReservations.operationId, input.operationId),
      ),
    )
    .limit(1);
  if (!row) return;
  const metadata = reservationMetadataRecord(row.metadata);
  if (metadata.pending_failed_attempt_settlement !== true) return;
  const { attempts, observedIds } = storedFailedAttempts(metadata);
  const stage = metadataString(metadata, 'stage');
  for (const attempt of attempts) {
    const { providerCostCents, customerChargeExactCents } = customerAiChargeCentsFromOpenRouterUsd(
      attempt.openRouterUsd,
    );
    await input.billing.settle({
      operationId: attempt.operationId,
      failedAiAttemptFor: input.operationId,
      meterId: 'ai',
      nativeUnits: customerChargeExactCents,
      customerChargeCents: Math.round(customerChargeExactCents),
      providerCostCents,
      operationClass: attempt.operationClass,
      provider: 'openrouter',
      ...(attempt.model ? { model: attempt.model } : {}),
      ...(attempt.source ? { source: attempt.source } : {}),
      ...(attempt.deliverySurface ? { deliverySurface: attempt.deliverySurface } : {}),
      billable: attempt.billable,
      usageAt: new Date(attempt.usageAt),
      metadata: aiLedgerMetadata({ usd: attempt.openRouterUsd, stage }),
    });
  }
  // Remove only the observed attempts. Another provider call can append
  // while this pass writes the ledger.
  const pending = sql`${billingUsageReservations.metadata}->'pending_failed_attempts'`;
  await input.db
    .update(billingUsageReservations)
    .set({
      metadata: sql`
        ${billingUsageReservations.metadata} || (
          SELECT jsonb_build_object(
            'pending_failed_attempts', coalesce(jsonb_agg(attempt), '[]'::jsonb),
            'pending_failed_attempt_settlement', count(*) > 0
          )
          FROM jsonb_array_elements(
            CASE WHEN jsonb_typeof(${pending}) = 'array' THEN ${pending} ELSE '[]'::jsonb END
          ) AS saved(attempt)
          WHERE NOT (${JSON.stringify(observedIds)}::jsonb ? (attempt->>'operation_id'))
        )
      `,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(billingUsageReservations.teamId, input.teamId),
        eq(billingUsageReservations.operationId, input.operationId),
      ),
    );
}

/**
 * Wrap a provider AI call: reserve worst-case, run, settle exact OpenRouter USD.
 * No-ops when no billing ALS is set (tests, unmetered internal paths).
 */
function aiMeteringOperationId(
  ctx: BillingAlsContext,
  input: {
    operationClass: string;
    operationId?: string;
    operationKey?: string;
    callMaterial?: readonly string[];
  },
): string {
  if (input.operationId) return input.operationId;
  if (!ctx.operationId) return `ai:${input.operationClass}:${randomUUID()}`;
  const material = input.callMaterial;
  if (!material || material.length === 0) {
    throw new Error(
      `AI metering under job ${ctx.operationId} requires callMaterial so another call in the job cannot replay this result`,
    );
  }
  return scopedAiOperationId({
    parentOperationId: ctx.operationId,
    stage: input.operationKey ?? input.operationClass,
    material,
  });
}

export async function withAiMetering<T>(
  input: {
    operationClass?: string;
    model?: string;
    reservedChargeCents?: number;
    /**
     * Full cache key for this call. Use only when the id already distinguishes
     * the call from every other call in the job (a transcription chunk, for
     * example). Omit it to derive job id + stage + callMaterial.
     */
    operationId?: string;
    /**
     * Fixed segment of the derived operation id. Defaults to operationClass.
     * Changing it gives in-flight reservations new ids, so a retry after
     * deploy would pay the provider again instead of replaying.
     */
    operationKey?: string;
    /** Feature stage recorded on the ledger row for spend attribution. */
    stage: AiStage;
    /**
     * Stable inputs for this call: model, prompt, schema, and payload.
     * Required when the billing context has a job operation id and this call
     * does not pass its own operationId.
     */
    callMaterial?: readonly string[];
  },
  /** `model` names the model that answered when it can differ from the requested one. */
  call: (visionBudgetEnforced: boolean) => Promise<{
    value: T;
    finish?: OpenRouterFinishEvent;
    model?: string;
    /** Pass when `finish` carries cost only. Otherwise read from `finish`. */
    tokens?: AiTokenUsage | undefined;
  }>,
): Promise<T> {
  const ctx = getBillingContext();
  const fn: typeof call = async (visionBudgetEnforced) => {
    const report = { stage: input.stage, eventSource: ctx?.eventSource, startedAt: Date.now() };
    try {
      const result = await call(visionBudgetEnforced);
      reportModelCall({
        ...report,
        model: result.model ?? input.model,
        endedAt: Date.now(),
        ok: true,
        tokens:
          result.tokens ?? (result.finish ? aiTokenUsageFromFinishEvent(result.finish) : undefined),
        costUsd: result.finish ? openRouterUsdCostFromFinishEvent(result.finish) : 0,
      });
      return result;
    } catch (err) {
      const finish = openRouterFinishFromCaughtError(err);
      reportModelCall({
        ...report,
        model: input.model,
        endedAt: Date.now(),
        ok: false,
        tokens: finish ? aiTokenUsageFromFinishEvent(finish) : undefined,
        costUsd: finish ? openRouterUsdCostFromFinishEvent(finish) : 0,
      });
      throw err;
    }
  };
  if (!ctx || ctx.skipMeters?.has('ai')) {
    return (await fn(false)).value;
  }
  const operationClass = input.operationClass ?? ctx.operationClass;
  const operationId = aiMeteringOperationId(ctx, {
    operationClass,
    ...(input.operationId ? { operationId: input.operationId } : {}),
    ...(input.operationKey ? { operationKey: input.operationKey } : {}),
    ...(input.callMaterial ? { callMaterial: input.callMaterial } : {}),
  });
  const reservedChargeCents =
    input.reservedChargeCents ?? BACKGROUND_AI_RESERVE_CUSTOMER_CHARGE_CENTS;
  const billing = billingScope(ctx);
  await commitStoredFailedAttempts({
    db: ctx.db,
    teamId: ctx.teamId,
    operationId,
    billing,
  });
  const reserved = await billing.reserve({
    operationId,
    meterId: 'ai',
    reservedNativeUnits: reservedChargeCents,
    reservedChargeCents,
    fitAiToFreeAllowance: input.reservedChargeCents === undefined,
    metadata: {
      operation_class: operationClass,
      stage: input.stage,
      ...(operationClass === 'vision' ? { vision_budget_cents: VISION_BUDGET_ESTIMATE_CENTS } : {}),
      source: ctx.source ?? 'worker',
    },
  });
  if (!reserved.ok) throw new BillingAdmissionError(reserved.code);
  const existingMeta = reservationMetadataRecord(reserved.reservation.metadata);
  // The settled result is gone, so an unusually late retry is a new paid call.
  if (reserved.alreadySettled && existingMeta.provider_value_cleared === true) {
    return withAiMetering({ ...input, operationId: `${operationId}:again` }, call);
  }
  const skipProvider =
    reserved.alreadySettled === true ||
    (reserved.reused && existingMeta.provider_completed === true);

  const settleUsd = async (
    settleOperationId: string,
    usd: number,
    responseModel?: string,
    tokens?: unknown,
  ) => {
    const { providerCostCents, customerChargeExactCents } =
      customerAiChargeCentsFromOpenRouterUsd(usd);
    await billing.settle({
      operationId: settleOperationId,
      meterId: 'ai',
      nativeUnits: customerChargeExactCents,
      customerChargeCents: Math.round(customerChargeExactCents),
      providerCostCents,
      operationClass,
      provider: 'openrouter',
      ...(input.model ? { model: input.model } : {}),
      ...(ctx.source ? { source: ctx.source } : {}),
      ...(ctx.deliverySurface ? { deliverySurface: ctx.deliverySurface } : {}),
      billable: ctx.billable !== false,
      metadata: aiLedgerMetadata({ usd, stage: input.stage, responseModel, tokens }),
    });
  };

  if (skipProvider) {
    if (!reserved.alreadySettled) {
      const usd = typeof existingMeta.openrouter_usd === 'number' ? existingMeta.openrouter_usd : 0;
      const responseModel =
        typeof existingMeta.response_model === 'string' ? existingMeta.response_model : undefined;
      await settleUsd(operationId, usd, responseModel, existingMeta.tokens);
    }
    return existingMeta.provider_value as T;
  }

  let value: T;
  let finish: OpenRouterFinishEvent | undefined;
  let responseModel: string | undefined;
  let tokens: AiTokenUsage | undefined;
  try {
    ({
      value,
      finish,
      model: responseModel,
      tokens,
    } = await fn(existingMeta.vision_budget_enforced === true));
  } catch (err) {
    const failedFinish = openRouterFinishFromCaughtError(err);
    const failedUsd = failedFinish ? openRouterUsdCostFromFinishEvent(failedFinish) : 0;
    if (failedUsd > 0) {
      await reserved.recordFailedAiAttempt({
        openRouterUsd: failedUsd,
        operationClass,
        billable: ctx.billable !== false,
        ...(input.model ? { model: input.model } : {}),
        ...(ctx.source ? { source: ctx.source } : {}),
        ...(ctx.deliverySurface ? { deliverySurface: ctx.deliverySurface } : {}),
      });
      try {
        await commitStoredFailedAttempts({
          db: ctx.db,
          teamId: ctx.teamId,
          operationId,
          billing,
        });
      } catch (settleErr) {
        log.warn(
          { err: settleErr, teamId: ctx.teamId, operationId },
          'failed AI attempt settlement deferred to maintenance',
        );
        throw err;
      }
    }
    await billing.release(operationId);
    throw err;
  }
  const usd = finish ? openRouterUsdCostFromFinishEvent(finish) : 0;
  tokens ??= finish ? aiTokenUsageFromFinishEvent(finish) : undefined;
  // Guest answers are only delivered after the caller rechecks sharing. Keep
  // settlement recoverable without retaining or replaying the answer.
  const providerValue =
    ctx.operationClass === 'guest_ask' ? undefined : jsonSafeProviderValue(value);
  await billing.patchReservationMetadata(operationId, {
    provider_completed: true,
    worker_settlement_pending: true,
    openrouter_usd: usd,
    operation_class: operationClass,
    stage: input.stage,
    ...(input.model ? { model: input.model } : {}),
    ...(responseModel ? { response_model: responseModel } : {}),
    ...(tokens ? { tokens } : {}),
    ...(ctx.source ? { source: ctx.source } : {}),
    ...(ctx.deliverySurface ? { delivery_surface: ctx.deliverySurface } : {}),
    ...(ctx.billable === false ? { billable: false } : {}),
    ...(providerValue === undefined ? {} : { provider_value: providerValue }),
  });
  // Keep the reservation if settle fails after OpenRouter work succeeded.
  // Releasing here would let a worker retry mint a new `ai:` operation id
  // and pay the provider a second time while the first call stays uncharged.
  await settleUsd(operationId, usd, responseModel, tokens);
  return value;
}

export async function snapshotTeamStorageGbMonth(input: {
  db: Db;
  teamId: string;
  day?: string;
}): Promise<{ gb: number; settled: boolean }> {
  return snapshotStorageDays(input);
}

async function snapshotStorageDays(
  input: { db: Db; teamId: string; day?: string },
  settleBefore?: Date,
): Promise<{ gb: number; settled: boolean }> {
  const days = input.day ? [input.day] : await unrecordedStorageDays(input.db, input.teamId);
  if (days.length === 0) return { gb: 0, settled: false };
  const [account] = await input.db
    .select()
    .from(teamBillingAccounts)
    .where(eq(teamBillingAccounts.teamId, input.teamId))
    .limit(1);
  const livePlan = account ? effectiveBillingPlanId(account) : 'free';
  let lastGb = 0;
  let settled = false;
  for (const day of days) {
    if (await teamDisabledOnDay(input.db, input.teamId, day, settleBefore)) continue;
    const gb = await storageGbOnUtcDay(input.db, input.teamId, day);
    lastGb = gb;
    if (gb <= 0) continue;
    const gbMonthSlice = gb / daysInUtcMonth(new Date(`${day}T00:00:00.000Z`));
    const replayPeriodYm = day.slice(0, 7);
    const usageAt = new Date(`${day}T12:00:00.000Z`);
    const previous = await currentMeterNativeUnits(
      input.db,
      input.teamId,
      'storage_gb_month',
      replayPeriodYm,
    );
    const pricingPlanId = await billingPlanIdOnDay({
      db: input.db,
      teamId: input.teamId,
      day,
      account: account ?? { planId: 'free' },
    });
    const differentPlan = pricingPlanId !== livePlan;
    const recoverHistorical = storageDayRecoversWithoutLiveAdmission({
      day,
      pricingPlanId,
      livePlanId: livePlan,
      pricingPeriodYm: replayPeriodYm,
    });
    const result = await (settleBefore ? settleLifecycleHistory : settleTeamMeter)({
      db: input.db,
      teamId: input.teamId,
      operationId: storageOperationId(input.teamId, day),
      meterId: 'storage_gb_month',
      nativeUnits: gbMonthSlice,
      customerChargeCents: cumulativeChargeDeltaCents({
        meterId: 'storage_gb_month',
        previousNativeUnits: previous,
        nextNativeUnits: previous + gbMonthSlice,
      }),
      operationClass: 'storage_snapshot',
      source: 'janitor',
      usageAt,
      pricingPeriodYm: replayPeriodYm,
      ...(recoverHistorical ? { recoverHistorical: true } : {}),
      ...(differentPlan ? { pricingPlanId } : {}),
    });
    settled = result.ok || settled;
  }
  return { gb: lastGb, settled };
}

async function storageGbOnUtcDay(db: Db, teamId: string, day: string): Promise<number> {
  const startOfDay = new Date(`${day}T00:00:00.000Z`);
  const endOfDay = new Date(`${day}T23:59:59.999Z`);
  const [row] = await db
    .select({
      bytes: sql<string | number>`COALESCE(SUM(${documentVersions.byteSize})::bigint, 0)`,
    })
    .from(documentVersions)
    .innerJoin(documents, eq(documents.id, documentVersions.documentId))
    .where(
      and(
        eq(documentVersions.teamId, teamId),
        sql`${documentVersions.byteSize} IS NOT NULL`,
        sql`${documentVersions.createdAt} <= ${endOfDay}`,
        or(isNull(documents.deletedAt), sql`${documents.deletedAt} >= ${startOfDay}`),
        sql`NOT EXISTS (
          SELECT 1
          FROM jsonb_array_elements(
            CASE
              WHEN jsonb_typeof(${documents.metadata} -> 'absence_intervals') = 'array'
              THEN ${documents.metadata} -> 'absence_intervals'
              ELSE '[]'::jsonb
            END
          ) AS absence(interval)
          WHERE (absence.interval ->> 'startedAt')::timestamptz < ${startOfDay}
            AND (absence.interval ->> 'endedAt')::timestamptz >= ${endOfDay}
        )`,
      ),
    );
  return storageGbFromBytes(Number(row?.bytes ?? 0));
}

/** Days in the trailing 31-day window, including the previous calendar month. */
function lookbackDays(): string[] {
  const today = utcDay();
  return utcDaysInclusive(addUtcDays(today, -31), today);
}

/** A longer gap in a daily meter is waived, not recovered. */
const MAX_RECOVERED_GAP_DAYS = 3;

/**
 * Latest recorded day a daily meter resumes from. With no recorded day, or
 * none recent enough, metering starts on `lastDay` without charging the gap.
 */
function dailyMeterResumeDay(recordedDays: string[], lastDay: string): string {
  const oldest = addUtcDays(lastDay, -(MAX_RECOVERED_GAP_DAYS + 1));
  const recent = recordedDays.filter((day) => day >= oldest && day <= lastDay).sort();
  return recent.at(-1) ?? lastDay;
}

function storageOperationId(teamId: string, day: string): string {
  return `storage_gb:${teamId}:${day}`;
}

async function recordedStorageDays(db: Db, teamId: string, lastDay: string): Promise<string[]> {
  const days = utcDaysInclusive(addUtcDays(lastDay, -(MAX_RECOVERED_GAP_DAYS + 1)), lastDay);
  const recorded = await recordedOperationIds(
    db,
    teamId,
    days.map((day) => storageOperationId(teamId, day)),
  );
  return days.filter((day) => recorded.has(storageOperationId(teamId, day)));
}

async function unrecordedStorageDays(db: Db, teamId: string): Promise<string[]> {
  const today = utcDay();
  const recorded = await recordedStorageDays(db, teamId, today);
  return utcDaysInclusive(dailyMeterResumeDay(recorded, today), today).filter(
    (day) => !recorded.includes(day),
  );
}

/**
 * A missed day, another plan, or another month is usage that already happened.
 * Today's snapshot on the live plan still reserves against current admission.
 */
function storageDayRecoversWithoutLiveAdmission(input: {
  day: string;
  pricingPlanId: BillingPlanId;
  livePlanId: BillingPlanId;
  pricingPeriodYm: string;
}): boolean {
  if (input.day < utcDay()) return true;
  if (input.pricingPlanId !== input.livePlanId) return true;
  return input.pricingPeriodYm !== utcDay().slice(0, 7);
}

function addUtcDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00.000Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return utcDay(date);
}

function utcDaysInclusive(from: string, to: string): string[] {
  if (from > to) return [];
  const days: string[] = [];
  let cursor = from;
  while (cursor <= to) {
    days.push(cursor);
    cursor = addUtcDays(cursor, 1);
  }
  return days;
}

async function recordedOperationIds(
  db: Db,
  teamId: string,
  operationIds: string[],
): Promise<Set<string>> {
  if (operationIds.length === 0) return new Set();
  const rows = await db
    .select({ operationId: billingUsageLedger.operationId })
    .from(billingUsageLedger)
    .where(
      and(
        eq(billingUsageLedger.teamId, teamId),
        inArray(billingUsageLedger.operationId, operationIds),
      ),
    );
  return new Set(rows.map((row) => row.operationId));
}

function intervalOverlapsUtcDay(startedAt: Date, endedAt: Date | null, day: string): boolean {
  const startOfDay = new Date(`${day}T00:00:00.000Z`);
  const endOfDay = new Date(`${day}T23:59:59.999Z`);
  if (startedAt > endOfDay) return false;
  return endedAt === null || endedAt >= startOfDay;
}

interface MemberInterval {
  userId: string;
  createdAt: Date;
  removedAt: Date | null;
  priorIntervals?: TeamMemberPriorInterval[] | null;
}

function membersActiveOnDay<T extends MemberInterval>(members: T[], day: string): T[] {
  return members.filter((member) => {
    if (intervalOverlapsUtcDay(member.createdAt, member.removedAt, day)) return true;
    return (member.priorIntervals ?? []).some((interval) =>
      intervalOverlapsUtcDay(new Date(interval.startedAt), new Date(interval.endedAt), day),
    );
  });
}

async function planEntitlementForMemberDay(input: {
  db: Db;
  teamId: string;
  day: string;
  account: BillingOperatorAccount;
}): Promise<{
  planId: BillingPlanId;
  hasRecordedMemberDays: boolean;
  included: number | null;
  additionalMemberCents: number | null;
  meteredDiscountPercent: number | null;
}> {
  const [existing] = await input.db
    .select({
      planId: billingMemberDayLedger.planId,
      createdAt: billingMemberDayLedger.createdAt,
      pricingTerms: billingMemberDayLedger.pricingTerms,
    })
    .from(billingMemberDayLedger)
    .where(
      and(
        eq(billingMemberDayLedger.teamId, input.teamId),
        eq(billingMemberDayLedger.day, input.day),
      ),
    )
    .orderBy(asc(billingMemberDayLedger.createdAt))
    .limit(1);
  const stampedPlanId =
    existing?.planId && isBillingPlanId(existing.planId) ? existing.planId : null;
  if (stampedPlanId && existing?.pricingTerms) {
    return {
      planId: stampedPlanId,
      hasRecordedMemberDays: true,
      included: existing.pricingTerms.includedActiveMembers,
      additionalMemberCents: existing.pricingTerms.additionalMemberCents,
      meteredDiscountPercent: existing.pricingTerms.meteredDiscountPercent,
    };
  }
  // A missed day has no stamp yet. One helper applies plan history, comp
  // expiry, and a contractual Enterprise plan before the first write.
  const planId =
    stampedPlanId ??
    (await billingPlanIdOnDay({
      db: input.db,
      teamId: input.teamId,
      day: input.day,
      account: input.account,
    }));
  // The first daily fact fixes the pricing instant. For missed days, use
  // end-of-day terms. Audit before/after snapshots also recover cleared or
  // replaced overrides; expiry is evaluated at usage time, never at replay time.
  const at = new Date(
    Math.min(
      Date.now(),
      existing?.createdAt.getTime() ?? Infinity,
      new Date(`${input.day}T23:59:59.999Z`).getTime(),
    ),
  );
  const [previous] = await input.db
    .select()
    .from(billingOperatorAudit)
    .where(
      and(eq(billingOperatorAudit.teamId, input.teamId), lte(billingOperatorAudit.createdAt, at)),
    )
    .orderBy(desc(billingOperatorAudit.createdAt))
    .limit(1);
  const [next] = previous
    ? []
    : await input.db
        .select()
        .from(billingOperatorAudit)
        .where(
          and(
            eq(billingOperatorAudit.teamId, input.teamId),
            gt(billingOperatorAudit.createdAt, at),
          ),
        )
        .orderBy(asc(billingOperatorAudit.createdAt))
        .limit(1);
  const snapshot = previous?.after ?? next?.before;
  // Fresh current-day facts use the locked live account (including Enterprise
  // terms activated by a webhook). Legacy/backfilled facts use audit history.
  const source =
    !existing && input.day === utcDay()
      ? input.account
      : snapshot?.planId === planId
        ? snapshot
        : input.account;
  const override =
    source.planId === planId && source.priceOverride
      ? assertPriceOverride(source.priceOverride)
      : null;
  const rawExpiry = source.priceOverrideExpiresAt;
  const expiresAt =
    typeof rawExpiry === 'string' || rawExpiry instanceof Date ? new Date(rawExpiry) : null;
  if (expiresAt && Number.isNaN(expiresAt.getTime()))
    throw new Error('Invalid historical price override expiry');
  const terms = resolveTeamCommercialTerms(
    {
      planId,
      billingState: 'free',
      spendCapCents: 0,
      priceOverride: override,
      priceOverrideExpiresAt: expiresAt,
    },
    at,
  );
  return {
    planId,
    hasRecordedMemberDays: stampedPlanId !== null,
    included: terms.includedActiveMembers,
    additionalMemberCents: terms.additionalMemberCents,
    meteredDiscountPercent: terms.meteredDiscountPercent,
  };
}

function memberDayOperationId(teamId: string, day: string, userId: string): string {
  return `member_days:${teamId}:${day}:${userId}`;
}

/**
 * Days whose member facts or charges are incomplete, read without a lock.
 * Recorded days stay eligible for the whole lookback, so a charge refused
 * while billing was paused settles once billing recovers.
 */
async function incompleteMemberDays(
  db: Db,
  teamId: string,
  roster: MemberInterval[],
): Promise<string[]> {
  const window = lookbackDays();
  const today = utcDay();
  const facts = await db
    .select({
      day: billingMemberDayLedger.day,
      userIds: sql<string[]>`jsonb_agg(${billingMemberDayLedger.userId})`,
      billableUserIds: sql<
        string[]
      >`COALESCE(jsonb_agg(${billingMemberDayLedger.userId} ORDER BY ${billingMemberDayLedger.userId}) FILTER (WHERE ${billingMemberDayLedger.billable}), '[]'::jsonb)`,
      unpriced: sql<boolean>`bool_or(${billingMemberDayLedger.pricingTerms} IS NULL)`,
      included: sql<
        number | null
      >`min((${billingMemberDayLedger.pricingTerms} ->> 'includedActiveMembers')::int)`,
      memberCents: sql<
        number | null
      >`min((${billingMemberDayLedger.pricingTerms} ->> 'additionalMemberCents')::numeric)::float8`,
    })
    .from(billingMemberDayLedger)
    .where(
      and(
        eq(billingMemberDayLedger.teamId, teamId),
        gte(billingMemberDayLedger.day, window[0] ?? today),
      ),
    )
    .groupBy(billingMemberDayLedger.day);

  const incomplete = new Set(facts.filter((fact) => fact.unpriced).map((fact) => fact.day));
  const chargeDays = new Map(
    facts.flatMap((fact) =>
      fact.included === null || (fact.memberCents ?? 0) <= 0
        ? []
        : fact.billableUserIds
            .slice(fact.included)
            .map((userId) => [memberDayOperationId(teamId, fact.day, userId), fact.day] as const),
    ),
  );
  const charged = await recordedOperationIds(db, teamId, [...chargeDays.keys()]);
  for (const [operationId, day] of chargeDays) if (!charged.has(operationId)) incomplete.add(day);

  const recordedMembers = new Map(facts.map((fact) => [fact.day, new Set(fact.userIds)]));
  const resumeDay = dailyMeterResumeDay([...recordedMembers.keys()], today);
  const missingFacts = utcDaysInclusive(resumeDay, today).filter((day) =>
    membersActiveOnDay(roster, day).some((member) => !recordedMembers.get(day)?.has(member.userId)),
  );
  if (missingFacts.length > 0) {
    const [account] = await db
      .select({ planId: teamBillingAccounts.planId, seatTerms: teamBillingAccounts.teamSeatTerms })
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, teamId))
      .limit(1);
    // Seat-priced Team workspaces pay per seat and never gain daily facts.
    if (account?.planId !== 'team' || !account.seatTerms) {
      for (const day of missingFacts) incomplete.add(day);
    }
  }
  return [...incomplete].sort();
}

async function accrueTeamMemberDaysForDay(input: {
  db: Db;
  teamId: string;
  day: string;
  planId: BillingPlanId;
  meteredDiscountPercent: number | null;
  included: number | null;
  additionalMemberCents: number | null;
  settleBefore?: Date;
}): Promise<{ extraMembers: number; chargeCents: number }> {
  const { day, planId, included } = input;
  const additionalMemberCents = input.additionalMemberCents;
  if (
    planId === 'free' ||
    included === null ||
    additionalMemberCents === null ||
    additionalMemberCents <= 0
  ) {
    return { extraMembers: 0, chargeCents: 0 };
  }
  const billableRows = await input.db
    .select({ userId: billingMemberDayLedger.userId })
    .from(billingMemberDayLedger)
    .where(
      and(
        eq(billingMemberDayLedger.teamId, input.teamId),
        eq(billingMemberDayLedger.day, day),
        eq(billingMemberDayLedger.billable, true),
      ),
    )
    .orderBy(asc(billingMemberDayLedger.userId));
  const extraRows = billableRows.slice(included);
  if (extraRows.length === 0) {
    return { extraMembers: 0, chargeCents: 0 };
  }
  const period = day.slice(0, 7);
  let previousNative = await currentMeterNativeUnits(input.db, input.teamId, 'member_days', period);
  const daysInMonth = daysInPeriodYm(period);
  let chargeCents = 0;
  for (const extra of extraRows) {
    const nextChargeCents = memberDayChargeDelta({
      previousNativeUnits: previousNative,
      nextNativeUnits: previousNative + 1,
      centsPerMemberMonth: additionalMemberCents,
      daysInMonth,
    });
    const result = await (input.settleBefore ? settleLifecycleHistory : settleTeamMeter)({
      db: input.db,
      teamId: input.teamId,
      operationId: memberDayOperationId(input.teamId, day, extra.userId),
      meterId: 'member_days',
      nativeUnits: 1,
      customerChargeCents: nextChargeCents,
      operationClass: 'member_day',
      source: 'janitor',
      billable: true,
      persistWhenDenied: true,
      usageAt: new Date(`${day}T12:00:00.000Z`),
      pricingPeriodYm: period,
      pricingPlanId: planId,
      pricingAdditionalMemberCents: additionalMemberCents,
      pricingMemberDiscountPercent: input.meteredDiscountPercent,
    });
    if (result.ok && !result.duplicate) {
      previousNative += 1;
      chargeCents += nextChargeCents;
    }
  }
  return { extraMembers: extraRows.length, chargeCents };
}

export async function accrueTeamMemberDays(input: {
  db: Db;
  teamId: string;
  day?: string;
}): Promise<{ extraMembers: number; chargeCents: number }> {
  return accrueMemberDays(input);
}

async function accrueMemberDays(
  input: { db: Db; teamId: string; day?: string },
  settleBefore?: Date,
): Promise<{ extraMembers: number; chargeCents: number }> {
  const roster = await input.db
    .select({
      userId: teamMembers.userId,
      role: teamMembers.role,
      createdAt: teamMembers.createdAt,
      removedAt: teamMembers.removedAt,
      priorIntervals: teamMembers.priorIntervals,
    })
    .from(teamMembers)
    .where(and(eq(teamMembers.teamId, input.teamId), inArray(teamMembers.role, FULL_MEMBER_ROLES)));
  const days = input.day ? [input.day] : await incompleteMemberDays(input.db, input.teamId, roster);

  let extraMembers = 0;
  let chargeCents = 0;
  for (const day of days) {
    if (await teamDisabledOnDay(input.db, input.teamId, day, settleBefore)) continue;
    const members =
      input.day && !settleBefore
        ? roster.filter((member) => member.removedAt === null)
        : membersActiveOnDay(roster, day);
    // Serialize the first daily facts with operator changes. Every member on
    // the day, including later arrivals and zero-charge seats, shares this stamp.
    const entitlement = await input.db.transaction(async (tx) => {
      const db = tx as unknown as Db;
      const [account] = await db
        .select()
        .from(teamBillingAccounts)
        .where(eq(teamBillingAccounts.teamId, input.teamId))
        .limit(1)
        .for('update');
      const terms = await planEntitlementForMemberDay({
        db,
        teamId: input.teamId,
        day,
        account: account ?? { planId: 'free', billingState: 'free', spendCapCents: 0 },
      });
      const pricingTerms = {
        includedActiveMembers: terms.included,
        additionalMemberCents: terms.additionalMemberCents,
        meteredDiscountPercent: terms.meteredDiscountPercent,
      };
      const seatPricing =
        terms.planId === 'team' &&
        ((await historicalTeamSeatPricingOnDay({ db, teamId: input.teamId, day })) ??
          Boolean(account?.teamSeatTerms));
      if (seatPricing && !terms.hasRecordedMemberDays) return null;
      // Previously stamped legacy facts need settlement even if the workspace
      // started seat pricing later that day. New seats get no legacy facts.
      for (const member of seatPricing ? [] : members) {
        await db
          .insert(billingMemberDayLedger)
          .values({
            teamId: input.teamId,
            userId: member.userId,
            day,
            planId: terms.planId,
            role: member.role,
            billable: terms.planId !== 'free',
            chargeCents: 0,
            pricingTerms,
          })
          .onConflictDoNothing();
      }
      // Nullable migration rows are recovered once from the operator history.
      await db
        .update(billingMemberDayLedger)
        .set({ pricingTerms })
        .where(
          and(
            eq(billingMemberDayLedger.teamId, input.teamId),
            eq(billingMemberDayLedger.day, day),
            isNull(billingMemberDayLedger.pricingTerms),
          ),
        );
      return terms;
    });
    if (!entitlement) continue;
    const result = await accrueTeamMemberDaysForDay({
      db: input.db,
      teamId: input.teamId,
      day,
      planId: entitlement.planId,
      included: entitlement.included,
      additionalMemberCents: entitlement.additionalMemberCents,
      meteredDiscountPercent: entitlement.meteredDiscountPercent,
      ...(settleBefore ? { settleBefore } : {}),
    });
    extraMembers = result.extraMembers;
    chargeCents += result.chargeCents;
  }
  return { extraMembers, chargeCents };
}

/**
 * Finish Ask settlements that recorded provider usage and then failed to
 * write the ledger. One row's failure does not stop the rest of the tick.
 */
async function reviveReservationForSettlement(
  db: Db,
  row: typeof billingUsageReservations.$inferSelect,
): Promise<void> {
  if (row.state === 'reserved') return;
  await db
    .update(billingUsageReservations)
    .set({ state: 'reserved', updatedAt: new Date() })
    .where(
      and(
        eq(billingUsageReservations.id, row.id),
        inArray(billingUsageReservations.state, ['expired', 'released']),
      ),
    );
}

async function settleCompletedWorkerAiReservation(
  db: Db,
  row: typeof billingUsageReservations.$inferSelect,
  metadata: Record<string, unknown>,
): Promise<void> {
  await reviveReservationForSettlement(db, row);
  const usd =
    metadataNumber(metadata, 'openrouter_usd') ??
    metadataNumber(metadata, 'pending_openrouter_usd') ??
    0;
  const { providerCostCents, customerChargeExactCents } =
    customerAiChargeCentsFromOpenRouterUsd(usd);
  const operationClass =
    typeof metadata.operation_class === 'string' ? metadata.operation_class : 'worker_ai';
  const model = typeof metadata.model === 'string' ? metadata.model : undefined;
  const source = typeof metadata.source === 'string' ? metadata.source : 'worker';
  const deliverySurface =
    typeof metadata.delivery_surface === 'string' ? metadata.delivery_surface : undefined;
  const billing = createBillingScope({
    db,
    teamId: row.teamId,
    userId: BILLING_SYSTEM_USER_ID,
    ensureMember: () => Promise.resolve('owner'),
  });
  await billing.settle({
    operationId: row.operationId,
    meterId: 'ai',
    nativeUnits: customerChargeExactCents,
    customerChargeCents: Math.round(customerChargeExactCents),
    providerCostCents,
    operationClass,
    provider: 'openrouter',
    ...(model ? { model } : {}),
    source,
    ...(deliverySurface ? { deliverySurface } : {}),
    billable: metadata.billable !== false,
    metadata: aiLedgerMetadata({
      usd,
      stage: metadataString(metadata, 'stage'),
      responseModel: metadataString(metadata, 'response_model'),
      tokens: metadata.tokens,
    }),
  });
}

/**
 * Finish settlements that recorded provider usage and then failed to write
 * the ledger. Ask rows use `pending_settlement`. Worker AI rows use
 * `worker_settlement_pending` / `provider_completed`. Failed provider attempts
 * use `pending_failed_attempt_settlement` and are drained before the TTL
 * sweep, including a row that already expired. One row's failure does not
 * stop the rest of the tick.
 */
export async function settlePendingBillingReservations(db: Db, teamId?: string): Promise<number> {
  const rows = await db
    .select()
    .from(billingUsageReservations)
    .where(
      and(
        teamId ? eq(billingUsageReservations.teamId, teamId) : undefined,
        billingReservationSettlementPending(billingUsageReservations),
      ),
    );
  let settled = 0;
  for (const row of rows) {
    const metadata = reservationMetadataRecord(row.metadata);
    const billing = billingScope({ db, teamId: row.teamId, userId: BILLING_SYSTEM_USER_ID });
    if (metadata.pending_failed_attempt_settlement === true) {
      try {
        await commitStoredFailedAttempts({
          db,
          teamId: row.teamId,
          operationId: row.operationId,
          billing,
        });
      } catch (err) {
        log.warn(
          { err, teamId: row.teamId, operationId: row.operationId },
          'pending failed-attempt settlement failed',
        );
        continue;
      }
      if (
        metadata.pending_meter !== 'email_units' &&
        metadata.pending_settlement !== true &&
        !reservationKeepsProviderResult(metadata)
      ) {
        await billing.release(row.operationId);
        settled += 1;
        continue;
      }
    }
    if (metadata.pending_meter === 'recall_minutes') {
      const minutes = Math.max(
        0,
        Math.trunc(metadataNumber(metadata, 'pending_recall_minutes') ?? 0),
      );
      const meetingId =
        typeof metadata.meeting_id === 'string' ? metadata.meeting_id : row.operationId;
      const source =
        typeof metadata.pending_source === 'string' ? metadata.pending_source : 'meeting_recall';
      try {
        await billing.settle({
          operationId: row.operationId,
          meterId: 'recall_minutes',
          nativeUnits: minutes,
          customerChargeCents: recallChargeCents(minutes),
          operationClass: 'meeting_bot',
          provider: 'recall',
          source,
          metadata: { meeting_id: meetingId },
        });
        settled += 1;
      } catch (err) {
        log.warn(
          { err, teamId: row.teamId, operationId: row.operationId },
          'pending recall settlement failed',
        );
      }
      continue;
    }
    if (metadata.pending_meter === 'email_units') {
      const units = metadataNumber(metadata, 'pending_email_units') ?? 0;
      const operationClass =
        typeof metadata.pending_operation_class === 'string'
          ? metadata.pending_operation_class
          : 'email_outbound';
      try {
        await settleEmailUnits({
          db,
          teamId: row.teamId,
          operationId: row.operationId,
          units,
          operationClass,
        });
        settled += 1;
      } catch (err) {
        log.warn(
          { err, teamId: row.teamId, operationId: row.operationId },
          'pending email settlement failed',
        );
      }
      continue;
    }
    if (reservationKeepsProviderResult(metadata) && metadata.pending_settlement !== true) {
      try {
        await settleCompletedWorkerAiReservation(db, row, metadata);
        settled += 1;
      } catch (err) {
        log.warn(
          { err, teamId: row.teamId, operationId: row.operationId },
          'pending worker settlement failed',
        );
      }
      continue;
    }
    const openRouterUsd = metadataNumber(metadata, 'pending_openrouter_usd') ?? 0;
    const deliverySurface =
      typeof metadata.pending_delivery_surface === 'string'
        ? metadata.pending_delivery_surface
        : 'ask';
    const model = typeof metadata.pending_model === 'string' ? metadata.pending_model : undefined;
    const stageUsd = metadata.pending_stage_usd;
    try {
      await settleAskAiFromOpenRouterUsd(billing, {
        operationId: row.operationId,
        openRouterUsd,
        deliverySurface,
        stage: (metadataString(metadata, 'pending_stage') ?? 'agent.turn') as AiStage,
        ...(stageUsd && typeof stageUsd === 'object' ? { stageUsd } : {}),
        ...(metadata.provider_usage_incomplete === true ? { providerUsageIncomplete: true } : {}),
        ...(model ? { model } : {}),
      });
      settled += 1;
    } catch (err) {
      log.warn(
        { err, teamId: row.teamId, operationId: row.operationId },
        'pending billing settlement failed',
      );
    }
  }
  return settled;
}

function metadataString(metadata: Record<string, unknown>, key: string): string | undefined {
  const value = metadata[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Ledger metadata for one OpenRouter settlement. `stage` names the feature;
 * `response_model` differs from the row's requested `model` on fallback.
 */
function aiLedgerMetadata(input: {
  usd: number;
  stage: string | undefined;
  responseModel?: string | undefined;
  /** Counts from `AiTokenUsage`, live or read back from the reservation. */
  tokens?: unknown;
}): Record<string, unknown> {
  return {
    openrouter_usd: input.usd,
    ...(input.stage ? { stage: input.stage } : {}),
    ...(input.responseModel ? { response_model: input.responseModel } : {}),
    ...(input.tokens ? { tokens: input.tokens } : {}),
  };
}

function metadataNumber(metadata: Record<string, unknown>, key: string): number | undefined {
  const value = metadata[key];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

/** Failed jobs are kept a day; after that no retry needs the stored result. */
const PROVIDER_RESULT_RETENTION_MS = 24 * 60 * 60_000;
const PROVIDER_RESULT_CLEAR_BATCH = 500;

/** Model output is kept with a settled reservation only while its job can still replay it. */
async function clearSettledProviderResults(db: Db): Promise<void> {
  const settledBefore = new Date(Date.now() - PROVIDER_RESULT_RETENTION_MS);
  const expired = db
    .select({ id: billingUsageReservations.id })
    .from(billingUsageReservations)
    .where(
      and(
        eq(billingUsageReservations.state, 'settled'),
        lt(billingUsageReservations.updatedAt, settledBefore),
        sql`${billingUsageReservations.metadata} ? 'provider_value'`,
      ),
    )
    .limit(PROVIDER_RESULT_CLEAR_BATCH);
  await db
    .update(billingUsageReservations)
    .set({
      metadata: sql`(${billingUsageReservations.metadata} - 'provider_value') || '{"provider_value_cleared": true}'::jsonb`,
    })
    .where(inArray(billingUsageReservations.id, expired));
}

/**
 * Every step runs even when another fails, so one workspace or provider outage
 * does not stop the rest. Failures are thrown together for the janitor to report.
 */
export async function runBillingMaintenanceTick(db: Db): Promise<{ teams: number }> {
  const failures: unknown[] = [];
  const attempt = async (step: string, run: () => Promise<unknown>, teamId?: string) => {
    try {
      await run();
    } catch (err) {
      log.error({ err, step, teamId }, 'billing maintenance step failed');
      failures.push(err);
    }
  };
  await attempt('recall_leave', () => leaveOverdueRecallBots(db));
  await attempt('pending_settlements', () => settlePendingBillingReservations(db));
  await attempt('stale_reservations', () => expireStaleBillingReservations({ db }));
  await attempt('provider_results', () => clearSettledProviderResults(db));
  await attempt('shadow_billing', () => reconcileShadowBillingFromChargesEnabled(db));
  const provider = createPolarBillingProvider();
  if (provider) {
    await attempt('polar_usage', () => flushPendingPolarUsageIngest({ db, provider }));
  }
  await attempt('scheduled_cancellations', () =>
    applyElapsedScheduledCancellations(db, new Date(), { provider }),
  );
  const rows = await db.select({ id: teams.id }).from(teams);
  for (const { id: teamId } of rows) {
    if (provider) {
      await attempt('team_seats', () => reconcileTeamPaidSeats({ db, teamId, provider }), teamId);
    }
    await attempt(
      'included_discount',
      () => resetIncludedDiscountIfPeriodElapsed({ db, teamId }),
      teamId,
    );
    await attempt('storage', () => snapshotTeamStorageGbMonth({ db, teamId }), teamId);
    await attempt('member_days', () => accrueTeamMemberDays({ db, teamId }), teamId);
  }
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Billing maintenance steps failed');
  }
  return { teams: rows.length };
}

async function reconcileShadowBillingFromChargesEnabled(db: Db): Promise<void> {
  const shadowBilling = shadowBillingFromChargesEnabled();
  await db
    .update(teamBillingAccounts)
    .set({ shadowBilling, updatedAt: new Date() })
    .where(eq(teamBillingAccounts.shadowBilling, !shadowBilling));
}

export async function resetIncludedDiscountIfPeriodElapsed(input: {
  db: Db;
  teamId: string;
  now?: Date;
}): Promise<boolean> {
  const now = input.now ?? new Date();
  const [current] = await input.db
    .select()
    .from(teamBillingAccounts)
    .where(eq(teamBillingAccounts.teamId, input.teamId))
    .limit(1);
  if (!current || !includedDiscountMayRoll(current, now)) return false;
  return input.db.transaction(async (tx) => {
    const [account] = await tx
      .select()
      .from(teamBillingAccounts)
      .where(eq(teamBillingAccounts.teamId, input.teamId))
      .limit(1)
      .for('update');
    if (!account) return false;
    const rolled = await rollIncludedDiscountIfElapsed(tx, account, now, {
      openMissingBounds: true,
    });
    return rolled.rolled;
  });
}

/** Daily meters waive any day overlapping a disabled interval, including after restoration. */
async function teamDisabledOnDay(db: Db, teamId: string, day: string, settleBefore?: Date) {
  const [team] = await db
    .select({
      periods: teams.disabledPeriods,
      disabledAt: teams.disabledAt,
      deleting: teams.deletionStartedAt,
    })
    .from(teams)
    .where(eq(teams.id, teamId));
  if (!team) return true;
  if (settleBefore) {
    if (!team.deleting || !team.disabledAt || day >= utcDay(settleBefore)) return true;
  } else if (team.deleting || team.disabledAt) return true;
  const start = new Date(`${day}T00:00:00Z`).getTime();
  return team.periods.some(
    (period) =>
      new Date(period.start).getTime() < start + 86400000 &&
      (!period.end || new Date(period.end).getTime() >= start),
  );
}

/** Only the authorized lifecycle maintenance scope uses this historical settlement path. */
export async function settleTeamPreDisableDailyUsage(input: {
  db: Db;
  teamId: string;
  fromDay?: string;
}): Promise<string | undefined> {
  const [team] = await input.db.select().from(teams).where(eq(teams.id, input.teamId));
  if (!team?.disabledAt || !team.deletionStartedAt)
    throw new Error('Deletion settlement requires a disabled team');
  let day = input.fromDay ?? utcDay(team.createdAt);
  const end = utcDay(team.disabledAt);
  const lastDay = addUtcDays(end, -1);
  const storageFrom = dailyMeterResumeDay(
    await recordedStorageDays(input.db, input.teamId, lastDay),
    lastDay,
  );
  const memberDays = (
    await input.db
      .selectDistinct({ day: billingMemberDayLedger.day })
      .from(billingMemberDayLedger)
      .where(eq(billingMemberDayLedger.teamId, input.teamId))
  ).map((row) => row.day);
  const membersFrom = dailyMeterResumeDay(memberDays, lastDay);
  // Checkpoint at most a month per tick. The start is anchored to team creation,
  // so a long suspension cannot age missed charges out of the janitor window.
  for (let count = 0; count < 31 && day < end; count++, day = addUtcDays(day, 1)) {
    if (day >= storageFrom)
      await snapshotStorageDays({ db: input.db, teamId: input.teamId, day }, team.disabledAt);
    if (day >= membersFrom || memberDays.includes(day))
      await accrueMemberDays({ db: input.db, teamId: input.teamId, day }, team.disabledAt);
  }
  return day < end ? day : undefined;
}

async function settleLifecycleHistory(
  input: Parameters<typeof settleTeamMeter>[0],
): Promise<{ ok: true; duplicate: boolean }> {
  const billing = billingScope({
    db: input.db,
    teamId: input.teamId,
    userId: BILLING_SYSTEM_USER_ID,
  });
  const settled = await billing.settle(input);
  return { ok: true, duplicate: settled.duplicate };
}
