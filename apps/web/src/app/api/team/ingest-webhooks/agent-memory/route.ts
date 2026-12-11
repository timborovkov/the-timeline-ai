import { childLogger } from '@timeline/shared/logger';
import { NextResponse } from 'next/server';

import { withRouteScope } from '@/lib/route-scope';
import { trackProductEventBestEffort } from '@/lib/analytics';
import { reportCaughtError } from '@/lib/sentry-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const log = childLogger('web:ingest-webhooks');

export async function POST(): Promise<Response> {
  const got = await withRouteScope({ role: 'admin' });
  if (got instanceof Response) return got;
  const { scope, teamId, userId } = got;

  try {
    const result = await scope.ingestWebhooks.createAgentMemoryWebhook();
    if (result.created) {
      trackProductEventBestEffort(
        { kind: 'user', userId, teamId },
        'integration_management_action_completed',
        { action: 'webhook_create', kind: 'custom_ingest_webhook' },
      );
      return NextResponse.json({
        created: true,
        id: result.webhook.id,
        name: result.webhook.name,
        plaintext: result.plaintext,
      });
    }
    return NextResponse.json({
      created: false,
      id: result.webhook.id,
      name: result.webhook.name,
    });
  } catch (err: unknown) {
    log.error({ err, teamId }, 'Failed to create agent memory webhook');
    reportCaughtError(err, { surface: 'api', operation: 'create_agent_memory_webhook' });
    return NextResponse.json({ error: 'create_failed' }, { status: 500 });
  }
}
