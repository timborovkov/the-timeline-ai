'use client';

import type { BillingPresentation } from '@timeline/shared/billing';
import {
  formatStorageGb,
  usdCentsFromEurCents,
  type BillingMeterId,
} from '@timeline/shared/billing/catalog';
import type { PlanCapacityKind, PlanCapacityUsageRow } from '@timeline/shared/billing/status';

import { useRegionalFormat } from '@/components/workspace-timezone-context';
import { formatDisplayCurrency, formatDisplayNumber } from '@/lib/regional-format';
import { cn } from '@/lib/utils';

const METER_LABELS: Record<BillingMeterId, string> = {
  ai: 'AI',
  recall_minutes: 'Meeting minutes',
  email_units: 'Email',
  storage_gb_month: 'Storage',
  accepted_sources: 'Accepted sources',
  member_days: 'Extra members',
};

const WORKSPACE_USAGE_METERS = [
  'ai',
  'recall_minutes',
  'email_units',
  'storage_gb_month',
  'accepted_sources',
] as const satisfies readonly BillingMeterId[];

function formatCapacityNumber(kind: PlanCapacityKind, value: number, locale: string): string {
  if (kind === 'storage_gb') return formatStorageGb(value);
  return formatDisplayNumber(Math.round(value), locale);
}

function formatCapacityValue(row: PlanCapacityUsageRow, locale: string): string {
  if (row.limit === null) {
    return `${formatCapacityNumber(row.kind, row.used, locale)} · Custom`;
  }
  if (row.limit === 0) {
    return row.used > 0
      ? `${formatCapacityNumber(row.kind, row.used, locale)} · Not included`
      : 'Not included';
  }
  return `${formatCapacityNumber(row.kind, row.used, locale)} of ${formatCapacityNumber(row.kind, row.limit, locale)}`;
}

function amountLabel(meter: BillingMeterId, nativeUnits: number, locale: string): string {
  if (meter === 'ai')
    return formatDisplayCurrency(usdCentsFromEurCents(nativeUnits), 'USD', locale, true);
  if (meter === 'recall_minutes') return `${formatDisplayNumber(nativeUnits, locale)} min`;
  if (meter === 'storage_gb_month') return formatStorageGb(nativeUnits);
  return formatDisplayNumber(nativeUnits, locale);
}

function meterHint(
  input: {
    meter: BillingMeterId;
    includedActiveMembers?: number | null;
    additionalMemberCents?: number | null;
  },
  locale: string,
): string | undefined {
  if (input.meter !== 'member_days') return undefined;
  const parts: string[] = [];
  if (input.includedActiveMembers !== null && input.includedActiveMembers !== undefined) {
    parts.push(`${formatDisplayNumber(input.includedActiveMembers, locale)} included`);
  }
  if (input.additionalMemberCents !== null && input.additionalMemberCents !== undefined) {
    parts.push(
      `${formatDisplayCurrency(usdCentsFromEurCents(input.additionalMemberCents), 'USD', locale, true)} each`,
    );
  }
  return parts.length > 0 ? parts.join(' · ') : undefined;
}

export function BillingUsageSummary({
  planId,
  layout = 'table',
  usdCharges = false,
  recordedCharges,
  comped = false,
  meters,
  capacityUsage,
  includedActiveMembers,
  additionalMemberCents,
  className,
}: {
  planId: string;
  layout?: 'table' | 'cards';
  usdCharges?: boolean;
  recordedCharges?: BillingPresentation['charges']['amounts'];
  comped?: boolean;
  meters: Partial<
    Record<
      string,
      { nativeUnits: number; customerChargeCents: number; capEligibleChargeCents?: number }
    >
  >;
  capacityUsage: PlanCapacityUsageRow[];
  includedActiveMembers?: number | null;
  additionalMemberCents?: number | null;
  className?: string;
}) {
  const { locale } = useRegionalFormat();
  const liveStorage = capacityUsage.find((item) => item.kind === 'storage_gb');
  const usdMeterCharges = recordedCharges?.currency
    ? recordedCharges.currency === 'USD'
    : usdCharges;
  const rows = (Object.keys(METER_LABELS) as BillingMeterId[])
    .map((meter) => {
      const row = meters[meter];
      const nativeUnits =
        meter === 'storage_gb_month' && liveStorage ? liveStorage.used : (row?.nativeUnits ?? 0);
      const customerChargeCents =
        recordedCharges === undefined
          ? (row?.capEligibleChargeCents ??
            (planId === 'free' ? 0 : (row?.customerChargeCents ?? 0)))
          : (recordedCharges?.invoiceCentsByMeter[meter] ?? 0);
      const active = nativeUnits > 0 || customerChargeCents > 0;
      const showMeter =
        (WORKSPACE_USAGE_METERS as readonly string[]).includes(meter) || planId !== 'free';
      if (!active && !showMeter) return null;
      return {
        meter,
        nativeUnits,
        customerChargeCents,
      };
    })
    .filter((row) => row !== null);

  return (
    <div className={cn('space-y-4', className)}>
      <MeteredUsageNotes planId={planId} comped={comped} usdCharges={usdCharges} />
      {layout === 'cards' ? (
        <UsageMeterCards
          rows={rows}
          usdCharges={usdMeterCharges}
          comped={comped}
          includedActiveMembers={includedActiveMembers}
          additionalMemberCents={additionalMemberCents}
        />
      ) : (
        <div className="border border-border text-sm">
          <div className="grid grid-cols-[minmax(0,1fr)_auto_auto] gap-4 px-3 py-2 text-fg-muted">
            <span>Meter</span>
            <span>Usage</span>
            <span className="text-right">Usage charges</span>
          </div>
          <ul>
            {rows.map((row) => {
              const hint = meterHint(
                {
                  meter: row.meter,
                  includedActiveMembers,
                  additionalMemberCents,
                },
                locale,
              );
              return (
                <li
                  key={row.meter}
                  data-billing-meter={row.meter}
                  {...(row.meter === 'member_days' ? { 'data-billing-extra-members': '' } : {})}
                  className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-4 border-t border-border px-3 py-2.5"
                >
                  <div className="min-w-0">
                    <p className="text-fg" {...(hint ? { title: hint } : {})}>
                      {METER_LABELS[row.meter]}
                    </p>
                    {hint ? <p className="mt-1 text-xs text-fg-muted">{hint}</p> : null}
                  </div>
                  <span className="font-mono text-fg-muted">
                    {amountLabel(row.meter, row.nativeUnits, locale)}
                  </span>
                  <span className="text-right font-mono text-fg">
                    {comped || recordedCharges === null
                      ? '—'
                      : formatDisplayCurrency(
                          usdMeterCharges
                            ? row.customerChargeCents
                            : usdCentsFromEurCents(row.customerChargeCents),
                          'USD',
                          locale,
                          true,
                        )}
                  </span>
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {capacityUsage.length > 0 ? (
        <details
          data-billing-capacity
          className={layout === 'cards' ? 'pt-2' : 'border border-border'}
        >
          <summary className="cursor-pointer px-3 py-2 text-sm text-fg-muted hover:text-fg">
            Infrastructure limits
          </summary>
          <ul className="border-t border-border">
            {capacityUsage.map((row) => (
              <li
                key={row.kind}
                data-capacity-kind={row.kind}
                className="flex items-center justify-between gap-3 px-3 py-2 text-sm"
              >
                <span className="text-fg-muted">{row.label}</span>
                <span className="font-mono text-fg">{formatCapacityValue(row, locale)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </div>
  );
}

function MeteredUsageNotes({
  planId,
  comped,
  usdCharges,
}: {
  planId: string;
  comped: boolean | undefined;
  usdCharges: boolean;
}) {
  return (
    <>
      {comped ? (
        <p className="text-sm text-fg-muted">
          This team is comped. Usage is tracked without Polar charges.
        </p>
      ) : !usdCharges && planId !== 'free' ? (
        <p className="text-sm text-fg-muted">
          Metered charges shown before included plan credit, provider discounts and tax.
        </p>
      ) : null}
    </>
  );
}

function UsageMeterCards({
  rows,
  usdCharges,
  comped,
  includedActiveMembers,
  additionalMemberCents,
}: {
  usdCharges: boolean;
  rows: {
    meter: BillingMeterId;
    nativeUnits: number;
    customerChargeCents: number;
  }[];
  comped: boolean;
  includedActiveMembers?: number | null;
  additionalMemberCents?: number | null;
}) {
  const { locale } = useRegionalFormat();
  return (
    <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3" aria-label="Usage by meter">
      {rows.map((row) => {
        const hint = meterHint(
          { meter: row.meter, includedActiveMembers, additionalMemberCents },
          locale,
        );
        return (
          <li
            key={row.meter}
            data-billing-meter={row.meter}
            className="min-w-0 space-y-4 rounded-lg bg-surface p-5"
          >
            <h3 className="text-sm font-medium text-fg-muted">{METER_LABELS[row.meter]}</h3>
            <p className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
              <span className="sr-only">Used: </span>
              <span className="font-mono text-2xl tracking-tight text-fg">
                {amountLabel(row.meter, row.nativeUnits, locale)}
              </span>
              <span className="text-xs text-fg-muted">used</span>
            </p>
            <div className="space-y-1 text-xs text-fg-muted">
              {hint ? <p>{hint}</p> : null}
              {!comped && row.customerChargeCents > 0 ? (
                <p>
                  Meter charges:{' '}
                  <span className="font-mono text-fg">
                    {formatDisplayCurrency(
                      usdCharges
                        ? row.customerChargeCents
                        : usdCentsFromEurCents(row.customerChargeCents),
                      'USD',
                      locale,
                      true,
                    )}
                  </span>
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
