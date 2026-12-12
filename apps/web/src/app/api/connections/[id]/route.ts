import { childLogger } from '@timeline/shared/logger';
import { NextResponse } from 'next/server';

import { withRouteScope } from '@/lib/route-scope';
import { reportCaughtError } from '@/lib/sentry-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = childLogger('web:api:connections');

export async function DELETE(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const got = await withRouteScope();
  if (got instanceof Response) return got;
  const { scope } = got;
  const { id } = await ctx.params;
  let deleted: boolean;
  let cleanupPending = false;
  try {
    const connection = await scope.integrations.getOwnedProviderConnection(id);
    if (connection?.provider === 'granola') {
      const result = await scope.integrations.changeGranolaConnection(id);
      deleted = result.deleted;
      cleanupPending = result.cleanupPending;
    } else deleted = await scope.integrations.deleteOwnedProviderConnection(id);
  } catch (err) {
    log.warn({ err, connectionId: id }, 'provider connection delete failed');
    reportCaughtError(err, { surface: 'api', operation: 'provider_connection_delete' });
    return NextResponse.json({ error: 'disconnect_failed' }, { status: 500 });
  }
  if (!deleted) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json({ ok: true, ...(cleanupPending ? { cleanupPending: true } : {}) });
}
