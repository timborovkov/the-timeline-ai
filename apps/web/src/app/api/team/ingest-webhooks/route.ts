import { auditLog, ingestWebhookCredentials, ingestWebhooks } from '@timeline/db';
import { TIMELINE_EVENT_CLASSES } from '@timeline/shared/event-class';
import * as ingestWebhookKeys from '@timeline/shared/ingest-webhooks';
import { childLogger } from '@timeline/shared/logger';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { NextResponse } from 'next/server';
import { z } from 'zod';

import { trackProductEventBestEffort } from '@/lib/analytics';
import { db } from '@/lib/db';
import { withRouteScope } from '@/lib/route-scope';
import { reportCaughtError } from '@/lib/sentry-report';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const createSchema = z.object({
  name: z.string().trim().min(1).max(80),
  visibilityDefault: z.enum(['team', 'private']).default('team'),
  eventClass: z.enum(TIMELINE_EVENT_CLASSES).default('pulse'),
  proposalGenerationEnabled: z.boolean().default(true),
});

const log = childLogger('web:ingest-webhooks');

export async function GET(): Promise<Response> {
  const gate = await withRouteScope({ role: 'admin' });
  if (gate instanceof Response) return gate;
  const rows = await db
    .select({
      webhook: ingestWebhooks,
      credential: ingestWebhookCredentials,
    })
    .from(ingestWebhooks)
    .leftJoin(
      ingestWebhookCredentials,
      and(
        eq(ingestWebhookCredentials.webhookId, ingestWebhooks.id),
        isNull(ingestWebhookCredentials.revokedAt),
      ),
    )
    .where(eq(ingestWebhooks.teamId, gate.teamId))
    .orderBy(desc(ingestWebhooks.createdAt), desc(ingestWebhookCredentials.createdAt));

  const byId = new Map<
    string,
    {
      id: string;
      name: string;
      visibilityDefault: string;
      eventClass: string;
      proposalGenerationEnabled: boolean;
      disabledAt: string | null;
      createdAt: string;
      credentials: {
        id: string;
        prefix: string;
        lastUsedAt: string | null;
        createdAt: string;
      }[];
    }
  >();
  for (const row of rows) {
    const webhookId = row.webhook.id;
    const existing = byId.get(webhookId) ?? {
      id: webhookId,
      name: row.webhook.name,
      visibilityDefault: row.webhook.visibilityDefault,
      eventClass: row.webhook.eventClass,
      proposalGenerationEnabled: row.webhook.proposalGenerationEnabled,
      disabledAt: row.webhook.disabledAt ? row.webhook.disabledAt.toISOString() : null,
      createdAt: row.webhook.createdAt.toISOString(),
      credentials: [],
    };
    if (row.credential) {
      existing.credentials.push({
        id: row.credential.id,
        prefix: row.credential.keyPrefix,
        lastUsedAt: row.credential.lastUsedAt ? row.credential.lastUsedAt.toISOString() : null,
        createdAt: row.credential.createdAt.toISOString(),
      });
    }
    byId.set(webhookId, existing);
  }
  return NextResponse.json({ webhooks: Array.from(byId.values()) });
}

// react-doctor-disable-next-line react-doctor/webhook-signature-risk -- This is the authenticated dashboard management route, not a provider webhook; withRouteScope gates it before parsing.
export async function POST(req: Request): Promise<Response> {
  const gate = await withRouteScope({ role: 'admin' });
  if (gate instanceof Response) return gate;
  const body: unknown = await req.json();
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'bad_request', issues: parsed.error.issues },
      { status: 400 },
    );
  }
  const minted = ingestWebhookKeys.mintCredential();
  const created = await db
    .transaction(async (tx) => {
      const webhookRows = await tx
        .insert(ingestWebhooks)
        .values({
          teamId: gate.teamId,
          ownerUserId: gate.userId,
          name: parsed.data.name,
          visibilityDefault: parsed.data.visibilityDefault,
          eventClass: parsed.data.eventClass,
          proposalGenerationEnabled: parsed.data.proposalGenerationEnabled,
        })
        .returning();
      const webhook = webhookRows[0];
      if (!webhook) throw new Error('create_failed');
      const credentialRows = await tx
        .insert(ingestWebhookCredentials)
        .values({
          teamId: gate.teamId,
          webhookId: webhook.id,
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
        action: 'ingest_webhook.create',
        targetType: 'ingest_webhook',
        targetId: webhook.id,
        targetVisibility: webhook.visibilityDefault,
        targetOwnerUserId: webhook.ownerUserId,
        metadata: { credential_id: credential.id },
      });
      return { webhook, credential };
    })
    .catch((err: unknown) => {
      log.error({ err, teamId: gate.teamId }, 'Failed to create ingest webhook');
      reportCaughtError(err, { surface: 'api', operation: 'create_ingest_webhook' });
      return null;
    });
  if (!created) return NextResponse.json({ error: 'create_failed' }, { status: 500 });
  trackProductEventBestEffort(
    { kind: 'user', userId: gate.userId, teamId: gate.teamId },
    'integration_management_action_completed',
    { action: 'webhook_create', kind: 'custom_ingest_webhook' },
  );
  return NextResponse.json({
    id: created.webhook.id,
    name: created.webhook.name,
    visibilityDefault: created.webhook.visibilityDefault,
    eventClass: created.webhook.eventClass,
    proposalGenerationEnabled: created.webhook.proposalGenerationEnabled,
    credential: {
      id: created.credential.id,
      prefix: created.credential.keyPrefix,
      plaintext: minted.plaintext,
      createdAt: created.credential.createdAt,
    },
    createdAt: created.webhook.createdAt,
  });
}
