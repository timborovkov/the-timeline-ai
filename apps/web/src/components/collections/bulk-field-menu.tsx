'use client';

import { ChevronDown } from 'lucide-react';
import { useState } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';

export interface BulkFieldOption {
  value: string;
  label: string;
}

const triggerClassName =
  'inline-flex h-8 items-center gap-1.5 rounded-sm border border-border bg-surface px-2.5 text-xs font-medium text-fg transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-signal/50 disabled:cursor-not-allowed disabled:opacity-50 data-[state=open]:bg-surface-2';

function TriggerContent({ label }: { label: string }) {
  return (
    <>
      {label}
      <ChevronDown aria-hidden className="size-3.5 text-fg-dim" />
    </>
  );
}

/** One property of a bulk selection: picking a value applies it to every selected row. */
export function BulkFieldMenu({
  label,
  actionLabel,
  options,
  onSelect,
  disabled = false,
  unavailableReason,
}: {
  label: string;
  actionLabel: string;
  options: readonly BulkFieldOption[];
  onSelect: (value: string) => void;
  disabled?: boolean;
  /** Keeps the menu openable so the reason stays readable, in place of the options. */
  unavailableReason?: string | undefined;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label={actionLabel}
        className={triggerClassName}
      >
        <TriggerContent label={label} />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        aria-label={unavailableReason ?? label}
        className="max-h-80 min-w-40 overflow-y-auto"
      >
        {unavailableReason ? (
          <p className="max-w-56 px-2 py-1.5 text-xs text-fg-muted">{unavailableReason}</p>
        ) : null}
        {(unavailableReason ? [] : options).map((option) => (
          <DropdownMenuItem
            key={option.value}
            onSelect={() => {
              onSelect(option.value);
            }}
            className="text-xs"
          >
            {option.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** Due date for a bulk selection; a date input has no list of options to put in a menu. */
export function BulkDateMenu({
  label,
  actionLabel,
  onSelect,
  disabled = false,
  unavailableReason,
}: {
  label: string;
  actionLabel: string;
  onSelect: (value: string) => void;
  disabled?: boolean;
  unavailableReason?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');

  function choose(next: string): void {
    setOpen(false);
    setValue('');
    onSelect(next);
  }

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger disabled={disabled} aria-label={actionLabel} className={triggerClassName}>
        <TriggerContent label={label} />
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 space-y-2 p-2">
        {unavailableReason ? (
          <p className="px-1 text-xs text-fg-muted">{unavailableReason}</p>
        ) : null}
        <input
          disabled={Boolean(unavailableReason)}
          type="date"
          value={value}
          onChange={(event) => {
            setValue(event.currentTarget.value);
          }}
          aria-label={`${label} value`}
          className="h-8 w-full rounded-sm border border-border bg-surface px-2 text-xs text-fg outline-none focus-visible:border-signal/60 focus-visible:ring-2 focus-visible:ring-signal/40"
        />
        <div className="flex justify-between gap-2">
          <button
            type="button"
            disabled={Boolean(unavailableReason)}
            onClick={() => {
              choose('');
            }}
            className="h-8 rounded-sm px-2 text-xs text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:cursor-not-allowed disabled:opacity-50"
          >
            Clear date
          </button>
          <button
            type="button"
            disabled={!value || Boolean(unavailableReason)}
            onClick={() => {
              choose(value);
            }}
            className={cn(triggerClassName, 'px-3')}
          >
            Set date
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
