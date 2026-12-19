import { RequestBudgetPausedError, reserveRequest } from '#src/http/request-budget.js';
import { ProviderRateLimitError, type NativeProviderId } from '#src/integrations/types.js';

/** Native sync sees a paused shared budget as a provider rate limit it can schedule around. */
export async function reserveProviderRequest(
  provider: NativeProviderId,
  key: string,
  intervalMs = 0,
  externalAccountId?: string,
): Promise<() => Promise<void>> {
  try {
    return await reserveRequest(provider, key, intervalMs);
  } catch (error) {
    if (!(error instanceof RequestBudgetPausedError)) throw error;
    throw new ProviderRateLimitError({
      provider,
      scope: 'requests',
      reason: 'shared_request_budget',
      ...(externalAccountId ? { externalAccountId } : {}),
      retryAt: error.retryAt,
      retryAfterSeconds: Math.ceil((error.retryAt.getTime() - Date.now()) / 1000),
    });
  }
}
