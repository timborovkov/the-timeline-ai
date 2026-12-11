import { signJsonToken, verifyJsonToken } from '@timeline/shared/crypto/hmac';
import { requireAuthSecret } from '@timeline/shared/env';
import { cookies } from 'next/headers';

const COOKIE_NAME = 'pending_invite';
const TTL_MS = 15 * 60 * 1000;

interface SignedPayload {
  token: string;
  exp: number;
}

function sign(payload: SignedPayload): string {
  return signJsonToken(payload, requireAuthSecret());
}

function verify(value: string): SignedPayload | null {
  const parsed = verifyJsonToken(value, requireAuthSecret()) as Partial<SignedPayload> | undefined;
  if (typeof parsed?.token !== 'string' || typeof parsed.exp !== 'number') return null;
  if (parsed.exp < Date.now()) return null;
  return { token: parsed.token, exp: parsed.exp };
}

/**
 * Stash a pending invite token in a signed, httpOnly cookie. Set before
 * redirecting into OAuth — `createUser` reads it on the callback to skip
 * the default solo-team creation when the user is joining an existing team.
 */
export async function setPendingInvite(token: string): Promise<void> {
  const value = sign({ token, exp: Date.now() + TTL_MS });
  const jar = await cookies();
  jar.set(COOKIE_NAME, value, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: TTL_MS / 1000,
  });
}

export async function readPendingInvite(): Promise<string | null> {
  const jar = await cookies();
  const raw = jar.get(COOKIE_NAME)?.value;
  if (!raw) return null;
  const verified = verify(raw);
  return verified?.token ?? null;
}

export async function clearPendingInvite(): Promise<void> {
  const jar = await cookies();
  jar.delete(COOKIE_NAME);
}
