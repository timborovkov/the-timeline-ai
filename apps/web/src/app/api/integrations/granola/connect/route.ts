import { randomUUID } from 'node:crypto';

import { getEnv } from '@timeline/shared/env';
import {
  granolaCredentials,
  listGranolaFolders,
  granolaRequest,
  withProviderRequestContext,
} from '@timeline/shared/integrations';
import { checkRateLimit, rateLimitKey, RATE_LIMITS } from '@timeline/shared/rate-limit';
import { withTeam } from '@timeline/shared/team-scope';
import { z } from 'zod';

import { resolveActiveTeam } from '@/lib/active-team';
import { auth } from '@/lib/auth';
import { db } from '@/lib/db';
import { readCappedTextBody, payloadTooLargeResponse } from '@/lib/request-body';

const input = z.object({
  credentials: granolaCredentials,
  connectionId: z.uuid().optional(),
  displayName: z.string().trim().min(1).max(100).default('Granola'),
});

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user.id) return Response.json({ error: 'unauthorized' }, { status: 401 });
  if (!getEnv().GRANOLA_ENABLED)
    return Response.json({ error: 'granola_not_enabled' }, { status: 404 });
  const origin = request.headers.get('origin');
  if (origin && origin !== new URL(request.url).origin)
    return Response.json({ error: 'forbidden' }, { status: 403 });
  const { active } = await resolveActiveTeam(session.user.id);
  if (!active) return Response.json({ error: 'no_team' }, { status: 400 });
  const body = await readCappedTextBody(request, 16_384);
  if (body.tooLarge) return payloadTooLargeResponse();
  let parsed;
  try {
    parsed = input.safeParse(JSON.parse(body.text));
  } catch {
    return Response.json({ error: 'bad_request' }, { status: 400 });
  }
  if (!parsed.success) return Response.json({ error: 'bad_request' }, { status: 400 });
  const scope = withTeam(db, active.teamId, session.user.id);
  try {
    await scope.requireMembership();
  } catch {
    return Response.json({ error: 'forbidden' }, { status: 403 });
  }
  const limit = await checkRateLimit({
    key: rateLimitKey('granola_connect', 'user', session.user.id),
    ...RATE_LIMITS.integrationConnect,
    failureMode: 'closed',
  });
  if (!limit.ok) return Response.json({ error: 'rate_limited' }, { status: 429 });
  const { credentials, connectionId, displayName } = parsed.data;
  const prior = connectionId
    ? await scope.integrations.getOwnedProviderConnection(connectionId)
    : null;
  if (connectionId && prior?.provider !== 'granola')
    return Response.json({ error: 'not_found' }, { status: 404 });
  const externalAccountId = prior?.externalAccountId ?? `granola-connection:${randomUUID()}`;
  try {
    await withProviderRequestContext(
      { provider: 'granola', purpose: 'setup', externalAccountId },
      async () => {
        await listGranolaFolders(credentials);
        await granolaRequest(credentials, '/notes?page_size=1');
      },
    );
  } catch {
    return Response.json({ error: 'granola_key_validation_failed' }, { status: 400 });
  }
  try {
    const changed = prior
      ? await scope.integrations.changeGranolaConnection(prior.id, {
          displayName,
          tokens: credentials,
          scopes: credentials.scopes,
        })
      : null;
    const cleanupPending = changed?.cleanupPending ?? false;
    const connection =
      changed?.connection ??
      (await scope.integrations.upsertProviderConnection({
        provider: 'granola',
        displayName,
        externalAccountId,
        tokens: credentials,
        scopes: credentials.scopes,
      }));
    return Response.json({
      connectionId: connection.id,
      cleanupPending,
      requiresActivation: Boolean(prior),
    });
  } catch {
    return Response.json({ error: 'granola_connection_failed' }, { status: 503 });
  }
}
