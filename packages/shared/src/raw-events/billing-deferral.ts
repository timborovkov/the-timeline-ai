/** Set on raw events stored without AI enrichment because billing admission failed. */
export const BILLING_ENRICHMENT_DEFERRED = 'billing_enrichment_deferred';
export const BILLING_ENRICHMENT_CHECKED_AT = 'billing_enrichment_checked_at';

export function isBillingEnrichmentDeferred(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return false;
  const value = (metadata as Record<string, unknown>)[BILLING_ENRICHMENT_DEFERRED];
  return value === true || value === 'true';
}
