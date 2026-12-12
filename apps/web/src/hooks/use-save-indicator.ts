'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

export type SaveState = 'idle' | 'saving' | 'saved';

/** Saving → saved → idle indicator; the "saved" timer is cleared on new saves and on unmount. */
export function useSaveIndicator(savedMs = 1_600) {
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const markSaving = useCallback(() => {
    clearTimer();
    setSaveState('saving');
  }, [clearTimer]);

  const markSettled = useCallback(
    (saved: boolean) => {
      clearTimer();
      if (!saved) {
        setSaveState('idle');
        return;
      }
      setSaveState('saved');
      timer.current = setTimeout(() => {
        timer.current = null;
        setSaveState('idle');
      }, savedMs);
    },
    [clearTimer, savedMs],
  );

  return { saveState, markSaving, markSettled };
}
