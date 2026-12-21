'use client';

import { useSearchParams } from 'next/navigation';
import {
  createContext,
  use,
  useCallback,
  useMemo,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react';

import { ParamLink } from '@/components/navigation-pending';

export type TimelineMode = 'moments' | 'events';

interface TimelineModeValue {
  mode: TimelineMode;
  setMode: (mode: TimelineMode) => void;
}

const TimelineModeContext = createContext<TimelineModeValue | null>(null);

function urlWithMode(href: string, mode: TimelineMode): string {
  const url = new URL(href, window.location.href);
  if (mode === 'events') url.searchParams.set('mode', 'events');
  else url.searchParams.delete('mode');
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Holds the Moments/All events view on the client. Switching keeps the page
 * mounted and only rewrites the address, so both views stay cached. The page
 * stays mounted across navigation too, so the view follows the address
 * whenever links, Back or Forward change its `mode`.
 */
export function TimelineModeProvider({ children }: { children: ReactNode }) {
  const addressMode: TimelineMode =
    useSearchParams().get('mode') === 'events' ? 'events' : 'moments';
  const [mode, setModeState] = useState(addressMode);
  const [followed, setFollowed] = useState(addressMode);
  if (followed !== addressMode) {
    setFollowed(addressMode);
    setModeState(addressMode);
  }
  const setMode = useCallback((next: TimelineMode) => {
    setModeState(next);
    window.history.replaceState(window.history.state, '', urlWithMode(window.location.href, next));
  }, []);
  const value = useMemo(() => ({ mode, setMode }), [mode, setMode]);
  return <TimelineModeContext value={value}>{children}</TimelineModeContext>;
}

export function useTimelineMode(): TimelineModeValue | null {
  return use(TimelineModeContext);
}

const MODE_OPTIONS = [
  ['moments', 'Moments', 'Moments, grouped related activity'],
  ['events', 'All events', 'All events, every captured source event'],
] as const;

export function TimelineModeToggle() {
  const context = useTimelineMode();
  if (!context) return null;
  return (
    <div role="group" aria-label="Timeline view" className="flex rounded-sm bg-surface p-0.5">
      {MODE_OPTIONS.map(([value, label, description]) => {
        const active = context.mode === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={active}
            aria-label={description}
            title={description}
            onClick={() => {
              if (!active) context.setMode(value);
            }}
            className={`inline-flex min-h-8 items-center rounded-[3px] px-2.5 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-border-strong ${active ? 'bg-bg text-fg shadow-sm' : 'text-fg-muted hover:text-fg'}`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

/** Carries the current view through filter form submissions. */
export function TimelineModeInput() {
  const context = useTimelineMode();
  if (context?.mode !== 'events') return null;
  return <input type="hidden" name="mode" value="events" />;
}

/** A filter link that keeps the view chosen on the client. */
export function TimelineModeLink({
  href,
  ...props
}: Omit<ComponentProps<typeof ParamLink>, 'href'> & { href: string }) {
  const context = useTimelineMode();
  const mode = context?.mode;
  const resolved = useMemo(() => {
    if (!mode) return href;
    const [path, query = ''] = href.split('?', 2);
    const params = new URLSearchParams(query);
    if (mode === 'events') params.set('mode', 'events');
    else params.delete('mode');
    const search = params.toString();
    return search ? `${path ?? ''}?${search}` : (path ?? href);
  }, [href, mode]);
  return <ParamLink href={resolved} {...props} />;
}
