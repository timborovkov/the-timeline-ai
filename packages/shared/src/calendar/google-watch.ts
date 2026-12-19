import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { getEnv } from '#src/env.js';
import { validatePublicUrl } from '#src/http/public-url.js';

const API = 'https://www.googleapis.com/calendar/v3';
export const CALENDAR_RECOVERY_MS = 24 * 60 * 60_000;
export const CALENDAR_WATCH_RENEW_MS = 60 * 60_000;

export function newCalendarWatch(now: Date) {
  const address = new URL('/api/webhooks/google-calendar', getEnv().AUTH_URL).toString();
  if (!address.startsWith('https:') || validatePublicUrl(address))
    throw new Error('Google Calendar push requires a public HTTPS app origin');
  const token = randomBytes(32).toString('hex');
  return {
    id: randomUUID(),
    token,
    tokenHash: createHash('sha256').update(token).digest('hex'),
    address,
    expiresAt: new Date(now.getTime() + 7 * CALENDAR_RECOVERY_MS),
  };
}

export function calendarNotification(headers: Headers) {
  const channelId = headers.get('x-goog-channel-id') ?? '';
  const token = headers.get('x-goog-channel-token') ?? '';
  const resourceId = headers.get('x-goog-resource-id') ?? '';
  const state = headers.get('x-goog-resource-state');
  const message = headers.get('x-goog-message-number') ?? '';
  if (
    !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(channelId) ||
    !/^[\da-f]{64}$/i.test(token) ||
    !resourceId ||
    resourceId.length > 1024 ||
    !/^[1-9]\d{0,19}$/.test(message) ||
    !['sync', 'exists', 'not_exists'].includes(state ?? '')
  )
    return null;
  return {
    channelId,
    tokenHash: createHash('sha256').update(token).digest('hex'),
    resourceId,
    state,
    message,
  };
}

export async function createCalendarWatch(
  calendarId: string,
  accessToken: string,
  watch: ReturnType<typeof newCalendarWatch>,
) {
  const response = await fetch(`${API}/calendars/${encodeURIComponent(calendarId)}/events/watch`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: watch.id,
      type: 'web_hook',
      address: watch.address,
      token: watch.token,
      expiration: String(watch.expiresAt.getTime()),
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`Google Calendar watch failed (${response.status})`);
  const body = (await response.json()) as {
    id?: unknown;
    resourceId?: unknown;
    expiration?: unknown;
  };
  const expiresAt = new Date(Number(body.expiration));
  if (
    body.id !== watch.id ||
    typeof body.resourceId !== 'string' ||
    !body.resourceId ||
    !Number.isFinite(expiresAt.getTime()) ||
    expiresAt.getTime() <= Date.now() + CALENDAR_WATCH_RENEW_MS
  )
    throw new Error('Invalid Google Calendar watch response');
  return { resourceId: body.resourceId, expiresAt };
}

export async function stopCalendarWatch(
  accessToken: string,
  id: string,
  resourceId: string,
): Promise<void> {
  const response = await fetch(`${API}/channels/stop`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, resourceId }),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok && response.status !== 404 && response.status !== 410)
    throw new Error(`Google Calendar watch cleanup failed (${response.status})`);
}
