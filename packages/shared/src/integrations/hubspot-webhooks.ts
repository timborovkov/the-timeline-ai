import { createHash } from 'node:crypto';

import { z } from 'zod';

import { constantTimeEqual, hmacSha256 } from '#src/crypto/hmac.js';

export function verifyHubSpotSignature(
  secret: string,
  url: string,
  body: string,
  headers: Headers,
  now = Date.now(),
) {
  if (!secret) return false;
  const signature = headers.get('x-hubspot-signature-v3');
  if (signature) {
    const timestamp = headers.get('x-hubspot-request-timestamp');
    if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(now - Number(timestamp)) > 300_000)
      return false;
    return constantTimeEqual(
      hmacSha256(secret, 'POST' + url + body + timestamp),
      Buffer.from(signature, 'base64'),
    );
  }
  if (headers.get('x-hubspot-signature-version') !== 'v1') return false;
  const legacy = headers.get('x-hubspot-signature');
  if (!legacy || !/^[a-f\d]{64}$/i.test(legacy)) return false;
  return constantTimeEqual(
    createHash('sha256')
      .update(secret + body)
      .digest(),
    Buffer.from(legacy, 'hex'),
  );
}

// Retain only portal, event and deal identity. Payload values may describe an unselected pipeline.
const notification = z.object({
  portalId: z.number().int().positive(),
  objectId: z.number().int().positive().optional(),
  objectTypeId: z.string().optional(),
  fromObjectTypeId: z.string().optional(),
  toObjectTypeId: z.string().optional(),
  fromObjectId: z.number().int().optional(),
  toObjectId: z.number().int().optional(),
  occurredAt: z.number().int().positive(),
  subscriptionType: z.string(),
  eventId: z.number().int(),
  propertyName: z.string().optional(),
});
type Notification = z.infer<typeof notification>;

/** Past this many deals, one read of the selected pipelines costs less than a job per deal. */
const MAX_TARGETED_DEALS = 20;

/** The deal a notification names, or null when it can affect several, such as a company rename. */
function changedDealId(row: Notification): string | null {
  const id =
    row.subscriptionType.startsWith('deal.') || row.objectTypeId === '0-3'
      ? (row.objectId ?? row.fromObjectId)
      : row.fromObjectTypeId === '0-3'
        ? row.fromObjectId
        : row.toObjectTypeId === '0-3'
          ? row.toObjectId
          : undefined;
  return id === undefined ? null : String(id);
}

function targetedDeals(deals: Set<string | null>): string[] {
  const ids = [...deals].filter((deal) => deal !== null);
  return ids.length === deals.size && ids.length <= MAX_TARGETED_DEALS ? ids.sort() : [];
}

export function hubspotWebhookBatches(payload: unknown) {
  const parsed = z.array(notification).max(1000).safeParse(payload);
  if (!parsed.success) return null;
  const portals = new Map<string, { keys: Set<string>; deals: Set<string | null> }>();
  for (const row of parsed.data) {
    const supported =
      row.subscriptionType.startsWith('deal.') ||
      row.subscriptionType.startsWith('company.') ||
      (row.subscriptionType.startsWith('object.') &&
        [row.objectTypeId, row.fromObjectTypeId, row.toObjectTypeId].some(
          (type) => type === '0-2' || type === '0-3',
        ));
    if (!supported) continue;
    const portal = String(row.portalId);
    const batch = portals.get(portal) ?? { keys: new Set(), deals: new Set() };
    batch.deals.add(changedDealId(row));
    batch.keys.add(
      JSON.stringify([
        row.objectId,
        row.objectTypeId,
        row.fromObjectId,
        row.toObjectId,
        row.eventId,
        row.occurredAt,
        row.subscriptionType,
        row.propertyName,
      ]),
    );
    portals.set(portal, batch);
  }
  return [...portals].map(([portal, { keys, deals }]) => ({
    portal,
    /** Empty when the selected pipelines need a full read. */
    dealIds: targetedDeals(deals),
    key: createHash('sha256')
      .update(JSON.stringify([...keys].sort()))
      .digest('hex'),
  }));
}
