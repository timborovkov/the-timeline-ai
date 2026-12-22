import { expect } from '@timeline/test-support';
import { it } from 'bun:test';

import {
  evaluateSlowStatements,
  SLOW_QUERY_WINDOW_MS,
} from '@/app/api/health/operations/slow-queries';

const START = Date.parse('2026-12-21T12:00:00Z');

it('reports only statements that were slow since the baseline, slowest first', () => {
  const baseline = {
    takenAt: START,
    totals: { lifetime_slow: [100, 900_000], regressed: [1000, 50_000], rare: [10, 100] },
  } satisfies Parameters<typeof evaluateSlowStatements>[0];
  const result = evaluateSlowStatements(
    baseline,
    {
      // Slow over its lifetime, fast in this window.
      lifetime_slow: [200, 905_000],
      // Fast over its lifetime, slow in this window.
      regressed: [1010, 100_000],
      // Slow but below the call floor.
      rare: [12, 60_100],
      // First seen in this window.
      introduced: [6, 12_000],
    },
    START + 10 * 60_000,
  );
  expect(result.slow).toEqual([
    { queryId: 'regressed', calls: 10, meanMs: 5000 },
    { queryId: 'introduced', calls: 6, meanMs: 2000 },
  ]);
  expect(result.baseline).toBeNull();
});

it('starts from a new baseline without reporting lifetime totals', () => {
  const totals = { slow: [50, 500_000] } satisfies Parameters<typeof evaluateSlowStatements>[1];
  expect(evaluateSlowStatements(null, totals, START)).toEqual({
    slow: [],
    baseline: { takenAt: START, totals },
  });
  const abandoned = { takenAt: START - 3 * SLOW_QUERY_WINDOW_MS, totals: {} };
  expect(evaluateSlowStatements(abandoned, totals, START).slow).toEqual([]);
});

it('restarts the window after an hour and survives a counter reset', () => {
  const baseline = { takenAt: START, totals: { q: [500, 10_000] as [number, number] } };
  const now = START + SLOW_QUERY_WINDOW_MS;
  const result = evaluateSlowStatements(baseline, { q: [8, 24_000] }, now);
  expect(result.slow).toEqual([{ queryId: 'q', calls: 8, meanMs: 3000 }]);
  expect(result.baseline).toEqual({ takenAt: now, totals: { q: [8, 24_000] } });
});
