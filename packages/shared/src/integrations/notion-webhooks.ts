import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { type Db, integrations, integrationSelections, integrationSyncState } from '@timeline/db';
import { and, eq, inArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';

import { decryptSecret, encryptSecret } from '#src/crypto/secrets.js';
import { getRedisConnection } from '#src/redis/connection.js';

const uuid = z.uuid();
const envelope = z.object({
  id: uuid,
  workspace_id: uuid,
  accessible_by: z.array(z.object({ id: uuid, type: z.string() })).optional(),
  type: z.string(),
  entity: z.object({ id: uuid, type: z.string() }),
  data: z
    .object({
      page_id: uuid.optional(),
      updated_blocks: z.array(z.object({ id: uuid, type: z.string() })).optional(),
      parent: z
        .object({ type: z.string(), id: uuid.optional(), data_source_id: uuid.optional() })
        .optional(),
    })
    .optional(),
});

export const notionTarget = z.object({
  workspaceId: uuid,
  eventId: uuid,
  changedRows: z.array(uuid).optional(),
  parentDataSourceId: uuid.optional(),
  resourceType: z.enum(['notion.changed_page', 'notion.data_source']),
  externalId: uuid,
});

export function verifyNotionSignature(body: string, signature: string | null, secret: string) {
  if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) return false;
  const expected = createHmac('sha256', secret).update(body).digest();
  return timingSafeEqual(expected, Buffer.from(signature.slice(7), 'hex'));
}

export function notionWebhookHint(payload: unknown) {
  const event = envelope.safeParse(payload).data;
  if (!event) return null;
  const { entity, type } = event;
  let target;
  if (
    entity.type === 'comment' &&
    ['comment.created', 'comment.updated', 'comment.deleted'].includes(type) &&
    event.data?.page_id
  ) {
    target = { resourceType: 'notion.changed_page', externalId: event.data.page_id } as const;
  } else if (
    entity.type === 'page' &&
    [
      'page.content_updated',
      'page.properties_updated',
      'page.created',
      'page.deleted',
      'page.undeleted',
      'page.moved',
      'page.permissions_updated',
    ].includes(type)
  ) {
    target = { resourceType: 'notion.changed_page', externalId: entity.id } as const;
  } else if (
    entity.type === 'data_source' &&
    [
      'data_source.created',
      'data_source.content_updated',
      'data_source.schema_updated',
      'data_source.moved',
      'data_source.deleted',
      'data_source.undeleted',
    ].includes(type)
  ) {
    target = { resourceType: 'notion.data_source', externalId: entity.id } as const;
  } else return null;
  return {
    id: event.id,
    type,
    botIds: event.accessible_by?.filter((a) => a.type === 'bot').map((a) => a.id),
    target: {
      ...target,
      workspaceId: event.workspace_id,
      eventId: event.id,
      changedRows:
        type === 'data_source.content_updated'
          ? [
              ...new Set(
                (event.data?.updated_blocks ?? [])
                  .filter((b) => b.type === 'block' || b.type === 'page')
                  .map((b) => b.id),
              ),
            ]
          : undefined,
      parentDataSourceId:
        entity.type === 'page'
          ? (event.data?.parent?.data_source_id ??
            (event.data?.parent?.type === 'data_source' ? event.data.parent.id : undefined))
          : undefined,
    },
  };
}

// Capability is limited to resolving a verified installation hint into delivery targets.
export async function notionWebhookRecipients(
  db: Db,
  hint: NonNullable<ReturnType<typeof notionWebhookHint>>,
) {
  const isSource = hint.target.resourceType === 'notion.data_source';
  // Some lifecycle deliveries omit accessible_by. Only wake an exact selection previously checked with this installation's credentials.
  const installation =
    hint.botIds === undefined && isSource
      ? and(
          sql`${integrationSyncState.cursor}->>'workspaceId' = ${hint.target.workspaceId}`,
          sql`${integrationSyncState.cursor}->>'botId' = ${integrations.externalAccountId}`,
        )
      : inArray(integrations.externalAccountId, hint.botIds ?? []);
  const selectedDatabase = eq(integrationSelections.selectionKind, 'notion.data_source');
  return db
    .selectDistinct({
      integrationId: integrations.id,
      teamId: integrations.teamId,
      providerConnectionId: integrations.providerConnectionId,
    })
    .from(integrations)
    .innerJoin(integrationSelections, eq(integrationSelections.integrationId, integrations.id))
    .leftJoin(
      integrationSyncState,
      and(
        eq(integrationSyncState.integrationId, integrations.id),
        eq(
          integrationSyncState.resourceType,
          (isSource ? 'notion.availability:' : 'notion.snapshot:') + hint.target.externalId,
        ),
      ),
    )
    .where(
      and(
        eq(integrations.provider, 'notion'),
        eq(integrations.enabled, true),
        installation,
        hint.target.resourceType === 'notion.data_source'
          ? and(selectedDatabase, eq(integrationSelections.externalId, hint.target.externalId))
          : or(
              and(
                selectedDatabase,
                hint.target.parentDataSourceId
                  ? eq(integrationSelections.externalId, hint.target.parentDataSourceId)
                  : sql`${integrationSyncState.cursor}->>'dataSourceId' = ${integrationSelections.externalId}`,
              ),
              and(
                eq(integrationSelections.selectionKind, 'notion.page'),
                eq(integrationSelections.externalId, hint.target.externalId),
              ),
            ),
      ),
    );
}

// Only the private operator command can open a window. Challenges never install a signing key.
const setupKey = 'notion:webhook:setup';
const windowSeconds = 600;
export async function waitForNotionVerification(onReady: () => void, signal: AbortSignal) {
  const redis = getRedisConnection();
  const session = randomUUID();
  const inbox = setupKey + ':' + session;
  if (!(await redis.set(setupKey, session, 'EX', windowSeconds, 'NX')))
    return { status: 'busy' } as const;
  // Keep the control connection available to release the lease on interruption.
  const waiter = redis.duplicate({ lazyConnect: true });
  const interrupt = () => {
    waiter.disconnect();
  };
  signal.addEventListener('abort', interrupt, { once: true });
  try {
    signal.throwIfAborted();
    onReady();
    const result = await waiter.blpop(inbox, windowSeconds);
    if (!result) return { status: 'timeout' } as const;
    const [iv, tag, ciphertext] = result[1].split('.').map((part) => Buffer.from(part, 'base64'));
    if (!iv || !tag || !ciphertext) throw new Error('invalid_verification_envelope');
    return {
      status: 'received',
      token: decryptSecret({ iv, tag, ciphertext }).toString(),
    } as const;
  } finally {
    signal.removeEventListener('abort', interrupt);
    waiter.disconnect();
    await redis.eval(
      "if redis.call('GET',KEYS[1]) == ARGV[1] then return redis.call('DEL',KEYS[1]) end; return 0",
      1,
      setupKey,
      session,
    );
  }
}

export async function receiveNotionVerification(token: string) {
  const redis = getRedisConnection();
  const session = await redis.get(setupKey);
  if (!uuid.safeParse(session).success || !session) return false;
  const { ciphertext, iv, tag } = encryptSecret(token);
  const bytes = [iv, tag, ciphertext].map((part) => part.toString('base64')).join('.');
  return (
    (await redis.eval(
      `if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
     redis.call('DEL', KEYS[1])
     redis.call('RPUSH', KEYS[2], ARGV[2])
     redis.call('EXPIRE', KEYS[2], ARGV[3])
     return 1`,
      2,
      setupKey,
      setupKey + ':' + session,
      session,
      bytes,
      windowSeconds,
    )) === 1
  );
}
