import {
  FIRST_RUN_PHASES,
  type FirstRunPhase,
  type FirstRunState,
} from '@timeline/shared/onboarding';
import type { withTeam } from '@timeline/shared/team-scope';

import { reportCaughtError } from '@/lib/sentry-report';

type TeamScope = ReturnType<typeof withTeam>;
type FirstRunVisitSurface = 'ask' | 'approve' | 'live';

function phasesFrom(first: FirstRunPhase, beforeSurface: FirstRunVisitSurface) {
  return FIRST_RUN_PHASES.slice(
    FIRST_RUN_PHASES.indexOf(first),
    FIRST_RUN_PHASES.indexOf(beforeSurface),
  );
}

/** Phases that a visit to each guided surface moves forward; a visit never moves a run back. */
const ADVANCES_ON_VISIT: Record<FirstRunVisitSurface, readonly FirstRunPhase[]> = {
  ask: phasesFrom('record', 'ask'),
  approve: phasesFrom('record', 'approve'),
  // The live page owns recovery: a failed or still-processing run can go live from there.
  live: [...phasesFrom('processing', 'live'), 'failed'],
};

const GUIDED_PHASES: readonly FirstRunPhase[] = phasesFrom('record', 'live');

export function isGuidedFirstRunPhase(phase: FirstRunPhase): boolean {
  return GUIDED_PHASES.includes(phase);
}

/** Guided surfaces still render without first-run state, so a read failure is reported, not thrown. */
export async function readFirstRunOnVisit(
  scope: TeamScope,
  surface: FirstRunVisitSurface,
): Promise<FirstRunState | null> {
  try {
    return await scope.onboarding.getFirstRun();
  } catch (err) {
    reportCaughtError(err, { surface: 'render', operation: `first_run_${surface}` });
    return null;
  }
}

export async function advanceFirstRunOnVisit(
  scope: TeamScope,
  firstRun: Pick<FirstRunState, 'phase'> | null,
  surface: FirstRunVisitSurface,
): Promise<void> {
  if (!firstRun || !ADVANCES_ON_VISIT[surface].includes(firstRun.phase)) return;
  try {
    await scope.onboarding.setFirstRunPhase(surface);
  } catch (err) {
    reportCaughtError(err, { surface: 'render', operation: `first_run_advance_${surface}` });
  }
}
