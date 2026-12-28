'use client';

import type { OnboardingSourceIntent } from '@timeline/shared/onboarding/first-run';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { CaptureStartedTime } from '@/components/onboarding/processing-screen';

/** Each refresh renders all of Home. A capture with no progress stops after about ten minutes. */
const MAX_REFRESHES = 20;

export function FirstRunHomeCapture({
  ready,
  failed,
  emailWaiting,
  connectorWaiting = null,
  startedAt,
  completed,
  total,
  href,
}: {
  ready: boolean;
  failed: boolean;
  emailWaiting: boolean;
  connectorWaiting?: OnboardingSourceIntent | null;
  startedAt: Date | string | null;
  completed: number;
  total: number;
  href: string;
}) {
  const router = useRouter();
  useEffect(() => {
    if (ready || failed) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    function schedule(): void {
      clearTimeout(timer);
      if (document.hidden || attempt >= MAX_REFRESHES) return;
      timer = setTimeout(
        () => {
          attempt += 1;
          router.refresh();
          schedule();
        },
        Math.min(2_500 * 2 ** attempt, 30_000),
      );
    }
    function onVisibilityChange(): void {
      attempt = 0;
      schedule();
    }
    document.addEventListener('visibilitychange', onVisibilityChange);
    schedule();
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
    // Progress restarts the short interval.
  }, [ready, failed, completed, router]);

  const connectorLabel =
    connectorWaiting === 'slack' ? 'Waiting for Slack' : 'Waiting for Telegram';
  const waitingLabel = emailWaiting
    ? 'Waiting for your email'
    : connectorWaiting
      ? connectorLabel
      : 'Your first capture is processing';
  const title = ready
    ? 'Your first record is ready'
    : failed
      ? 'Your first capture needs attention'
      : waitingLabel;

  return (
    <div className="rounded-md border border-border bg-surface p-4">
      <p className="text-sm font-medium">{title}</p>
      {startedAt ? (
        <CaptureStartedTime waiting={emailWaiting || Boolean(connectorWaiting)} value={startedAt} />
      ) : null}
      {!ready && total > 0 ? (
        <p className="mt-1 text-xs text-fg-muted">
          {completed} of {total} steps complete
        </p>
      ) : null}
      <p className="mt-3">
        <Link href={href} className="text-sm font-medium text-fg underline underline-offset-2">
          {ready ? 'Open your first record' : 'View capture status'}
        </Link>
      </p>
    </div>
  );
}
