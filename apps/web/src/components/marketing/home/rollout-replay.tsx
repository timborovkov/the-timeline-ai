'use client';

import { createContext, use, useEffect, useMemo, useState, type ReactNode } from 'react';

import trace from '@/components/marketing/home/cited-answer.module.css';
import { PUBLIC_DEMO_STORY } from '@/components/marketing/public-demo-story';

const EVENTS = PUBLIC_DEMO_STORY.landing.events;
const LATEST = EVENTS.length - 1;
// Long enough to read the changed headline and state cells before the next event lands.
const REPLAY_STEP_MS = 2800;

interface RolloutReplayState {
  readonly step: number;
  readonly replaying: boolean;
  readonly touched: boolean;
  readonly select: (step: number) => void;
  readonly replay: () => void;
}

const RolloutReplayContext = createContext<RolloutReplayState>({
  step: LATEST,
  replaying: false,
  touched: false,
  select: () => undefined,
  replay: () => undefined,
});

export function useRolloutReplay() {
  return use(RolloutReplayContext);
}

/**
 * Lets visitors ask the worked example at each point in the week. The server
 * renders the latest answer, so the complete explanation never depends on
 * hydration or on the replay running.
 */
export function RolloutReplay({ children }: { children: ReactNode }) {
  const [step, setStep] = useState(LATEST);
  const [replaying, setReplaying] = useState(false);
  const [touched, setTouched] = useState(false);

  useEffect(() => {
    if (!replaying) return;
    if (step >= LATEST) {
      setReplaying(false);
      return;
    }
    const timer = window.setTimeout(() => {
      setStep((current) => current + 1);
    }, REPLAY_STEP_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [replaying, step]);

  const state = useMemo<RolloutReplayState>(
    () => ({
      step,
      replaying,
      touched,
      select: (next) => {
        setTouched(true);
        setReplaying(false);
        setStep(next);
      },
      replay: () => {
        setTouched(true);
        setStep(0);
        setReplaying(true);
      },
    }),
    [step, replaying, touched],
  );

  return (
    <RolloutReplayContext value={state}>
      <div
        className={trace.replay}
        data-rollout-as-of={step}
        data-rollout-replaying={replaying ? '' : undefined}
        // Change highlights only follow a visitor's choice, never the first paint.
        data-rollout-touched={touched ? '' : undefined}
      >
        {children}
      </div>
    </RolloutReplayContext>
  );
}
