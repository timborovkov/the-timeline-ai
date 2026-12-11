import { expect, vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';

const fakes = vi.hoisted(() => ({ reportCaughtError: vi.fn() }));

await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({ reportCaughtError: fakes.reportCaughtError }),
  () => import('@/lib/sentry-report'),
);

const { advanceFirstRunOnVisit, isGuidedFirstRunPhase, readFirstRunOnVisit } =
  await import('@/lib/first-run-visit');

function scope(overrides: { getFirstRun?: () => Promise<unknown> } = {}) {
  return {
    onboarding: {
      getFirstRun: vi.fn(overrides.getFirstRun ?? (() => Promise.resolve(null))),
      setFirstRunPhase: vi.fn(() => Promise.resolve({})),
    },
  };
}

type VisitScope = Parameters<typeof advanceFirstRunOnVisit>[0];

beforeEach(() => fakes.reportCaughtError.mockClear());

describe('first-run visits', () => {
  it('moves guided runs forward to the visited surface and never back', async () => {
    const cases = [
      ['record', 'ask', true],
      ['ask', 'ask', false],
      ['approve', 'ask', false],
      ['record', 'approve', true],
      ['ask', 'approve', true],
      ['approve', 'approve', false],
      ['processing', 'live', true],
      ['failed', 'live', true],
      ['live', 'live', false],
      ['complete', 'live', false],
    ] as const;
    for (const [phase, surface, advances] of cases) {
      const s = scope();
      await advanceFirstRunOnVisit(s as unknown as VisitScope, { phase }, surface);
      expect(s.onboarding.setFirstRunPhase.mock.calls).toEqual(advances ? [[surface]] : []);
    }
  });

  it('treats record, ask and approve as the guided phases', () => {
    expect(['record', 'ask', 'approve'].every((p) => isGuidedFirstRunPhase(p as never))).toBe(true);
    expect(isGuidedFirstRunPhase('live')).toBe(false);
    expect(isGuidedFirstRunPhase('choose')).toBe(false);
  });

  it('reports a failed first-run read and renders without guidance', async () => {
    const error = new Error('database unavailable');
    const s = scope({ getFirstRun: () => Promise.reject(error) });

    expect(await readFirstRunOnVisit(s as unknown as VisitScope, 'approve')).toBeNull();
    expect(fakes.reportCaughtError).toHaveBeenCalledWith(error, {
      surface: 'render',
      operation: 'first_run_approve',
    });
  });
});
