import { childLogger } from '@timeline/shared/logger';
import { NextResponse } from 'next/server';

import { requireRedisQueue } from '@/lib/queue';
import { withRouteScope } from '@/lib/route-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = childLogger('web:api:integrations:resume');

function healthCause(error: string | null): string {
  return (error ?? 'none').replace(/\s+/g, ' ').slice(0, 200);
}

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const [{ id }, got] = await Promise.all([ctx.params, withRouteScope({ role: 'admin' })]);
  if (got instanceof Response) return got;
  const { scope, teamId, userId } = got;
  const integration = await scope.integrations.getIntegration(id);
  if (!integration) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  const result = await scope.integrations.resumeIntegrationHealth(id);
  if (!result.resumed && !result.backfillPending) {
    return NextResponse.json({ ok: true, resumed: false });
  }
  const cause = healthCause(result.previousError);
  log.info(
    {
      integrationId: integration.id,
      teamId,
      provider: integration.provider,
      providerConnectionId: integration.providerConnectionId,
      previousKind: result.previousKind,
      actor: userId,
    },
    `integration health resumed previousKind=${result.previousKind ?? 'unknown'} integrationId=${integration.id} provider=${integration.provider} providerConnectionId=${integration.providerConnectionId ?? 'none'} cause=${cause} actor=${userId}`,
  );
  // react-doctor-disable-next-line react-doctor/async-parallel -- Redis enqueue depends on the queue client; backfill audit and pending-clear only after enqueue commits.
  const redisQueue = await requireRedisQueue();
  await redisQueue.enqueueIntegrationSyncJob({
    kind: 'backfill',
    integrationId: integration.id,
    teamId,
    triggeredBy: userId,
  });
  await scope.integrations.recordAudit(
    'backfill_requested',
    { actor: userId, reason: 'health_resume' },
    integration.id,
  );
  await scope.integrations.completeHealthResumeBackfill(id);
  return NextResponse.json({ ok: true, resumed: true });
}
