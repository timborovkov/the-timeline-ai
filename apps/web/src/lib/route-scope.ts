import type { TeamRole } from '@timeline/db/contracts/workspace-access';
import { NextResponse } from 'next/server';

import { resolveScope, type ResolvedScope } from '@/lib/action-scope';

export type RouteScope = Extract<ResolvedScope, { ok: true }>;

/**
 * Active workspace for a route handler, or the JSON error response the workspace API routes share:
 * 401 `unauthorized`, 400 `no_team`, and 403 `forbidden` when `role` is given and not held.
 */
export async function withRouteScope(
  options: { role?: TeamRole } = {},
): Promise<RouteScope | Response> {
  const resolved = await resolveScope();
  if (!resolved.ok) {
    return resolved.reason === 'signed_out'
      ? NextResponse.json({ error: 'unauthorized' }, { status: 401 })
      : NextResponse.json({ error: 'no_team' }, { status: 400 });
  }
  if (options.role) {
    try {
      await resolved.scope.requireMembership(options.role);
    } catch {
      return NextResponse.json({ error: 'forbidden' }, { status: 403 });
    }
  }
  return resolved;
}
