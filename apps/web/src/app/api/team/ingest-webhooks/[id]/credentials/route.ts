import { auditLog, ingestWebhookCredentials, ingestWebhooks } from '@timeline/db';
import * as ingestWebhookKeys from '@timeline/shared/ingest-webhooks';
import { and, eq, isNull } from 'drizzle-orm';
import { NextResponse } from 'next/server';

import { trackProductEventBestEffort } from '@/lib/analytics';
import { db } from '@/lib/db';
import { withRouteScope } from '@/lib/route-scope';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function POST(
  _req: Request,
  ctx: { params: Promise<{ id: string }> },
): Promise<Response> {
  const gate = await withRouteScope({ role: 'admin' });
  if (gate instanceof Response) return gate;
  const { id } = await ctx.params;
  const minted = ingestWebhookKeys.mintCredential();
  const created = await db.transaction(async (tx) => {
    const webhooks = await tx
      .select()
      .from(ingestWebhooks)
      .where(and(eq(ingestWebhooks.id, id), eq(ingestWebhooks.teamId, gate.teamId)))
      .limit(1)
      .for('update');
    const webhook = webhooks[0];
    if (!webhook) return null;
    await tx
      .update(ingestWebhookCredentials)
      .set({ revokedAt: new Date(), updatedAt: new Date() })
      .where(
        and(
          eq(ingestWebhookCredentials.webhookId, id),
          eq(ingestWebhookCredentials.teamId, gate.teamId),
          isNull(ingestWebhookCredentials.revokedAt),
        ),
      );
    const credentialRows = await tx
      .insert(ingestWebhookCredentials)
      .values({
        teamId: gate.teamId,
        webhookId: id,
        createdByUserId: gate.userId,
        keyHash: minted.hash,
        keyPrefix: minted.prefix,
      })
      .returning();
    const credential = credentialRows[0];
    if (!credential) throw new Error('credential_create_failed');
    await tx.insert(auditLog).values({
      teamId: gate.teamId,
      actorUserId: gate.userId,
      action: 'ingest_webhook.rotate',
      targetType: 'ingest_webhook',
      targetId: webhook.id,
      targetVisibility: webhook.visibilityDefault,
      targetOwnerUserId: webhook.ownerUserId,
      metadata: { credential_id: credential.id },
    });
    return { webhook, credential };
  });
  if (!created) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  trackProductEventBestEffort(
    { kind: 'user', userId: gate.userId, teamId: gate.teamId },
    'integration_management_action_completed',
    { action: 'webhook_rotate', kind: 'custom_ingest_webhook' },
  );
  return NextResponse.json({
    id: created.credential.id,
    prefix: created.credential.keyPrefix,
    plaintext: minted.plaintext,
    createdAt: created.credential.createdAt,
  });
}
