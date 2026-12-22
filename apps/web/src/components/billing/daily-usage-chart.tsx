'use client';

import type { DailyUsage, DailyUsageMeter } from '@timeline/shared/billing';
import { usdCentsFromEurCents } from '@timeline/shared/billing/catalog';
import { useState } from 'react';
import type { PointerEvent } from 'react';

import { METER_LABELS, meterAmountLabel } from '@/components/billing/billing-meter-labels';
import { Button } from '@/components/ui/button';
import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { formatDisplayDateParts } from '@/lib/display-dates';
import { formatDisplayNumber } from '@/lib/regional-format';
import { cn } from '@/lib/utils';

const METERS: readonly DailyUsageMeter[] = [
  'ai',
  'recall_minutes',
  'email_units',
  'accepted_sources',
];

/** Dollars for AI, the meter's own unit otherwise, so axis steps land on round labels. */
function axisValue(meter: DailyUsageMeter, nativeUnits: number): number {
  return meter === 'ai' ? usdCentsFromEurCents(nativeUnits) / 100 : nativeUnits;
}

function axisTicks(meter: DailyUsageMeter, max: number): number[] {
  const rough = max / 4;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const nice = ([1, 2, 5, 10].find((factor) => factor * magnitude >= rough) ?? 10) * magnitude;
  const step = Math.max(nice, meter === 'ai' ? 0.01 : 1);
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => index * step);
}

/** `top` picks one notation for the whole axis. */
function axisLabel(meter: DailyUsageMeter, value: number, top: number, locale: string): string {
  return formatDisplayNumber(value, locale, {
    ...(top >= 10_000 ? { notation: 'compact' } : {}),
    ...(meter === 'ai'
      ? {
          style: 'currency',
          currency: 'USD',
          minimumFractionDigits: 0,
          maximumFractionDigits: 2,
        }
      : {}),
  });
}

export function DailyUsageChart({ usage }: { usage: DailyUsage }) {
  const region = useRegionalFormat();
  const [meter, setMeter] = useState<DailyUsageMeter>(
    () => METERS.find((id) => usage.series[id].some((units) => units > 0)) ?? 'ai',
  );
  const dayLabel = (index: number) =>
    formatDisplayDateParts(`${usage.periodYm}-${String(index + 1).padStart(2, '0')}`, region, {
      month: 'short',
      day: 'numeric',
    });

  return (
    <section aria-labelledby="daily-usage-heading" className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h2 id="daily-usage-heading" className="text-base font-semibold">
          Usage per day <span className="text-xs font-normal text-fg-muted">UTC</span>
        </h2>
        <fieldset className="flex flex-wrap items-center gap-1 border-0 p-0">
          <legend className="sr-only">Meter</legend>
          {METERS.map((id) => (
            <Button
              key={id}
              type="button"
              size="sm"
              variant={id === meter ? 'secondary' : 'ghost'}
              aria-pressed={id === meter}
              onClick={() => {
                setMeter(id);
              }}
            >
              {METER_LABELS[id]}
            </Button>
          ))}
        </fieldset>
      </div>
      <div className="space-y-4 rounded-lg bg-surface p-5">
        <DailyBars key={meter} meter={meter} usage={usage} dayLabel={dayLabel} />
        <DailyUsageTable usage={usage} dayLabel={dayLabel} />
      </div>
    </section>
  );
}

function DailyBars({
  meter,
  usage,
  dayLabel,
}: {
  meter: DailyUsageMeter;
  usage: DailyUsage;
  dayLabel: (index: number) => string;
}) {
  const { locale } = useRegionalFormat();
  const [hovered, setHovered] = useState<number | null>(null);
  const units = usage.series[meter];
  const peakUnits = Math.max(...units);

  if (peakUnits <= 0) {
    return (
      <p className="flex h-52 items-center justify-center text-sm text-fg-muted">
        No usage recorded on this meter this month.
      </p>
    );
  }

  const ticks = axisTicks(meter, axisValue(meter, peakUnits));
  const top = ticks.at(-1) ?? 1;
  const days = Array.from({ length: usage.daysInMonth }, (_, index) => index);
  const hoveredUnits = hovered === null ? undefined : units[hovered];

  function trackDay(event: PointerEvent<HTMLDivElement>) {
    const bounds = event.currentTarget.getBoundingClientRect();
    const day = Math.floor(((event.clientX - bounds.left) / bounds.width) * usage.daysInMonth);
    setHovered(day >= 0 && day < units.length ? day : null);
  }

  return (
    <div className="flex gap-3 pt-2 text-xs text-fg-muted">
      <div aria-hidden="true" className="grid h-44 shrink-0 text-right font-mono tabular-nums">
        {ticks.map((tick) => (
          <span
            key={tick}
            className="col-start-1 row-start-1 -translate-y-1/2 self-start leading-4"
            style={{ marginTop: `${(1 - tick / top) * 11}rem` }}
          >
            {axisLabel(meter, tick, top, locale)}
          </span>
        ))}
      </div>
      <div className="min-w-0 flex-1">
        <div
          role="img"
          aria-label={`${METER_LABELS[meter]} usage per day. Highest: ${meterAmountLabel(meter, peakUnits, locale)} on ${dayLabel(units.indexOf(peakUnits))}.`}
          className="relative h-44"
          onPointerDown={trackDay}
          onPointerMove={trackDay}
          onPointerLeave={() => {
            setHovered(null);
          }}
        >
          {ticks.map((tick) => (
            <div
              key={tick}
              className={cn(
                'absolute inset-x-0 border-t',
                tick === 0 ? 'border-border-strong' : 'border-border',
              )}
              style={{ bottom: `${(tick / top) * 100}%` }}
            />
          ))}
          <div className="absolute inset-0 flex">
            {days.map((day) => {
              const value = units[day] ?? 0;
              return (
                <div
                  key={day}
                  className={cn(
                    'flex h-full min-w-0 flex-1 items-end justify-center px-px',
                    day === hovered && 'bg-fg/5',
                  )}
                >
                  {value > 0 ? (
                    <div
                      data-usage-day={day + 1}
                      className="min-h-0.5 w-full max-w-6 rounded-t-[2px] bg-signal sm:w-3/4 sm:rounded-t-sm"
                      style={{ height: `${(axisValue(meter, value) / top) * 100}%` }}
                    />
                  ) : null}
                </div>
              );
            })}
          </div>
          {hovered !== null && hoveredUnits !== undefined ? (
            <div
              className={cn(
                'pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-sm border border-border bg-surface-2 px-2 py-1 shadow-sm',
                // Open toward the middle so the readout stays inside the card.
                hovered < usage.daysInMonth / 2 ? 'ml-2' : '-ml-2 -translate-x-full',
              )}
              style={{
                left: `${((hovered + (hovered < usage.daysInMonth / 2 ? 1 : 0)) / usage.daysInMonth) * 100}%`,
              }}
            >
              <p className="font-mono text-sm text-fg">
                {meterAmountLabel(meter, hoveredUnits, locale)}
              </p>
              <p>{dayLabel(hovered)}</p>
            </div>
          ) : null}
        </div>
        <div aria-hidden="true" className="mt-2 flex h-4">
          {days.map((day) => (
            <div key={day} className="flex min-w-0 flex-1 justify-center">
              {day % 7 === 0 ? <span className="whitespace-nowrap">{dayLabel(day)}</span> : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function DailyUsageTable({
  usage,
  dayLabel,
}: {
  usage: DailyUsage;
  dayLabel: (index: number) => string;
}) {
  const { locale } = useRegionalFormat();
  const elapsedDays = Array.from(usage.series.ai.keys());
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-fg-muted hover:text-fg">Daily figures</summary>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-right">
          <thead className="text-xs text-fg-muted">
            <tr>
              <th scope="col" className="py-2 pr-4 text-left font-normal">
                Day
              </th>
              {METERS.map((id) => (
                <th key={id} scope="col" className="py-2 pl-4 font-normal">
                  {METER_LABELS[id]}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {elapsedDays.map((day) => (
              <tr key={day} className="border-t border-border">
                <th scope="row" className="whitespace-nowrap py-2 pr-4 text-left font-normal">
                  {dayLabel(day)}
                </th>
                {METERS.map((id) => (
                  <td key={id} className="whitespace-nowrap py-2 pl-4 font-mono tabular-nums">
                    {meterAmountLabel(id, usage.series[id][day] ?? 0, locale)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}
