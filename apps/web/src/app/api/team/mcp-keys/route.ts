import { childLogger } from '@timeline/shared/logger';
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { trackProductEventBestEffort } from '@/lib/analytics';
import { withRouteScope } from '@/lib/route-scope';
import { reportCaughtError } from '@/lib/sentry-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z.object({
  name: z.string().min(1).max(80),
  allowWebsiteScan: z.boolean().default(false),
  allowWebsiteManage: z.boolean().default(false),
  allowAgent: z.boolean().optional().default(false),
  allowCapture: z.boolean().optional().default(true),
});

const log = childLogger('web:mcp-keys');

export async function GET(): Promise<Response> {
  const got = await withRouteScope({ role: 'admin' });
  if (got instanceof Response) return got;
  const { scope } = got;
  const keys = await scope.mcpOutbound.listKeys();
  return NextResponse.json({
    keys: keys.map((key) => ({
      id: key.id,
      name: key.name,
      prefix: key.prefix,
      scopes: key.scopes,
      lastUsedAt: key.lastUsedAt,
      expiresAt: key.expiresAt,
      createdAt: key.createdAt,
    })),
  });
}

export async function POST(req: Request): Promise<Response> {
  const got = await withRouteScope({ role: 'admin' });
  if (got instanceof Response) return got;
  const { scope, teamId, userId } = got;
  const body: unknown = await req.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'bad_request', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  try {
    const row = await scope.mcpOutbound.createKey({
      name: parsed.data.name,
      allowCapture: parsed.data.allowCapture,
      allowWebsiteScan: parsed.data.allowWebsiteScan,
      allowWebsiteManage: parsed.data.allowWebsiteManage,
      allowAgent: parsed.data.allowAgent,
    });
    trackProductEventBestEffort(
      { kind: 'user', userId, teamId },
      'integration_management_action_completed',
      { action: 'mcp_key_mint', kind: 'mcp_outbound' },
    );
    // One-time plaintext — the only response that ever contains it.
    return NextResponse.json({
      id: row.id,
      name: row.name,
      prefix: row.prefix,
      plaintext: row.plaintext,
      scopes: row.scopes,
      createdAt: row.createdAt,
    });
  } catch (err: unknown) {
    log.error({ err, teamId, actorUserId: userId }, 'Failed to create outbound MCP key');
    reportCaughtError(err, { surface: 'api', operation: 'create_outbound_mcp_key' });
    return NextResponse.json({ error: 'create_failed' }, { status: 500 });
  }
}
