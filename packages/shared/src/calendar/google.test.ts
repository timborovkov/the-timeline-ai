import { createHash } from 'node:crypto';

import { PGlite } from '@electric-sql/pglite';
import { calendarEvents, googleCalendarImports, teams, users, teamMembers } from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { createGoogleCalendarScope } from '#src/calendar/google.js';
import { encryptJson, resetSecretsKeyCacheForTests } from '#src/crypto/secrets.js';
import { resetEnvForTests } from '#src/env.js';
import { withTeam } from '#src/team-scope.js';
import { applyDbMigrations } from '#src/test/pglite.js';

const channelId = crypto.randomUUID();
const channelToken = 'a'.repeat(64);
const channelHash = createHash('sha256').update(channelToken).digest('hex');

const backup = { ...process.env };
beforeEach(() => {
  process.env.GOOGLE_CLIENT_ID = 'fixture';
  process.env.GOOGLE_CLIENT_SECRET = 'fixture';
  process.env.SECRETS_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
});
afterEach(() => {
  process.env = { ...backup };
  resetEnvForTests();
  resetSecretsKeyCacheForTests();
  vi.unstubAllGlobals();
});

describe('Google Calendar sync recovery', () => {
  it.each([
    ['userRateLimitExceeded', 'retrying'],
    ['insufficientPermissions', 'reconnect'],
  ])('classifies a 403 %s as %s', async (reason, expected) => {
    const now = new Date();
    const row = {
      id: 'connection',
      calendarId: 'primary',
      revision: 1,
      nextSyncAt: now,
      ...encryptJson({ refreshToken: 'synthetic' }),
    };
    const set = vi.fn((_values: { syncStatus: string; nextSyncAt: Date }) => ({
      where: () => Promise.resolve(),
    }));
    const db = {
      select: () => ({ from: () => ({ where: () => Promise.resolve([row]) }) }),
      update: () => ({ set }),
    };
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(Response.json({ access_token: 'synthetic' }))
      .mockResolvedValueOnce(
        Response.json(
          { error: { errors: [{ reason }] } },
          { status: 403, headers: { 'retry-after': '3600' } },
        ),
      );
    vi.stubGlobal('fetch', fetch);
    await createGoogleCalendarScope({
      db: db as never,
      teamId: 'team',
      userId: 'user',
      ensureMember: () => Promise.resolve(),
      requireTeamMember: () => Promise.resolve(),
    }).sync(now);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ syncStatus: expected }));
    if (expected === 'retrying') {
      const values = set.mock.calls[0]?.[0] as unknown as { nextSyncAt: Date };
      expect(values.nextSyncAt.getTime()).toBeGreaterThanOrEqual(now.getTime() + 3600000);
    }
  });
});

describe('Google Calendar mirror lifecycle', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle>;
  const teamId = crypto.randomUUID(),
    userId = crypto.randomUUID();
  beforeEach(async () => {
    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg);
    await db.insert(teams).values({ id: teamId, slug: 'calendar-audit', name: 'Synthetic' });
    await db.insert(users).values({ id: userId, email: 'calendar@example.test' });
    await db.insert(teamMembers).values({ teamId, userId, role: 'owner' });
    await db.insert(googleCalendarImports).values({
      teamId,
      userId,
      calendarId: 'primary',
      timezone: 'UTC',
      nextSyncAt: new Date(0),
      syncToken: 'expired-sync',
      lastFullSyncAt: new Date(),
      watchChannelId: channelId,
      watchTokenHash: channelHash,
      watchResourceId: 'calendar-resource',
      watchExpiresAt: new Date(Date.now() + 3 * 86400000),
      ...encryptJson({ refreshToken: 'synthetic' }),
    });
  });
  afterEach(async () => {
    await pg.close();
  });

  it('restarts expired sync cursors, keeps mirrors private, and removes them on disconnect', async () => {
    const requests: URL[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string | URL | Request, init: RequestInit) => {
        expect(init.redirect).toBe('error');
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        requests.push(url);
        if (url.hostname === 'oauth2.googleapis.com')
          return Promise.resolve(Response.json({ access_token: 'synthetic' }));
        if (url.pathname.endsWith('/channels/stop'))
          return Promise.resolve(new Response(null, { status: 204 }));
        if (url.searchParams.has('syncToken'))
          return Promise.resolve(new Response(null, { status: 410 }));
        return Promise.resolve(
          Response.json({
            nextSyncToken: 'fresh-sync',
            items: [
              {
                id: 'event-1',
                summary: 'Synthetic appointment',
                start: { dateTime: '2026-11-30T10:00:00Z' },
                end: { dateTime: '2026-11-30T11:00:00Z' },
              },
            ],
          }),
        );
      }),
    );
    const scope = withTeam(db as never, teamId, userId).calendar.google;
    await scope.sync();
    expect(requests).toHaveLength(3);
    expect(requests[2]?.searchParams.has('syncToken')).toBe(false);
    const [mirror] = await db.select().from(calendarEvents);
    expect(mirror).toMatchObject({
      visibility: 'private',
      createdByUserId: userId,
      source: 'google',
      deletedAt: null,
    });
    const [connection] = await db.select().from(googleCalendarImports);
    expect(connection?.syncToken).toBe('fresh-sync');
    await scope.disconnect();
    expect(await db.select().from(googleCalendarImports)).toHaveLength(0);
    expect((await db.select().from(calendarEvents))[0]?.deletedAt).toBeInstanceOf(Date);
  });

  it('authenticates, deduplicates and binds notifications to the selected calendar', async () => {
    const scope = withTeam(db as never, teamId, userId).calendar.google;
    const future = new Date(Date.now() + 86400000);
    await db.update(googleCalendarImports).set({ nextSyncAt: future });
    const input = {
      channelId,
      tokenHash: channelHash,
      resourceId: 'calendar-resource',
      state: 'exists',
      message: '2',
    };
    expect(await scope.notify({ ...input, tokenHash: 'wrong' })).toBe(false);
    expect(await scope.notify({ ...input, resourceId: 'other-calendar' })).toBe(false);
    expect(await scope.notify(input)).toBe(true);
    expect(await scope.notify(input)).toBe(false);
    expect(await scope.notify({ ...input, message: '1' })).toBe(false);
    const [row] = await db.select().from(googleCalendarImports);
    expect(row?.notificationVersion).toBe(1);
    expect(row?.nextSyncAt.getTime()).toBeLessThan(future.getTime());
    await db.update(googleCalendarImports).set({ nextSyncAt: future, syncStatus: 'retrying' });
    expect(await scope.notify({ ...input, message: '3' })).toBe(true);
    expect((await db.select().from(googleCalendarImports))[0]?.nextSyncAt).toEqual(future);
  });

  it('keeps a notification received during a fetch due after committing that fetch', async () => {
    const scope = withTeam(db as never, teamId, userId).calendar.google;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string) => {
        if (input.includes('oauth2')) return Response.json({ access_token: 'synthetic' });
        await scope.notify({
          channelId,
          tokenHash: channelHash,
          resourceId: 'calendar-resource',
          state: 'exists',
          message: '4',
        });
        return Response.json({ items: [], nextSyncToken: 'new-cursor' });
      }),
    );
    await scope.sync();
    const [row] = await db.select().from(googleCalendarImports);
    expect(row?.syncToken).toBe('new-cursor');
    expect(row?.nextSyncAt).toEqual(row?.lastSyncAt);
  });

  it('provisions a watch and renews it before expiry', async () => {
    process.env.AUTH_URL = 'https://timeline.example.com';
    resetEnvForTests();
    await db.update(googleCalendarImports).set({ watchExpiresAt: new Date(0) });
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn((input: string, init: RequestInit) => {
        calls.push(input);
        if (input.includes('oauth2'))
          return Promise.resolve(Response.json({ access_token: 'synthetic' }));
        if (input.endsWith('/events/watch')) {
          const body = JSON.parse(init.body as string) as {
            id: string;
            token: string;
            address: string;
          };
          expect(body.address).toBe('https://timeline.example.com/api/webhooks/google-calendar');
          expect(body.token).toHaveLength(64);
          return Promise.resolve(
            Response.json({
              id: body.id,
              resourceId: 'renewed-resource',
              expiration: String(Date.now() + 7 * 86400000),
            }),
          );
        }
        if (input.endsWith('/channels/stop'))
          return Promise.resolve(new Response(null, { status: 204 }));
        return Promise.resolve(Response.json({ items: [], nextSyncToken: 'new-cursor' }));
      }),
    );
    await withTeam(db as never, teamId, userId).calendar.google.sync();
    const [row] = await db.select().from(googleCalendarImports);
    expect(row?.watchResourceId).toBe('renewed-resource');
    expect(row?.watchChannelId).not.toBe(channelId);
    if (!row?.lastSyncAt) throw new Error('Missing completed import');
    expect(row.nextSyncAt.getTime() - row.lastSyncAt.getTime()).toBe(86400000);
    expect(calls.filter((url) => url.endsWith('/events/watch'))).toHaveLength(1);
    expect(calls.filter((url) => url.endsWith('/channels/stop'))).toHaveLength(1);
  });

  it('does not recreate mirrors when disconnect wins during provider fetch', async () => {
    const scope = withTeam(db as never, teamId, userId).calendar.google;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        );
        if (url.hostname === 'oauth2.googleapis.com')
          return Response.json({ access_token: 'synthetic' });
        if (url.pathname.endsWith('/channels/stop')) return new Response(null, { status: 204 });
        await scope.disconnect();
        return Response.json({
          nextSyncToken: 'late-sync',
          items: [
            {
              id: 'late-event',
              summary: 'Late synthetic appointment',
              start: { dateTime: '2026-11-30T10:00:00Z' },
              end: { dateTime: '2026-11-30T11:00:00Z' },
            },
          ],
        });
      }),
    );
    await scope.sync();
    expect(await db.select().from(calendarEvents)).toHaveLength(0);
    expect(
      await db.select().from(googleCalendarImports).where(eq(googleCalendarImports.userId, userId)),
    ).toHaveLength(0);
  });
});
