import { rawEvents } from '@timeline/db';
import { notInArray, or, type SQL, sql } from 'drizzle-orm';

/** Set on raw events stored without AI enrichment because billing admission failed. */
export const BILLING_ENRICHMENT_DEFERRED = 'billing_enrichment_deferred';
export const BILLING_ENRICHMENT_CHECKED_AT = 'billing_enrichment_checked_at';
/**
 * Set when a deferred row's metering succeeded but a later release step failed.
 * Billing accepts its settled operation again, so a workspace refusal for new
 * rows must not hold it back.
 */
export const BILLING_ENRICHMENT_METERED_AT = 'billing_enrichment_metered_at';

/** Leaves out the not-yet-metered rows of workspaces whose metering refused this flush. */
export function deferredFlushRefusedTeamFilter(
  refusedTeamIds: ReadonlySet<string>,
): SQL | undefined {
  if (refusedTeamIds.size === 0) return undefined;
  return or(
    notInArray(rawEvents.teamId, [...refusedTeamIds]),
    sql`${rawEvents.sourceMetadata} ? 'billing_enrichment_metered_at'`,
  );
}

/** Whether a deferred row's metering already succeeded on an earlier flush. */
export function isBillingEnrichmentMetered(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  return BILLING_ENRICHMENT_METERED_AT in metadata;
}

export function isBillingEnrichmentDeferred(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const value = (metadata as Record<string, unknown>)[BILLING_ENRICHMENT_DEFERRED];
  return value === true || value === 'true';
}
