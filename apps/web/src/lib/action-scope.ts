import type { TeamRole } from '@timeline/db/contracts/workspace-access';
import { UUID_RE } from '@timeline/shared/identifiers';
import { withTeam } from '@timeline/shared/team-scope';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';

export const uuidSchema = z.string().regex(UUID_RE, 'Invalid id');

type Session = NonNullable<Awaited<ReturnType<typeof auth>>>;
type TeamScope = ReturnType<typeof withTeam>;

export type ScopeFailure =
  | { ok: false; reason: 'signed_out'; error: 'Not signed in' }
  | { ok: false; reason: 'no_team'; error: 'No active team' };

export type ResolvedScope =
  | ScopeFailure
  | {
      ok: true;
      scope: ReturnType<typeof withTeam>;
      teamId: string;
      teamName: string;
      userId: string;
      /** Role recorded on the active membership; call `scope.requireMembership` for an authoritative check. */
      role: TeamRole;
      session: Session;
    };

/** The signed-in user's active workspace scope, shared by server actions and route handlers. */
export async function resolveScope(): Promise<ResolvedScope> {
  const session = await auth();
  if (!session?.user) return { ok: false, reason: 'signed_out', error: 'Not signed in' };
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) return { ok: false, reason: 'no_team', error: 'No active team' };
  return {
    ok: true,
    scope: withTeam(db, active.teamId, session.user.id),
    teamId: active.teamId,
    teamName: active.teamName,
    userId: session.user.id,
    role: active.role,
    session,
  };
}

/** For actions that treat a missing session and a missing workspace the same way. */
export async function activeScope(): Promise<ReturnType<typeof withTeam> | null> {
  const resolved = await resolveScope();
  return resolved.ok ? resolved.scope : null;
}

/**
 * Page entry for routes under the workspace shell. Signed-out visitors go to sign-in; a
 * signed-in user without a workspace goes to onboarding, as the `/app` layout does before
 * any page renders.
 */
export async function requirePageScope() {
  const session = await auth();
  if (!session?.user) redirect('/sign-in');
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) redirect('/onboarding');
  const user = session.user;
  return {
    session: { ...session, user },
    active,
    scope: withTeam(db, active.teamId, user.id),
    teamId: active.teamId,
    userId: user.id,
  };
}

/** Role check that answers "no" for members but lets lookup failures surface. */
export async function scopeHasRole(
  scope: Pick<TeamScope, 'requireMembership'>,
  minRole: Exclude<TeamRole, 'member'>,
): Promise<boolean> {
  const role = await scope.requireMembership();
  return role === 'owner' || (minRole === 'admin' && role === 'admin');
}
