import { type Db, billingUsageLedger } from '@timeline/db';
import { and, eq, gte, inArray, sql } from 'drizzle-orm';

import { daysInPeriodYm, periodYmUtc } from '#src/billing/charge.js';

/**
 * Meters with a meaningful per-day quantity. Storage and extra members accrue
 * as daily slices of a month, so a bar of them would not match what is stored
 * or who is a member that day.
 */
const DAILY_USAGE_METERS = ['ai', 'recall_minutes', 'email_units', 'accepted_sources'] as const;
export type DailyUsageMeter = (typeof DAILY_USAGE_METERS)[number];

export interface DailyUsage {
  /** UTC calendar month, matching the usage counters. */
  periodYm: string;
  daysInMonth: number;
  /** Native units per elapsed UTC day. Index 0 is the first of the month. */
  series: Record<DailyUsageMeter, number[]>;
}

/**
 * This month's settled usage by UTC day. Days follow when usage happened, not
 * when it settled, so each series totals its monthly counter.
 */
export async function loadDailyUsage(db: Db, teamId: string, now: Date): Promise<DailyUsage> {
  const periodYm = periodYmUtc(now);
  const monthStart = new Date(`${periodYm}-01T00:00:00.000Z`);
  const { metadata, meterId, nativeUnits, occurredAt } = billingUsageLedger;
  // Settlement stamps `usage_at` as a UTC ISO instant; older rows only have the ledger time.
  const usageDay = sql`coalesce(
    substring(${metadata}->>'usage_at' from '^\\d{4}-\\d{2}-\\d{2}'),
    to_char(${occurredAt} at time zone 'UTC', 'YYYY-MM-DD')
  )`;
  // A meeting that crosses midnight on the 1st is counted in both months. This
  // month's share belongs to the 1st, although the meeting started before it.
  const units = sql`case
    when jsonb_typeof(${metadata}->'period_segments') = 'array' then (
      select sum((segment->>'native_units')::numeric)
      from jsonb_array_elements(${metadata}->'period_segments') segment
      where segment->>'period_ym' = ${periodYm}
    )
    when left(${usageDay}, 7) = ${periodYm} then ${nativeUnits}
  end`;
  const rows = await db
    .select({
      meterId,
      day: sql<number>`extract(day from greatest(${usageDay}, ${`${periodYm}-01`})::date)::int`.as(
        'usage_day',
      ),
      units: sql<number>`coalesce(sum(${units}), 0)::float8`,
    })
    .from(billingUsageLedger)
    .where(
      and(
        eq(billingUsageLedger.teamId, teamId),
        eq(billingUsageLedger.kind, 'settlement'),
        inArray(meterId, [...DAILY_USAGE_METERS]),
        // Usage settles after it happens, so earlier rows cannot belong to this month.
        gte(occurredAt, monthStart),
      ),
    )
    .groupBy(meterId, sql`usage_day`);

  const emptyDays = () => Array.from({ length: now.getUTCDate() }, () => 0);
  const series: DailyUsage['series'] = {
    ai: emptyDays(),
    recall_minutes: emptyDays(),
    email_units: emptyDays(),
    accepted_sources: emptyDays(),
  };
  for (const row of rows) {
    const meter = DAILY_USAGE_METERS.find((id) => id === row.meterId);
    if (meter && row.day <= series[meter].length) series[meter][row.day - 1] = row.units;
  }
  return { periodYm, daysInMonth: daysInPeriodYm(periodYm), series };
}
