import { isValidTimezone } from '@timeline/shared/time';

import { DEFAULT_TIMEZONE } from '@/lib/timezones';

export const DEFAULT_DISPLAY_LOCALE = 'en-US';

export interface RegionalFormat {
  locale: string;
  timezone: string;
}

// Rows format several dates per render; Intl construction and locale lookup
// dominate that cost, so keep a small bounded cache of both.
const INTL_CACHE_LIMIT = 100;
const localeCache = new Map<string, string | undefined>();
const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>();

function remember<V>(cache: Map<string, V>, key: string, value: V): V {
  if (cache.size >= INTL_CACHE_LIMIT) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
  cache.set(key, value);
  return value;
}

export function validDisplayLocale(value?: string): string | undefined {
  if (!value || value.length > 80) return undefined;
  if (localeCache.has(value)) return localeCache.get(value);
  let locale: string | undefined;
  try {
    locale = Intl.DateTimeFormat.supportedLocalesOf(value)[0];
  } catch {
    locale = undefined;
  }
  return remember(localeCache, value, locale);
}

/** Shared `Intl.DateTimeFormat` for a resolved locale and option set. */
export function cachedDateTimeFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}\u0000${JSON.stringify(options)}`;
  return (
    dateTimeFormatCache.get(key) ??
    remember(dateTimeFormatCache, key, new Intl.DateTimeFormat(locale, options))
  );
}

export function validDisplayTimezone(value?: string): string | undefined {
  return value && value.length <= 80 && !/^[+-]/.test(value) && isValidTimezone(value)
    ? value
    : undefined;
}

export function resolveRegionalFormat(
  preference: Partial<RegionalFormat> = {},
  browser: Partial<RegionalFormat> = {},
  workspaceTimezone?: string,
): RegionalFormat {
  return {
    locale:
      validDisplayLocale(preference.locale) ??
      validDisplayLocale(browser.locale) ??
      DEFAULT_DISPLAY_LOCALE,
    timezone:
      validDisplayTimezone(preference.timezone) ??
      validDisplayTimezone(browser.timezone) ??
      validDisplayTimezone(workspaceTimezone) ??
      DEFAULT_TIMEZONE,
  };
}

export function formatDisplayNumber(
  value: number,
  locale?: string,
  options?: Intl.NumberFormatOptions,
): string {
  return new Intl.NumberFormat(
    validDisplayLocale(locale) ?? DEFAULT_DISPLAY_LOCALE,
    options,
  ).format(value);
}

export function formatDisplayCurrency(
  cents: number,
  currency: 'USD' | 'EUR',
  locale?: string,
  compact = false,
): string {
  return formatDisplayNumber(cents / 100, locale, {
    style: 'currency',
    currency,
    maximumFractionDigits: compact && cents % 100 === 0 ? 0 : 2,
  });
}

export function formatDisplayPercent(ratio: number, locale?: string): string {
  return formatDisplayNumber(ratio, locale, { style: 'percent' });
}
