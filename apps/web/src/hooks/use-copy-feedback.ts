'use client';

import { useEffect, useState } from 'react';

type CopyStatus = 'idle' | 'copied' | 'error';

/** Clipboard write with a transient "copied" state that resets itself and is cleared on unmount. */
export function useCopyFeedback(resetMs = 1_500) {
  const [status, setStatus] = useState<CopyStatus>('idle');

  useEffect(() => {
    if (status !== 'copied') return;
    const timer = window.setTimeout(() => {
      setStatus('idle');
    }, resetMs);
    return () => {
      window.clearTimeout(timer);
    };
  }, [status, resetMs]);

  async function copy(text: string): Promise<boolean> {
    setStatus('idle');
    const clipboard = Reflect.get(navigator, 'clipboard') as Clipboard | undefined;
    try {
      if (!clipboard?.writeText) throw new Error('Clipboard unavailable');
      await clipboard.writeText(text);
    } catch {
      setStatus('error');
      return false;
    }
    setStatus('copied');
    return true;
  }

  return { copied: status === 'copied', copyError: status === 'error', copy };
}
