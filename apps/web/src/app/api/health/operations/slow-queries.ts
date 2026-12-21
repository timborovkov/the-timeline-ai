import { sql } from 'drizzle-orm';

import { db } from '@/lib/db';

const SLOW_QUERY_MEAN_MS = 1000;
const SLOW_QUERY_MIN_CALLS = 5;
export const SLOW_QUERY_WINDOW_MS = 60 * 60_000;
const BASELINE_KEY = 'timeline:processing-health:statement-baseline';
const REPORTED_STATEMENTS = 5;

/** Cumulative `[calls, total execution ms]` per pg_stat_statements query id. */
export type StatementTotals = Record<string, [calls: number, totalMs: number]>;

export interface StatementBaseline {
  takenAt: number;
  totals: StatementTotals;
}

export interface SlowStatement {
  queryId: string;
  calls: number;
  meanMs: number;
}

/**
 * pg_stat_statements counters only grow, so a lifetime mean hides a statement that
 * turned slow recently. Compare against a baseline that restarts every window instead.
 */
export function evaluateSlowStatements(
  baseline: StatementBaseline | null,
  current: StatementTotals,
  now: number,
): { slow: SlowStatement[]; baseline: StatementBaseline | null } {
  const fresh = { takenAt: now, totals: current };
  if (!baseline || now - baseline.takenAt > 2 * SLOW_QUERY_WINDOW_MS) {
    return { slow: [], baseline: fresh };
  }
  const slow = Object.entries(current)
    .flatMap(([queryId, [calls, totalMs]]) => {
      const [callsBefore, totalMsBefore] = baseline.totals[queryId] ?? [0, 0];
      // Fewer calls than the baseline means the counters were reset in between.
      const reset = calls < callsBefore;
      const windowCalls = reset ? calls : calls - callsBefore;
      const windowMs = reset ? totalMs : totalMs - totalMsBefore;
      if (windowCalls < SLOW_QUERY_MIN_CALLS) return [];
      const meanMs = windowMs / windowCalls;
      return meanMs >= SLOW_QUERY_MEAN_MS
        ? [{ queryId, calls: windowCalls, meanMs: Math.round(meanMs) }]
        : [];
    })
    .sort((a, b) => b.meanMs - a.meanMs)
    .slice(0, REPORTED_STATEMENTS);
  return { slow, baseline: now - baseline.takenAt >= SLOW_QUERY_WINDOW_MS ? fresh : null };
}

async function readStatementTotals(): Promise<StatementTotals> {
  // Cross-workspace operator inventory: counters only, never statement text.
  const rows = await db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '3500ms'`);
    return tx.execute<{ query_id: string; calls: number; total_ms: number }>(sql`
      SELECT queryid::text AS query_id,
             sum(calls)::float8 AS calls,
             sum(total_exec_time)::float8 AS total_ms
        FROM pg_stat_statements(false)
       WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database())
         AND queryid IS NOT NULL
       GROUP BY queryid
    `);
  });
  return Object.fromEntries(rows.map((row) => [row.query_id, [row.calls, row.total_ms]]));
}

interface BaselineStore {
  get: (key: string) => Promise<string | null>;
  set: (key: string, value: string, mode: 'EX', seconds: number) => Promise<unknown>;
}

/** Statements whose mean time over the current window crossed the threshold. */
export async function slowStatements(redis: BaselineStore, now: number): Promise<SlowStatement[]> {
  const [stored, current] = await Promise.all([redis.get(BASELINE_KEY), readStatementTotals()]);
  const result = evaluateSlowStatements(
    stored ? (JSON.parse(stored) as StatementBaseline) : null,
    current,
    now,
  );
  if (result.baseline) {
    await redis.set(
      BASELINE_KEY,
      JSON.stringify(result.baseline),
      'EX',
      (3 * SLOW_QUERY_WINDOW_MS) / 1000,
    );
  }
  return result.slow;
}
