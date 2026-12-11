import { signJsonToken, verifyJsonToken } from '@timeline/shared/crypto/hmac';
import {
  parseOnboardingSourceIntent,
  type OnboardingSourceIntent,
} from '@timeline/shared/onboarding/first-run';
import { cookies } from 'next/headers';
import type { NextResponse } from 'next/server';

import { nonEmptyEnv } from '@/lib/safe-redirect';

export {
  orderChooserSources,
  parseOnboardingSourceIntent,
  type OnboardingSourceIntent,
} from '@timeline/shared/onboarding/first-run';

export const ONBOARDING_SOURCE_COOKIE = 'tl_onboarding_source';
const COOKIE_NAME = ONBOARDING_SOURCE_COOKIE;
const TTL_MS = 30 * 60 * 1000;

function cookieOptions() {
  return {
    httpOnly: true,
    sameSite: 'lax' as const,
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: TTL_MS / 1000,
  };
}

interface SignedPayload {
  intent: OnboardingSourceIntent;
  exp: number;
}

// Read directly rather than through getEnv: the proxy stashes this cookie and a missing
// secret must only skip the stash, never fail the request.
function getSecret(): string | null {
  return nonEmptyEnv(process.env.AUTH_SECRET) ?? nonEmptyEnv(process.env.NEXTAUTH_SECRET) ?? null;
}

function sign(payload: SignedPayload): string | null {
  const secret = getSecret();
  return secret ? signJsonToken(payload, secret) : null;
}

function verify(value: string): OnboardingSourceIntent | null {
  const secret = getSecret();
  if (!secret) return null;
  const parsed = verifyJsonToken(value, secret) as { intent?: unknown; exp?: unknown } | undefined;
  if (typeof parsed?.exp !== 'number' || parsed.exp < Date.now()) return null;
  return parseOnboardingSourceIntent(parsed.intent);
}

/**
 * Stash marketing source intent on a middleware/proxy response.
 * Cookie writes are not allowed from Server Components during render.
 */
export function stashOnboardingSourceIntentCookie(
  response: NextResponse,
  intent: OnboardingSourceIntent,
): void {
  const value = sign({ intent, exp: Date.now() + TTL_MS });
  if (!value) return;
  response.cookies.set(COOKIE_NAME, value, cookieOptions());
}

/** Server Action / Route Handler only — not safe from RSC render. */
export async function setOnboardingSourceIntent(intent: OnboardingSourceIntent): Promise<void> {
  const value = sign({ intent, exp: Date.now() + TTL_MS });
  if (!value) return;
  const jar = await cookies();
  jar.set(COOKIE_NAME, value, cookieOptions());
}

export async function readOnboardingSourceIntent(): Promise<OnboardingSourceIntent | null> {
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (!raw) return null;
  return verify(raw);
}

/** Server Action / Route Handler only — not safe from RSC render. */
export async function clearOnboardingSourceIntent(): Promise<void> {
  const jar = await cookies();
  jar.delete(COOKIE_NAME);
}

export function onboardingCallbackForSource(intent: OnboardingSourceIntent): string {
  return `/onboarding?source=${intent}`;
}
