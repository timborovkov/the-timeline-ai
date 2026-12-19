import { randomBytes } from 'node:crypto';

import { NATIVE_PROVIDER_IDS, type NativeProviderId } from '@timeline/db/integration-providers';
import { signJsonToken, verifyJsonToken } from '@timeline/shared/crypto/hmac';
import { requireAuthSecret } from '@timeline/shared/env';
import { z } from 'zod';

import { appUrl } from '@/lib/site-url';

export function integrationOAuthRedirectUri(provider: NativeProviderId): string {
  return appUrl(`/api/integrations/${provider}/callback`).toString();
}

const stateSchema = z.object({
  teamId: z.uuid(),
  userId: z.uuid(),
  provider: z.enum(NATIVE_PROVIDER_IDS),
  nonce: z.string(),
  iat: z.number(),
});

export function signIntegrationOAuthState(
  teamId: string,
  userId: string,
  provider: NativeProviderId,
): string {
  const secret = requireAuthSecret();
  const payload = stateSchema.parse({
    teamId,
    userId,
    provider,
    nonce: randomBytes(16).toString('base64url'),
    iat: Date.now(),
  });
  return signJsonToken(payload, secret);
}

export function verifyIntegrationOAuthState(state: string): z.infer<typeof stateSchema> | null {
  const payload = verifyJsonToken(state, requireAuthSecret());
  if (payload === undefined) return null;
  try {
    const parsed = stateSchema.parse(payload);
    // Reject expired state. The start route mints iat as Date.now() (ms);
    // the 15-minute window mirrors the MCP-side oauth-state JWT and is
    // long enough for a user to complete the upstream OAuth dance but
    // short enough to bound replay/fixation.
    const ageMs = Date.now() - parsed.iat;
    if (ageMs < 0 || ageMs > 15 * 60 * 1000) return null;
    return parsed;
  } catch {
    return null;
  }
}
