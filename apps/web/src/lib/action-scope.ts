import type { TeamRole } from '@timeline/db/contracts/workspace-access';
import { UUID_RE } from '@timeline/shared/identifiers';
import { withTeam } from '@timeline/shared/team-scope';
import { redirect } from 'next/navigation';
import { z } from 'zod';

import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';

export const uuidSchema = z.string().regex(UUID_RE, 'Invalid id');

type TeamScope = ReturnType<typeof withTeam>;

type ResolvedScope =
  { ok: false; error: string } | { ok: true; scope: TeamScope; teamId: string; userId: string };

export async function resolveScope(): Promise<ResolvedScope> {
  const session = await auth();
  if (!session?.user) return { ok: false, error: 'Not signed in' };
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) return { ok: false, error: 'No active team' };
  return {
    ok: true,
    scope: withTeam(db, active.teamId, session.user.id),
    teamId: active.teamId,
    userId: session.user.id,
  };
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
