'use client';

import Link, { useLinkStatus } from 'next/link';
import {
  createContext,
  use,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useState,
  useTransition,
  type ComponentProps,
  type ReactNode,
  type TransitionStartFunction,
} from 'react';

import { cn } from '@/lib/utils';

/*
 * Prefetch policy: primary navigation (sidebar, Work tabs) keeps the default
 * viewport prefetch so route skeletons appear instantly. Every prefetch runs
 * the authenticated proxy, and links that differ only by query string each
 * prefetch the same dynamic route again, so they never prefetch: they show a
 * pending state instead. Rows in long lists prefetch only once a person shows
 * intent by hovering, focusing or touching the row.
 */

interface NavigationPendingValue {
  pending: boolean;
  startTransition: TransitionStartFunction;
  reportLink: (id: string, pending: boolean) => void;
}

const NavigationPendingContext = createContext<NavigationPendingValue | null>(null);

/** Tracks same-route navigations so result regions can show they are updating. */
export function NavigationPendingProvider({ children }: { children: ReactNode }) {
  const [transitionPending, startTransition] = useTransition();
  const [pendingLinks, setPendingLinks] = useState<ReadonlySet<string>>(() => new Set());
  const reportLink = useCallback((id: string, pending: boolean) => {
    setPendingLinks((current) => {
      if (current.has(id) === pending) return current;
      const next = new Set(current);
      if (pending) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const value = useMemo(
    () => ({
      pending: transitionPending || pendingLinks.size > 0,
      startTransition,
      reportLink,
    }),
    [pendingLinks, reportLink, transitionPending],
  );
  return <NavigationPendingContext value={value}>{children}</NavigationPendingContext>;
}

/**
 * Wrap programmatic `router.push`/`router.replace` calls so the surrounding
 * results region shows the navigation is pending.
 */
export function useNavigationTransition(): TransitionStartFunction {
  const context = use(NavigationPendingContext);
  const [, localStartTransition] = useTransition();
  return context?.startTransition ?? localStartTransition;
}

/** Results whose contents are replaced by same-route navigations. */
export function PendingRegion({ className, children, ...props }: ComponentProps<'div'>) {
  const pending = use(NavigationPendingContext)?.pending ?? false;
  return (
    <div
      {...props}
      aria-busy={pending || undefined}
      data-navigation-pending={pending ? '' : undefined}
      className={cn('navigation-pending-region', className)}
    >
      {children}
    </div>
  );
}

function LinkPendingReporter({ region }: { region: boolean }) {
  const { pending } = useLinkStatus();
  const id = useId();
  const reportLink = use(NavigationPendingContext)?.reportLink;
  useEffect(() => {
    if (!region || !reportLink) return;
    reportLink(id, pending);
    return () => {
      reportLink(id, false);
    };
  }, [id, pending, region, reportLink]);
  // Styling reads this marker from the link so the hint never shifts layout.
  return <span hidden data-link-pending={pending ? '' : undefined} />;
}

type LinkProps = Omit<ComponentProps<typeof Link>, 'prefetch'>;

/**
 * A link that changes only the current route's query string: tabs, filters,
 * sort, pagination and row selection. It never prefetches, marks itself
 * pending once clicked, and by default marks the page's `PendingRegion` busy.
 * Row selection sets `pendingRegion={false}` so the list stays readable.
 */
export function ParamLink({
  children,
  className,
  pendingRegion = true,
  ...props
}: LinkProps & { pendingRegion?: boolean }) {
  return (
    <Link {...props} prefetch={false} className={cn('param-link', className)}>
      {children}
      <LinkPendingReporter region={pendingRegion} />
    </Link>
  );
}

/** A row link in a long list that prefetches only after hover, focus or touch. */
export function IntentLink({ onMouseEnter, onFocus, onTouchStart, ...props }: LinkProps) {
  const [intent, setIntent] = useState(false);
  return (
    <Link
      {...props}
      prefetch={intent ? null : false}
      onMouseEnter={(event) => {
        setIntent(true);
        onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        setIntent(true);
        onFocus?.(event);
      }}
      onTouchStart={(event) => {
        setIntent(true);
        onTouchStart?.(event);
      }}
    />
  );
}
