/** The only PostHog ingestion origin reviewed for server-side product events. */
export const REVIEWED_POSTHOG_EU_ORIGIN = 'https://eu.i.posthog.com';

/** The reviewed origin when `value` points at it without credentials; otherwise undefined. */
export function reviewedPostHogHost(value: string | undefined): string | undefined {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return !url.username && !url.password && url.origin === REVIEWED_POSTHOG_EU_ORIGIN
      ? REVIEWED_POSTHOG_EU_ORIGIN
      : undefined;
  } catch {
    return undefined;
  }
}
