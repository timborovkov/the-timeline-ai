import {
  formatStorageGb,
  usdCentsFromEurCents,
  type BillingMeterId,
} from '@timeline/shared/billing/catalog';

import { formatDisplayCurrency, formatDisplayNumber } from '@/lib/regional-format';

export const METER_LABELS: Record<BillingMeterId, string> = {
  ai: 'AI',
  recall_minutes: 'Meeting minutes',
  email_units: 'Email',
  storage_gb_month: 'Storage',
  accepted_sources: 'Accepted sources',
  member_days: 'Extra members',
};

export function meterAmountLabel(
  meter: BillingMeterId,
  nativeUnits: number,
  locale: string,
): string {
  if (meter === 'ai')
    return formatDisplayCurrency(usdCentsFromEurCents(nativeUnits), 'USD', locale, true);
  if (meter === 'recall_minutes') return `${formatDisplayNumber(nativeUnits, locale)} min`;
  if (meter === 'storage_gb_month') return formatStorageGb(nativeUnits);
  return formatDisplayNumber(nativeUnits, locale);
}
