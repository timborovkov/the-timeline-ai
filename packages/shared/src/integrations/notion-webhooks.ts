import { createHmac, timingSafeEqual } from 'node:crypto';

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

// An operator explicitly arms a short window. The unsigned challenge never becomes a trusted signing key automatically.
const setupKey = 'notion:webhook:setup';
export async function armNotionVerification() {
  await getRedisConnection().set(setupKey, 'armed', 'EX', 600);
}
export async function receiveNotionVerification(token: string) {
  const redis = getRedisConnection();
  if ((await redis.get(setupKey)) !== 'armed') return false;
  const { ciphertext, iv, tag } = encryptSecret(token);
  const bytes = [iv, tag, ciphertext].map((b) => b.toString('base64')).join('.');
  return (
    (await redis.eval(
      "if redis.call('GET',KEYS[1]) ~= 'armed' then return 0 end; redis.call('SET',KEYS[1],ARGV[1],'EX',600); return 1",
      1,
      setupKey,
      bytes,
    )) === 1
  );
}
export async function takeNotionVerification() {
  const value = await getRedisConnection().eval(
    "local v=redis.call('GET',KEYS[1]); if not v or v == 'armed' then return false end; redis.call('DEL',KEYS[1]); return v",
    1,
    setupKey,
  );
  if (typeof value !== 'string') throw new Error('notion_verification_not_received');
  const [iv, tag, ciphertext] = value.split('.').map((part) => Buffer.from(part, 'base64'));
  if (!iv || !tag || !ciphertext) throw new Error('invalid_verification_envelope');
  return decryptSecret({ iv, tag, ciphertext }).toString();
}
