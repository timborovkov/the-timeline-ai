import * as integrationsLib from '@timeline/shared/integrations';
import type { withTeam } from '@timeline/shared/team-scope';
import { NextResponse } from 'next/server';

import { db } from '@/lib/db';
import { requireRedisQueue } from '@/lib/queue';
import { withRouteScope } from '@/lib/route-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type TeamScope = ReturnType<typeof withTeam>;
type RedisQueue = Awaited<ReturnType<typeof requireRedisQueue>>;

function pausedResponse(input: { retryAt: Date; reason: string; scope?: string }): Response {
  return NextResponse.json(
    {
      error: 'provider_budget_paused',
      message: `Provider quota is cooling down until ${input.retryAt.toISOString()}.`,
      reason: input.reason,
      retryAt: input.retryAt.toISOString(),
      ...(input.scope ? { scope: input.scope } : {}),
    },
    { status: 429 },
  );
}

async function enqueueBackfillAndRecordAudit(input: {
  redisQueue: RedisQueue;
  scope: TeamScope;
  integration: { id: string };
  teamId: string;
  userId: string;
}): Promise<void> {
  await input.redisQueue.enqueueIntegrationSyncJob({
    kind: 'backfill',
    integrationId: input.integration.id,
    teamId: input.teamId,
    triggeredBy: input.userId,
  });
  await input.scope.integrations.recordAudit(
    'backfill_requested',
    { actor: input.userId },
    input.integration.id,
  );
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
  if (integration.healthPausedAt) {
    await scope.integrations.recordAudit(
      'backfill_skipped:health',
      {
        actor: userId,
        provider: integration.provider,
        pauseKind: integration.healthPauseKind,
        pausedAt: integration.healthPausedAt.toISOString(),
      },
      integration.id,
    );
    return NextResponse.json(
      {
        error: 'health_paused',
        pauseKind: integration.healthPauseKind,
        pausedAt: integration.healthPausedAt.toISOString(),
      },
      { status: 409 },
    );
  }
  const integrationPause = await integrationsLib.adminLoadIntegrationSyncPause(db, integration.id);
  if (integrationPause) {
    await scope.integrations.recordAudit(
      'backfill_skipped:provider_budget',
      {
        actor: userId,
        provider: integration.provider,
        reason: integrationPause.reason,
        retryAt: integrationPause.retryAt.toISOString(),
      },
      integration.id,
    );
    return pausedResponse(integrationPause);
  }
  const budgetKey = integrationsLib.providerBudgetKeyForIntegration(integration);
  const providerPause = budgetKey
    ? await integrationsLib.adminLoadProviderBudgetPause(db, budgetKey)
    : null;
  if (providerPause) {
    await scope.integrations.recordAudit(
      'backfill_skipped:provider_budget',
      {
        actor: userId,
        provider: integration.provider,
        reason: providerPause.reason,
        scope: providerPause.scope,
        retryAt: providerPause.retryAt.toISOString(),
      },
      integration.id,
    );
    return pausedResponse(providerPause);
  }
  const redisQueue = await requireRedisQueue();
  await enqueueBackfillAndRecordAudit({
    redisQueue,
    scope,
    integration,
    teamId,
    userId,
  });
  return NextResponse.json({ ok: true });
}
