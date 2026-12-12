import { NextResponse } from 'next/server';

import { trackProductEventBestEffort } from '@/lib/analytics';
import { withRouteScope } from '@/lib/route-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * Revoke a Timeline-as-MCP-server bearer key. Soft delete via `revoked_at`
 * so we keep the audit trail (`last_used_at`, `created_by_user_id`)
 * intact. Resolve lookups already gate on `revoked_at IS NULL`.
 */
export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const got = await withRouteScope({ role: 'admin' });
  if (got instanceof Response) return got;
  const { scope, teamId, userId } = got;
  const { id } = await ctx.params;
  const revoked = await scope.mcpOutbound.revokeKey(id);
  if (!revoked.found) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  if (revoked.revokedNow) {
    trackProductEventBestEffort(
      { kind: 'user', userId, teamId },
      'integration_management_action_completed',
      { action: 'mcp_key_revoke', kind: 'mcp_outbound' },
    );
  }
  return NextResponse.json({ ok: true });
}
