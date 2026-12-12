'use client';

import type { SidebarBillingSummary } from '@timeline/shared/billing/status';
import { ChevronLeft, ChevronRight, ExternalLink, LifeBuoy } from 'lucide-react';
import Link from 'next/link';
import { Suspense, useEffect, useState } from 'react';

import { Logo, Wordmark } from '@/components/brand/logo';
import type { NavBadgeMap } from '@/components/nav-items';
import { RailNav } from '@/components/rail-nav';
import { SidebarBillingUsage } from '@/components/sidebar-billing-usage';
import type { RecipientInvite } from '@/components/team/team-switcher';
import { TeamSwitcher } from '@/components/team/team-switcher';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { TeamMembership } from '@/lib/active-team';
import { persistSidebarExpanded, SIDEBAR_STORAGE_KEY } from '@/lib/sidebar-preference';
import { cn } from '@/lib/utils';

interface Props {
  active: TeamMembership;
  memberships: TeamMembership[];
  recipientInvites: RecipientInvite[];
  badges?: NavBadgeMap | Promise<NavBadgeMap>;
  initialExpanded: boolean;
  billingSummary?: SidebarBillingSummary | null | Promise<SidebarBillingSummary | null>;
}

const EMPTY_BADGES: NavBadgeMap = {};

export function DesktopSidebar({
  active,
  memberships,
  recipientInvites,
  badges = EMPTY_BADGES,
  initialExpanded,
  billingSummary = null,
}: Props) {
  const [expanded, setExpanded] = useState(initialExpanded);

  useEffect(() => {
    function handleStorage(event: StorageEvent) {
      if (event.key === SIDEBAR_STORAGE_KEY) {
        setExpanded(event.newValue !== 'false');
      }
    }

    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('storage', handleStorage);
    };
  }, []);

  function toggleExpanded() {
    const next = !expanded;
    persistSidebarExpanded(next);
    setExpanded(next);
  }

  return (
    <aside
      aria-label="Application sidebar"
      data-expanded={expanded}
      className={cn(
        'sticky top-0 hidden h-full shrink-0 flex-col border-r border-border bg-surface py-3 transition-[width] duration-200 motion-reduce:transition-none md:flex',
        expanded ? 'w-60 px-3' : 'w-14 items-center px-0',
      )}
    >
      <div
        className={cn('flex w-full items-center gap-2', expanded ? 'justify-between' : 'flex-col')}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              href="/app"
              aria-label="The Timeline home"
              className={cn(
                'rounded-sm text-fg transition-colors',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-bg',
                expanded
                  ? 'flex h-9 min-w-0 items-center px-3'
                  : 'grid size-9 place-items-center hover:bg-surface-2',
              )}
            >
              {expanded ? (
                <Wordmark compact className="min-w-0 gap-3" />
              ) : (
                <Logo ariaHidden className="size-4 text-fg" />
              )}
            </Link>
          </TooltipTrigger>
          {!expanded ? <TooltipContent side="right">The Timeline</TooltipContent> : null}
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={expanded ? 'Collapse sidebar' : 'Expand sidebar'}
              aria-expanded={expanded}
              onClick={toggleExpanded}
              className="grid size-9 shrink-0 place-items-center rounded-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-bg"
            >
              {expanded ? (
                <ChevronLeft aria-hidden="true" className="size-4" />
              ) : (
                <ChevronRight aria-hidden="true" className="size-4" />
              )}
            </button>
          </TooltipTrigger>
          <TooltipContent side="right">
            {expanded ? 'Collapse sidebar' : 'Expand sidebar'}
          </TooltipContent>
        </Tooltip>
      </div>

      <div className="min-h-0 w-full flex-1 overflow-y-auto">
        <Suspense fallback={<RailNav role={active.role} expanded={expanded} />}>
          <RailNav role={active.role} expanded={expanded} badges={badges} />
        </Suspense>
      </div>

      <div
        className={cn('flex shrink-0 flex-col gap-3 pt-3', expanded ? 'w-full' : 'items-center')}
      >
        <Suspense fallback={null}>
          <SidebarBillingUsage summary={billingSummary} expanded={expanded} />
        </Suspense>
        <Tooltip>
          <TooltipTrigger asChild>
            <Link
              href="/help"
              target="_blank"
              rel="noreferrer"
              aria-label="Open Help & support in a new tab"
              className={cn(
                'rounded-sm text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-bg',
                expanded
                  ? 'flex h-9 w-full items-center gap-3 px-3 text-sm'
                  : 'grid size-9 place-items-center',
              )}
            >
              <LifeBuoy aria-hidden="true" className="size-4" />
              {expanded ? (
                <>
                  <span className="min-w-0 flex-1 truncate">Help &amp; support</span>
                  <ExternalLink aria-hidden="true" className="size-3.5 shrink-0" />
                </>
              ) : null}
            </Link>
          </TooltipTrigger>
          {!expanded ? <TooltipContent side="right">Help &amp; support</TooltipContent> : null}
        </Tooltip>
        <TeamSwitcher
          active={active}
          memberships={memberships}
          recipientInvites={recipientInvites}
          variant={expanded ? 'full' : 'rail'}
        />
      </div>
    </aside>
  );
}
