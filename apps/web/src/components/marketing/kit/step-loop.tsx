'use client';

import { Pause, Play } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';

import styles from '@/components/marketing/kit/kit.module.css';
import { cn } from '@/lib/utils';

function subscribeReducedMotion(onChange: () => void) {
  const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
  preference.addEventListener('change', onChange);
  return () => {
    preference.removeEventListener('change', onChange);
  };
}

function prefersReducedMotion() {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/**
 * Steps an explainer figure through its parts while it is on screen.
 * The server renders the finished figure; stepping starts only once it is
 * seen, and never under reduced motion.
 */
export function StepLoop({
  steps,
  interval = 1500,
  hold = 3200,
  caption,
  className,
  children,
}: {
  steps: number;
  interval?: number;
  hold?: number;
  caption?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const reducedMotion = useSyncExternalStore(
    subscribeReducedMotion,
    prefersReducedMotion,
    () => true,
  );
  const [step, setStep] = useState<number | null>(null);
  const [inView, setInView] = useState(false);
  const [paused, setPaused] = useState(false);
  const running = inView && !paused && !reducedMotion;

  useEffect(() => {
    const node = root.current;
    if (!node || !('IntersectionObserver' in window)) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setInView(Boolean(entry?.isIntersecting));
      },
      { threshold: 0.35 },
    );
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const delay = step === null ? 0 : step >= steps ? hold : interval;
    let timer = 0;
    // Setting the current step while the tab is hidden is a no-op, so the
    // effect would not schedule another tick. Wait for the tab instead.
    const schedule = () => {
      window.clearTimeout(timer);
      if (document.hidden) return;
      timer = window.setTimeout(() => {
        if (document.hidden) return;
        setStep((current) => (current === null || current >= steps ? 0 : current + 1));
      }, delay);
    };
    document.addEventListener('visibilitychange', schedule);
    schedule();
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [running, step, steps, interval, hold]);

  const shownStep = reducedMotion ? null : step;

  return (
    <div
      ref={root}
      className={cn(styles.stepLoop, className)}
      data-step={shownStep ?? undefined}
      data-step-loop
    >
      {children}
      <div className={styles.stepLoopBar}>
        {caption ? <span>{caption}</span> : null}
        {shownStep === null ? null : (
          <button
            type="button"
            className={styles.stepLoopControl}
            onClick={() => {
              setPaused((current) => !current);
            }}
          >
            {paused ? (
              <Play aria-hidden="true" size={14} />
            ) : (
              <Pause aria-hidden="true" size={14} />
            )}
            {paused ? 'Play animation' : 'Pause animation'}
          </button>
        )}
      </div>
    </div>
  );
}
