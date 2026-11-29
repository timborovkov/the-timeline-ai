import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { encryptSecret } from '#src/crypto/secrets.js';
import { getEnv } from '#src/env.js';
import {
  granolaCredentials,
  granolaParse,
  granolaRequest,
  GranolaHttpError,
} from '#src/integrations/granola-api.js';
import type {
  WebhookProvisionInput,
  WebhookSubscription,
  WebhookDeprovisionInput,
} from '#src/integrations/types.js';

const endpoint = z.object({ id: z.string(), url: z.url(), enabled: z.boolean() });
export const granolaNotification = z.object({
  event_id: z.string().min(1).max(256),
  event_type: z.enum(['note.generated', 'note.edited', 'note.access_granted']),
  note_id: z.string().regex(/^not_[a-zA-Z0-9]+$/),
  occurred_at: z.iso.datetime({ offset: true }),
});

export function verifyGranolaSignature(
  body: string,
  headers: Headers,
  secret: string,
  now = Date.now(),
): boolean {
  const id = headers.get('webhook-id');
  const timestamp = headers.get('webhook-timestamp');
  if (
    !id ||
    !timestamp ||
    !/^\d+$/.test(timestamp) ||
    Math.abs(now / 1000 - Number(timestamp)) > 300 ||
    !secret.startsWith('whsec_')
  )
    return false;
  const expected = createHmac('sha256', Buffer.from(secret.slice(6), 'base64'))
    .update(`${id}.${timestamp}.${body}`)
    .digest();
  return (headers.get('webhook-signature') ?? '').split(' ').some((signature) => {
    const [version, encoded] = signature.split(',');
    if (version !== 'v1' || !encoded) return false;
    const actual = Buffer.from(encoded, 'base64');
    return expected.length === actual.length && timingSafeEqual(expected, actual);
  });
}

async function remove(tokens: unknown, id: string) {
  try {
    await granolaRequest(tokens, `/webhook-endpoints/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  } catch (error) {
    if (!(error instanceof GranolaHttpError && error.status === 404)) throw error;
  }
}

export async function provisionGranolaWebhooks(
  input: WebhookProvisionInput,
): Promise<WebhookSubscription[]> {
  const { integration, tokens, selections, existingSubscriptions = [], ctx } = input;
  if (!ctx) throw new Error('granola_webhook_persistence_required');
  const credentials = granolaParse(granolaCredentials, tokens);
  const base = new URL(`/api/webhooks/granola/${integration.id}/`, getEnv().AUTH_URL);
  if (base.protocol !== 'https:') throw new Error('granola_webhook_requires_public_https');
  const remote = granolaParse(
    z.object({ webhook_endpoints: z.array(endpoint) }),
    await granolaRequest(tokens, '/webhook-endpoints'),
  ).webhook_endpoints;
  const folders = [
    ...new Set(selections.filter((s) => s.kind === 'granola.folder').map((s) => s.externalId)),
  ].sort();
  const active: WebhookSubscription[] = [];
  const desiredUrls = new Set<string>();
  for (let i = 0; i < folders.length; i += 100) {
    const group = folders.slice(i, i + 100);
    const partition = createHash('sha256')
      .update(JSON.stringify([group, credentials.scopes]))
      .digest('hex')
      .slice(0, 32);
    const url = new URL(partition, base).toString();
    desiredUrls.add(url);
    const prior = existingSubscriptions.find(
      (s) => s.externalResourceId === partition && s.signingSecret,
    );
    const found = remote.find((s) => s.url === url && s.id === prior?.externalSubscriptionId);
    let subscription: WebhookSubscription;
    if (prior && found) {
      await granolaRequest(tokens, `/webhook-endpoints/${encodeURIComponent(found.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({
          enabled: true,
          folder_ids: group,
          events: ['note.generated', 'note.edited', 'note.access_granted'],
        }),
      });
      subscription = { ...prior, expiresAt: new Date(Date.now() + 2 * 86_400_000) };
    } else {
      // A create can succeed remotely while its one-time secret fails to persist locally.
      // Only endpoints with this integration's exact callback are ours to replace.
      for (const orphan of remote.filter((s) => s.url === url)) await remove(tokens, orphan.id);
      const created = granolaParse(
        endpoint.extend({ signing_secret: z.string().startsWith('whsec_') }),
        await granolaRequest(tokens, '/webhook-endpoints', {
          method: 'POST',
          body: JSON.stringify({
            url,
            scopes: credentials.scopes,
            folder_ids: group,
            events: ['note.generated', 'note.edited', 'note.access_granted'],
          }),
        }),
      );
      subscription = {
        externalSubscriptionId: created.id,
        resourceKind: 'granola.webhook',
        externalResourceId: partition,
        eventType: 'notes',
        signingSecret: encryptSecret(created.signing_secret),
        expiresAt: new Date(Date.now() + 2 * 86_400_000),
      };
    }
    await ctx.persistWebhookSubscription(subscription);
    active.push(subscription);
  }
  for (const old of remote) {
    if (old.url.startsWith(base.toString()) && !desiredUrls.has(old.url))
      await remove(tokens, old.id);
  }
  return active;
}

export async function deprovisionGranolaWebhook(input: WebhookDeprovisionInput): Promise<void> {
  if (input.subscription.externalSubscriptionId)
    await remove(input.tokens, input.subscription.externalSubscriptionId);
}
