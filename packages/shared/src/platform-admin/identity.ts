import { users, type Db } from '@timeline/db';
import { eq } from 'drizzle-orm';

import { getEnv } from '#src/env.js';

// Platform-administrator identity: the one check behind every platform
// surface (billing operator, impersonation, directory, lifecycle). Kept free of
// team-scope and billing imports so any of them can depend on it.

export interface PlatformActor {
  userId: string;
  email: string;
}

export class PlatformAccessError extends Error {}

function platformAdminEmails(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((email) => email.trim().toLowerCase())
    .filter((email) => email.length > 0);
}

/** Allowlist match against PLATFORM_ADMIN_EMAILS. Team owner/admin is never enough. */
export function isPlatformAdminEmail(
  email: string,
  allowlist: string | undefined = getEnv().PLATFORM_ADMIN_EMAILS,
): boolean {
  const normalized = email.trim().toLowerCase();
  if (!normalized) return false;
  return platformAdminEmails(allowlist).includes(normalized);
}

export type PlatformAdminDenial =
  'suspended' | 'identity_mismatch' | 'unverified' | 'not_allowlisted';

export interface PlatformAdminUser {
  id: string;
  email: string;
  emailVerified: Date | null;
  suspendedAt: Date | null;
}

/**
 * Re-read the actor from the database and decide platform-admin access:
 * not suspended, session email still matches the account, email verified,
 * and allowlisted. Denials are reported in that order.
 */
export async function checkPlatformAdmin(
  db: Db,
  actor: PlatformActor,
): Promise<{ ok: true; user: PlatformAdminUser } | { ok: false; reason: PlatformAdminDenial }> {
  const [user] = await db
    .select({
      id: users.id,
      email: users.email,
      emailVerified: users.emailVerified,
      suspendedAt: users.suspendedAt,
    })
    .from(users)
    .where(eq(users.id, actor.userId))
    .limit(1);
  if (user?.suspendedAt) return { ok: false, reason: 'suspended' };
  const email = user?.email ?? '';
  if (email.toLowerCase() !== actor.email.trim().toLowerCase()) {
    return { ok: false, reason: 'identity_mismatch' };
  }
  if (!user?.emailVerified) return { ok: false, reason: 'unverified' };
  if (!isPlatformAdminEmail(email)) return { ok: false, reason: 'not_allowlisted' };
  return { ok: true, user };
}

export async function requirePlatformActor(
  db: Db,
  actor: PlatformActor,
): Promise<PlatformAdminUser> {
  const result = await checkPlatformAdmin(db, actor);
  if (!result.ok) throw new PlatformAccessError('Platform administrator access required');
  return result.user;
}
