import * as integrationsLib from '@timeline/shared/integrations';
import { childLogger } from '@timeline/shared/logger';
import type { withTeam } from '@timeline/shared/team-scope';
import { NextResponse } from 'next/server';

import { trackProductEventBestEffort } from '@/lib/analytics';
import { db } from '@/lib/db';
import { withRouteScope } from '@/lib/route-scope';
import { reportCaughtError } from '@/lib/sentry-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type TeamScope = ReturnType<typeof withTeam>;

const log = childLogger('web:api:integrations:disconnect');

async function recordDisconnectAuditBestEffort(
  scope: TeamScope,
  kind: 'disconnect' | 'webhook_deprovision_failed',
  payload: Record<string, unknown>,
  integrationId: string | null,
): Promise<void> {
  try {
    await scope.integrations.recordAudit(kind, payload, integrationId);
  } catch (err) {
    log.warn({ err, integrationId, kind }, 'disconnect audit write failed');
    reportCaughtError(err, {
      surface: 'api',
      operation: 'integration_disconnect_audit',
      tags: { kind },
    });
  }
}

async function deprovisionWebhooksBestEffort(
  scope: TeamScope,
  integration: { id: string; provider: string },
): Promise<boolean> {
  try {
    await integrationsLib.adminDeprovisionIntegrationWebhookSubscriptions(db, integration.id);
    return false;
  } catch (err) {
    await recordDisconnectAuditBestEffort(
      scope,
      'webhook_deprovision_failed',
      {
        provider: integration.provider,
        error: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
      },
      integration.id,
    );
    return true;
  }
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
  try {
    // react-doctor-disable-next-line react-doctor/async-parallel -- Cleanup must run before deletion, and success audit only after the delete commits.
    if (integration.provider === 'granola')
      await scope.integrations.setIntegrationEnabled(integration.id, false);
    const cleanupPending = await deprovisionWebhooksBestEffort(scope, integration);
    await scope.integrations.deleteIntegration(integration.id);
    await recordDisconnectAuditBestEffort(
      scope,
      'disconnect',
      { provider: integration.provider },
      null,
    );
    trackProductEventBestEffort(
      { kind: 'user', userId, teamId },
      'integration_management_action_completed',
      { action: 'disconnect', kind: 'native', provider: integration.provider },
    );
    return NextResponse.json({
      ok: true,
      ...(integration.provider === 'granola' && cleanupPending ? { cleanupPending: true } : {}),
    });
  } catch (err) {
    log.warn(
      { err, integrationId: integration.id, provider: integration.provider },
      'disconnect failed',
    );
    reportCaughtError(err, {
      surface: 'api',
      operation: 'integration_disconnect',
      tags: { provider: integration.provider },
    });
    try {
      await scope.integrations.recordAudit(
        'disconnect_failed',
        {
          provider: integration.provider,
          error: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500),
        },
        integration.id,
      );
    } catch {
      // Preserve the client-facing error response even if audit persistence is also down.
    }
    return NextResponse.json({ error: 'disconnect_failed' }, { status: 500 });
  }
}
