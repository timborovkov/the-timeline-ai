'use client';

import { useSyncExternalStore, type ReactNode } from 'react';

import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { formatFullTimestamp, formatRelativeAge, parseDisplayDate } from '@/lib/display-dates';
import { cn } from '@/lib/utils';

function unsubscribeClientRender(): void {
  return undefined;
}

function subscribeClientRender(): () => void {
  return unsubscribeClientRender;
}

function clientRenderSnapshot(): boolean {
  return true;
}

function serverRenderSnapshot(): boolean {
  return false;
}

export function RelativeTimestamp({
  value,
  prefix,
  empty,
  className,
}: {
  value: Date | string | null | undefined;
  prefix?: string;
  empty?: ReactNode;
  className?: string;
}) {
  const region = useRegionalFormat();
  const isClient = useSyncExternalStore(
    subscribeClientRender,
    clientRenderSnapshot,
    serverRenderSnapshot,
  );

  if (value === null || value === undefined || value === '') {
    return empty ? <span className={cn('text-xs text-fg-dim', className)}>{empty}</span> : null;
  }

  const date = parseDisplayDate(value);
  if (!date) {
    return empty ? (
      <span className={cn('text-xs text-fg-dim', className)}>{empty}</span>
    ) : (
      <span className={cn('font-mono text-[11px] tabular-nums text-fg-dim', className)}>
        {String(value)}
      </span>
    );
  }

  const relative = formatRelativeAge(date, region);
  const visible = prefix ? `${prefix} ${relative}` : relative;

  return (
    <TimestampTooltip value={value}>
      <time
        dateTime={date.toISOString()}
        className={cn('font-mono text-[11px] tabular-nums text-fg-dim', className)}
      >
        {isClient ? visible : '\u00a0'}
      </time>
    </TimestampTooltip>
  );
}

/** Shows the full weekday, date, time and zone when a timestamp label is hovered. */
export function TimestampTooltip({
  value,
  children,
}: {
  value: Date | string;
  children: ReactNode;
}) {
  const region = useRegionalFormat();
  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild>{children}</TooltipTrigger>
        <TooltipContent>{formatFullTimestamp(value, region)}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}
