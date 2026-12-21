import { AsyncLocalStorage } from 'node:async_hooks';

import { type Db, getDb, users } from '@timeline/db';
import { eq } from 'drizzle-orm';
import type { User } from 'next-auth';
import type { JWT } from 'next-auth/jwt';

/** Account state read alongside the session version, for the same user and request. */
export interface SessionAccountState {
  suspendedAt: Date | null;
}

type SessionAccountStates = Map<string, SessionAccountState>;

// Auth.js runs the jwt callback inside the caller's async context, so a caller that
// opens a scope here can reuse the row the session check already read instead of
// querying `users` again. The state never leaves the server process.
const accountStates = new AsyncLocalStorage<SessionAccountStates>();

/** Run `fn` with a fresh scope that records account state read by session validation. */
export function withSessionAccountStates<T>(fn: () => T, states: SessionAccountStates = new Map()) {
  return accountStates.run(states, fn);
}

/**
 * Account state that session validation read for `userId` in the current (or given) scope.
 * Undefined when no validation in that scope accepted this user; callers must then query.
 */
export function sessionAccountState(
  userId: string,
  states: SessionAccountStates | undefined = accountStates.getStore(),
): SessionAccountState | undefined {
  return states?.get(userId);
}

/** Shared by proxy and server Auth.js: never renew a revoked JWT's version. */
export async function validateSessionVersion(
  token: JWT,
  user?: User,
  db: Db = getDb(),
): Promise<JWT | null> {
  const userId = user?.id ?? token.sub;
  if (!userId) return null;
  const [row] = await db
    .select({ version: users.sessionVersion, suspendedAt: users.suspendedAt })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!row) return null;
  // Credentials carry the version observed before password verification to close
  // the race between checking the old password and a concurrent reset.
  const version = user ? (user.sessionVersion ?? row.version) : (token.sessionVersion ?? 0);
  if (version !== row.version) return null;
  accountStates.getStore()?.set(userId, { suspendedAt: row.suspendedAt ?? null });
  token.sub = userId;
  token.sessionVersion = version;
  return token;
}
