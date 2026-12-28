import { PGlite } from '@electric-sql/pglite';
import {
  teams,
  auditLog,
  integrations,
  platformAdminAudit,
  platformImpersonationSessions,
  users,
  type Db,
} from '@timeline/db';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { BillingOperatorError, requirePlatformAdmin } from '#src/billing/operator-store.js';
import { resetEnvForTests } from '#src/env.js';
import { OPERATOR_CAPABILITIES } from '#src/platform-admin/capabilities.js';
import { checkPlatformAdmin } from '#src/platform-admin/identity.js';
import {
  listPlatformTeams,
  readPlatformTeam,
  directoryPage,
  endImpersonation,
  listPlatformUsers,
  renamePlatformEntity,
  requirePlatformActor,
  resolveImpersonation,
  setPlatformSuspension,
  startImpersonation,
  PlatformAccessError,
} from '#src/platform-admin/index.js';
import {
  placePlatformRetentionHold,
  releasePlatformRetentionHold,
  prunePlatformAdminRecords,
} from '#src/platform-admin/retention.js';
import {
  assertActivePrincipal,
  operatorDatabase,
  guardOperatorScope,
  registerOperatorContextResolver,
  runGuardedJob,
  tagOperatorJob,
} from '#src/platform-admin/runtime.js';
import { applyDbMigrations } from '#src/test/pglite.js';

const ADMIN = '11111111-2222-4333-8444-555555555555';
const MEMBER = '22222222-3333-4444-8555-666666666666';
const TEAM = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const OTHER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeef';
const actor = { userId: ADMIN, email: 'ops@example.test' };
let pg: PGlite;
let db: Db;
const input = {
  teamId: TEAM,
  userId: MEMBER,
  purpose: 'Investigate customer report',
  reference: 'SUP-123',
  authorization: 'Customer request approved by operator',
};
beforeEach(async () => {
  pg = new PGlite();
  await applyDbMigrations(pg);
  db = drizzle(pg) as unknown as Db;
  await pg.exec(
    `INSERT INTO users (id,email,"emailVerified") VALUES ('${ADMIN}','ops@example.test',now()),('${MEMBER}','member@example.test',now()); INSERT INTO teams (id,name,slug) VALUES ('${TEAM}','First','first'),('${OTHER}','Other','other'); INSERT INTO team_members (team_id,user_id,role) VALUES ('${TEAM}','${MEMBER}','member');`,
  );
  process.env.PLATFORM_ADMIN_EMAILS = ' OPS@example.test ';
  resetEnvForTests();
  registerOperatorContextResolver(() => Promise.resolve(null));
});
afterEach(async () => {
  registerOperatorContextResolver(() => Promise.resolve(null));
  delete process.env.PLATFORM_ADMIN_EMAILS;
  resetEnvForTests();
  await pg.close();
});

describe('platform administrator boundary', () => {
  it('bounds each retention sweep and preserves sessions still inside the retention window', async () => {
    await startImpersonation(db, actor, input);
    await pg.exec(`UPDATE platform_impersonation_sessions SET expires_at = now() - interval '29 days';
      INSERT INTO platform_admin_audit (actor_user_id,action,created_at) SELECT '${ADMIN}','old-batch',now() - interval '13 months' FROM generate_series(1,501);`);
    expect(await prunePlatformAdminRecords(db)).toEqual({
      sessionsDeleted: 0,
      auditRecordsDeleted: 500,
      releasedHoldsDeleted: 0,
    });
    expect((await prunePlatformAdminRecords(db)).auditRecordsDeleted).toBe(1);
  });
  it('deletes only ended or expired sessions beyond 30 days and audits beyond 12 months', async () => {
    await startImpersonation(db, actor, input);
    await pg.exec(`UPDATE platform_impersonation_sessions SET expires_at = now() - interval '31 days';
      INSERT INTO platform_admin_audit (actor_user_id,action,created_at) VALUES ('${ADMIN}','old',now() - interval '13 months'),('${ADMIN}','recent',now() - interval '11 months');`);
    expect(await prunePlatformAdminRecords(db)).toEqual({
      sessionsDeleted: 1,
      auditRecordsDeleted: 1,
      releasedHoldsDeleted: 0,
    });
    await startImpersonation(db, actor, input);
    expect((await prunePlatformAdminRecords(db)).sessionsDeleted).toBe(0);
    await pg.exec(
      `UPDATE platform_impersonation_sessions SET ended_at = now() - interval '31 days'`,
    );
    expect((await prunePlatformAdminRecords(db)).sessionsDeleted).toBe(1);
    expect(
      (await db.select().from(platformAdminAudit)).some((row) => row.action === 'recent'),
    ).toBe(true);
  });
  it('preserves held records, audits hold changes, and deletes after release', async () => {
    await startImpersonation(db, actor, input);
    await pg.exec(`UPDATE platform_impersonation_sessions SET expires_at = now() - interval '31 days';
      INSERT INTO platform_admin_audit (actor_user_id,team_id,action,created_at) VALUES ('${ADMIN}','${TEAM}','held',now() - interval '13 months');`);
    const hold = await placePlatformRetentionHold(db, actor, {
      kind: 'team',
      id: TEAM,
      reason: 'Documented preservation request',
      reference: 'LEGAL-1',
    });
    expect(await prunePlatformAdminRecords(db)).toEqual({
      sessionsDeleted: 0,
      auditRecordsDeleted: 0,
      releasedHoldsDeleted: 0,
    });
    await expect(pg.exec("DELETE FROM platform_admin_audit WHERE action = 'held'")).rejects.toThrow(
      'append-only',
    );
    await releasePlatformRetentionHold(db, actor, hold.id, 'Legal owner authorized release');
    expect(await prunePlatformAdminRecords(db)).toEqual({
      sessionsDeleted: 1,
      auditRecordsDeleted: 1,
      releasedHoldsDeleted: 0,
    });
    expect(
      (await db.select().from(platformAdminAudit)).filter((row) =>
        row.action.startsWith('retention.hold.'),
      ).length,
    ).toBe(2);
    await pg.exec(
      `UPDATE platform_admin_retention_holds SET released_at = now() - interval '13 months'`,
    );
    expect((await prunePlatformAdminRecords(db)).releasedHoldsDeleted).toBe(1);
  });
  it('protects user-targeted audit records under holds and rejects ordinary hold operators', async () => {
    await expect(
      placePlatformRetentionHold(
        db,
        { userId: MEMBER, email: 'member@example.test' },
        { kind: 'user', id: MEMBER, reason: 'Not authorized', reference: 'LEGAL-2' },
      ),
    ).rejects.toThrow();
    await pg.exec(
      `INSERT INTO platform_admin_audit (actor_user_id,target_id,action,created_at) VALUES ('${ADMIN}','${MEMBER}','user-history',now() - interval '13 months');`,
    );
    await placePlatformRetentionHold(db, actor, {
      kind: 'user',
      id: MEMBER,
      reason: 'User preservation request',
      reference: 'LEGAL-2',
    });
    expect((await prunePlatformAdminRecords(db)).auditRecordsDeleted).toBe(0);
    await expect(
      pg.exec("UPDATE platform_admin_audit SET reason = 'tampered' WHERE action = 'user-history'"),
    ).rejects.toThrow('append-only');
  });
  it('authorizes a verified allowlisted user without any team memberships', async () => {
    expect((await requirePlatformActor(db, actor)).id).toBe(ADMIN);
  });
  it('rejects unverified, mismatched, ordinary and removed-allowlist identities', async () => {
    await expect(
      requirePlatformActor(db, { userId: MEMBER, email: 'member@example.test' }),
    ).rejects.toThrow();
    await expect(
      requirePlatformActor(db, { ...actor, email: 'another@example.test' }),
    ).rejects.toThrow();
    await db.update(users).set({ emailVerified: null }).where(eq(users.id, ADMIN));
    await expect(requirePlatformActor(db, actor)).rejects.toThrow();
    await db.update(users).set({ emailVerified: new Date() }).where(eq(users.id, ADMIN));
    process.env.PLATFORM_ADMIN_EMAILS = '';
    resetEnvForTests();
    await expect(requirePlatformActor(db, actor)).rejects.toThrow();
  });
  it('shares one identity check between platform and billing operator surfaces', async () => {
    const BillingOperatorErrorMessage = async (candidate: typeof actor) =>
      requirePlatformAdmin(db, candidate).then(
        () => null,
        (error: unknown) => (error instanceof BillingOperatorError ? error.message : 'other'),
      );
    expect(await checkPlatformAdmin(db, actor)).toMatchObject({ ok: true });
    expect(await BillingOperatorErrorMessage(actor)).toBeNull();

    expect(await checkPlatformAdmin(db, { ...actor, email: 'another@example.test' })).toEqual({
      ok: false,
      reason: 'identity_mismatch',
    });
    expect(await checkPlatformAdmin(db, { userId: MEMBER, email: 'member@example.test' })).toEqual({
      ok: false,
      reason: 'not_allowlisted',
    });
    expect(
      await BillingOperatorErrorMessage({ userId: MEMBER, email: 'member@example.test' }),
    ).toBe('Only platform admins can change billing overrides.');

    await db.update(users).set({ emailVerified: null }).where(eq(users.id, ADMIN));
    expect(await checkPlatformAdmin(db, actor)).toEqual({ ok: false, reason: 'unverified' });
    expect(await BillingOperatorErrorMessage(actor)).toBe('Platform admin email must be verified.');

    await db.update(users).set({ suspendedAt: new Date() }).where(eq(users.id, ADMIN));
    expect(await checkPlatformAdmin(db, actor)).toEqual({ ok: false, reason: 'suspended' });
    expect(await BillingOperatorErrorMessage(actor)).toBe('Platform admin account is suspended.');
    await expect(requirePlatformActor(db, actor)).rejects.toBeInstanceOf(PlatformAccessError);
  });
  it('searches literal wildcard characters and clamps invalid pages', async () => {
    expect(directoryPage('-1')).toBe(1);
    expect(directoryPage('2.5')).toBe(1);
    expect((await listPlatformUsers(db, actor, '%', 1)).total).toBe(0);
    expect((await listPlatformUsers(db, actor, 'member@', 1)).total).toBe(1);
    await db
      .insert(users)
      .values(Array.from({ length: 51 }, (_, i) => ({ email: `directory-${i}@example.test` })));
    const first = await listPlatformUsers(db, actor, 'directory-', 1);
    const second = await listPlatformUsers(db, actor, 'directory-', 2);
    expect(first.rows.length).toBe(50);
    expect(second.rows.length).toBe(1);
    expect(first.total).toBe(51);
    expect(first.rows.some((row) => row.id === second.rows[0]?.id)).toBe(false);
  });
  it('renames with an immutable audit record', async () => {
    await renamePlatformEntity(db, actor, 'user', MEMBER, 'Member name');
    expect((await db.select().from(platformAdminAudit))[0]?.action).toBe('user.rename');
    await expect(pg.exec('DELETE FROM platform_admin_audit')).rejects.toThrow('append-only');
  });
  it('suspends and restores users, protecting platform administrators', async () => {
    await expect(
      setPlatformSuspension(db, actor, 'user', ADMIN, true, 'test suspension'),
    ).rejects.toThrow();
    await setPlatformSuspension(db, actor, 'user', MEMBER, true, 'customer incident');
    await expect(assertActivePrincipal(db, TEAM, MEMBER)).rejects.toThrow('Account is suspended');
    await setPlatformSuspension(db, actor, 'user', MEMBER, false, 'incident resolved');
    await assertActivePrincipal(db, TEAM, MEMBER);
  });
  it('restores a team to its previous security state without changing billing', async () => {
    await setPlatformSuspension(db, actor, 'team', TEAM, true, 'customer incident');
    await expect(assertActivePrincipal(db, TEAM)).rejects.toThrow('Workspace is suspended');
    await setPlatformSuspension(db, actor, 'team', TEAM, false, 'incident resolved');
    await assertActivePrincipal(db, TEAM);
  });
  it('installs one wrapper on the underlying method so later replacements intercept it', async () => {
    const objects = {
      setTaskProject: (id: string) => Promise.resolve(`orig:${id}`),
    };
    const scope = guardOperatorScope(
      db,
      TEAM,
      MEMBER,
      { objects },
      { 'objects.setTaskProject': OPERATOR_CAPABILITIES.write },
    );
    expect(scope.objects).toBe(scope.objects);
    expect(scope.objects.setTaskProject).toBe(objects.setTaskProject);
    let intercepted = false;
    const current = objects.setTaskProject;
    objects.setTaskProject = (id: string) => {
      intercepted = true;
      return current(id);
    };
    expect(await scope.objects.setTaskProject('task-1')).toBe('orig:task-1');
    expect(intercepted).toBe(true);
    const spy = vi.spyOn(scope.objects, 'setTaskProject');
    await scope.objects.setTaskProject('task-2');
    expect(spy).toHaveBeenCalledWith('task-2');
    spy.mockRestore();
  });

  it('reads principal status in one query', async () => {
    const query = vi.spyOn(pg, 'query');
    try {
      await assertActivePrincipal(db, TEAM, MEMBER);
      expect(query).toHaveBeenCalledTimes(1);
    } finally {
      query.mockRestore();
    }
    await pg.exec(
      `INSERT INTO team_billing_accounts (team_id, security_state) VALUES ('${TEAM}', 'terminated') ON CONFLICT (team_id) DO UPDATE SET security_state = 'terminated'`,
    );
    await expect(assertActivePrincipal(db, TEAM, MEMBER)).rejects.toThrow(
      /^Workspace is suspended$/,
    );
    await expect(
      assertActivePrincipal(db, '00000000-0000-4000-8000-000000000000', MEMBER),
    ).rejects.toThrow('Workspace is suspended (disabled)');
  });
  it('reuses one principal lookup across a scope and rechecks suspension after a short window', async () => {
    const { withTeam } = await import('#src/team-scope.js');
    const scope = withTeam(db, TEAM, MEMBER);
    const query = vi.spyOn(pg, 'query');
    const principalLookups = () =>
      query.mock.calls.filter(([text]) => text.includes('"team_billing_accounts"')).length;
    const realNow = Date.now.bind(Date);
    let offset = 0;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => realNow() + offset);
    try {
      expect((await scope.timeline.team())?.id).toBe(TEAM);
      await scope.objects.unreadNotificationCount();
      expect((await scope.timeline.team())?.id).toBe(TEAM);
      expect(principalLookups()).toBe(1);

      await setPlatformSuspension(db, actor, 'user', MEMBER, true, 'suspend between operations');
      // A new request builds a new scope and sees the suspension immediately.
      await expect(withTeam(db, TEAM, MEMBER).timeline.team()).rejects.toThrow(
        'Account is suspended',
      );
      offset = 60_000;
      await expect(scope.timeline.team()).rejects.toThrow('Account is suspended');
      // A refused admission is never reused as success.
      await setPlatformSuspension(db, actor, 'user', MEMBER, false, 'restore within window');
      expect((await scope.timeline.team())?.id).toBe(TEAM);
    } finally {
      clock.mockRestore();
      query.mockRestore();
    }
  });
  it('keeps impersonation audit per operation when admission is reused', async () => {
    const { token } = await startImpersonation(db, actor, input);
    const { session } = await resolveImpersonation(db, actor, token);
    registerOperatorContextResolver(() =>
      Promise.resolve({
        actorUserId: ADMIN,
        actorEmail: actor.email,
        effectiveUserId: MEMBER,
        teamId: TEAM,
        sessionId: session.id,
        readOnly: false,
      }),
    );
    const { withTeam } = await import('#src/team-scope.js');
    const scope = withTeam(db, TEAM, MEMBER);
    await scope.timeline.team();
    await scope.timeline.team();
    const audits = await db
      .select({ action: platformAdminAudit.action })
      .from(platformAdminAudit)
      .where(eq(platformAdminAudit.action, 'impersonation.timeline.team'));
    expect(audits).toHaveLength(2);
    await expect(withTeam(db, OTHER, MEMBER).timeline.team()).rejects.toThrow('restricted');
  });
  it('still checks suspension when the first scoped operation uses a transaction client', async () => {
    const { withTeam } = await import('#src/team-scope.js');
    await setPlatformSuspension(db, actor, 'user', MEMBER, true, 'suspend before tx scope');
    await expect(
      db.transaction(async (tx) => {
        const txScope = withTeam(tx as unknown as Db, TEAM, MEMBER);
        return txScope.timeline.team();
      }),
    ).rejects.toThrow('Account is suspended');
    await setPlatformSuspension(db, actor, 'user', MEMBER, false, 'restore before team suspension');
    await setPlatformSuspension(db, actor, 'team', TEAM, true, 'suspend workspace before tx scope');
    await expect(
      db.transaction(async (tx) => {
        const txScope = withTeam(tx as unknown as Db, TEAM, MEMBER);
        return txScope.timeline.team();
      }),
    ).rejects.toThrow('Workspace is suspended');
  });
  it('rejects incomplete capability declarations before installing any wrappers', async () => {
    const surface = { inspect: () => Promise.resolve('visible') };
    expect(() => guardOperatorScope(db, TEAM, MEMBER, surface, {} as never)).toThrow(
      'Missing operator capability for inspect',
    );
    const guarded = guardOperatorScope(db, TEAM, MEMBER, surface, {
      inspect: OPERATOR_CAPABILITIES.read,
    });
    expect(await guarded.inspect()).toBe('visible');
  });

  it('reuses verified admission inside a nested transaction scope', async () => {
    const { withTeam } = await import('#src/team-scope.js');
    const nested = {
      work: async () =>
        db.transaction(async (tx) => {
          const txScope = withTeam(tx as unknown as Db, TEAM, MEMBER);
          return (await txScope.timeline.team())?.id;
        }),
    };
    const scope = guardOperatorScope(db, TEAM, MEMBER, nested, {
      work: OPERATOR_CAPABILITIES.write,
    });
    expect(await scope.work()).toBe(TEAM);
    await setPlatformSuspension(db, actor, 'user', MEMBER, true, 'suspend after nested tx');
    await expect(scope.work()).rejects.toThrow('Account is suspended');
  });
  it('permits internal cleanup but rejects normal suspended work', async () => {
    await setPlatformSuspension(db, actor, 'team', TEAM, true, 'customer incident');
    const { withTeam } = await import('#src/team-scope.js');
    const scope = withTeam(db, TEAM, '00000000-0000-0000-0000-000000000000', {
      skipMembershipCheck: true,
    });
    await expect(scope.mcpOAuth.pruneExpiredCredentials()).resolves.toBeDefined();
    await expect(
      runGuardedJob({ teamId: TEAM, userId: MEMBER }, () => Promise.resolve('bad'), db),
    ).rejects.toThrow('suspended');
  });
});

describe('impersonation lifecycle', () => {
  it('stores only a hash, preserves the member role and revokes on exit', async () => {
    const session = await startImpersonation(db, actor, input);
    const stored = (await db.select().from(platformImpersonationSessions))[0];
    expect(stored?.tokenHash).not.toBe(session.token);
    expect((await resolveImpersonation(db, actor, session.token)).role).toBe('member');
    await endImpersonation(db, ADMIN, session.token);
    await expect(resolveImpersonation(db, actor, session.token)).rejects.toThrow();
  });
  it('rejects forged tokens, another actor, removed members, and expired sessions', async () => {
    const { token } = await startImpersonation(db, actor, input);
    await expect(resolveImpersonation(db, actor, 'forged')).rejects.toThrow();
    await expect(
      resolveImpersonation(db, { userId: MEMBER, email: 'member@example.test' }, token),
    ).rejects.toThrow();
    await db.update(platformImpersonationSessions).set({ expiresAt: new Date(0) });
    await expect(resolveImpersonation(db, actor, token)).rejects.toThrow('expired');
    expect(
      (await db.select().from(platformAdminAudit)).some((e) => e.action === 'impersonation.expire'),
    ).toBe(true);
  });
  it('invalidates membership changes and allowlist removal', async () => {
    const { token } = await startImpersonation(db, actor, input);
    await pg.exec(
      `UPDATE team_members SET authorization_epoch = gen_random_uuid() WHERE user_id = '${MEMBER}'`,
    );
    await expect(resolveImpersonation(db, actor, token)).rejects.toThrow('membership changed');
    process.env.PLATFORM_ADMIN_EMAILS = '';
    resetEnvForTests();
    await expect(resolveImpersonation(db, actor, token)).rejects.toThrow();
  });
  it('audits scoped reads and blocks cross-team and suspended writes', async () => {
    const { token } = await startImpersonation(db, actor, input);
    const ownEvent = crypto.randomUUID();
    const otherEvent = crypto.randomUUID();
    await pg.exec(
      `INSERT INTO raw_events (id,team_id,author_user_id,source,visibility,visibility_owner_user_id) VALUES ('${ownEvent}','${TEAM}','${MEMBER}','web','private','${MEMBER}'),('${otherEvent}','${TEAM}','${ADMIN}','web','private','${ADMIN}')`,
    );
    await setPlatformSuspension(db, actor, 'user', MEMBER, true, 'test incident');
    const resolved = await resolveImpersonation(db, actor, token);
    expect(resolved.readOnly).toBe(true);
    registerOperatorContextResolver(() =>
      Promise.resolve({
        actorUserId: ADMIN,
        actorEmail: actor.email,
        effectiveUserId: MEMBER,
        teamId: TEAM,
        sessionId: resolved.session.id,
        readOnly: true,
      }),
    );
    const scope = guardOperatorScope(
      db,
      TEAM,
      MEMBER,
      {
        getItem: () => Promise.resolve('visible'),
        updateItem: () => Promise.resolve('changed'),
        inspect: () => Promise.resolve('explicit read'),
        getAndMutate: () => Promise.resolve('must not run'),
      },
      {
        getItem: OPERATOR_CAPABILITIES.read,
        updateItem: OPERATOR_CAPABILITIES.write,
        inspect: OPERATOR_CAPABILITIES.read,
        getAndMutate: OPERATOR_CAPABILITIES.write,
      },
    );
    const { withTeam } = await import('#src/team-scope.js');
    const workspace = withTeam(db, TEAM, MEMBER);
    expect(await workspace.timeline.getEvent(ownEvent)).not.toBeNull();
    expect((await workspace.timeline.team())?.id).toBe(TEAM);
    expect(await workspace.objects.unreadNotificationCount()).toBe(0);
    expect(await workspace.suggestions.getApprovalItemCounts()).toEqual({ pending: 0, failed: 0 });
    expect(await workspace.suggestions.listPendingSuggestions()).toEqual([]);
    expect(await workspace.suggestions.withCalendarResolutionHints([])).toEqual([]);
    expect(await workspace.timeline.getEvent(otherEvent)).toBeNull();
    expect(await workspace.timeline.getEventWithFacts(ownEvent)).not.toBeNull();
    const documentId = crypto.randomUUID();
    await pg.exec(
      `INSERT INTO documents (id,team_id,name,visibility,owner_user_id) VALUES ('${documentId}','${TEAM}','private.pdf','private','${MEMBER}')`,
    );
    expect(await workspace.documents.getDocument(documentId)).not.toBeNull();
    const reads = await db.select({ action: auditLog.action }).from(auditLog);
    expect(reads.map((row) => row.action)).toContain('document.detail_read');
    expect(reads.map((row) => row.action)).toContain('event.detail_read');
    await expect(
      operatorDatabase(db)
        .insert(auditLog)
        .values({ teamId: TEAM, action: 'document.visibility_change', targetType: 'document' }),
    ).rejects.toThrow('read-only');
    await expect(operatorDatabase(db).update(auditLog).set({ metadata: {} })).rejects.toThrow(
      'read-only',
    );
    await expect(workspace.requireMembership('admin')).rejects.toThrow('Requires admin role');
    expect(await scope.getItem()).toBe('visible');
    expect(await scope.inspect()).toBe('explicit read');
    await expect(scope.getAndMutate()).rejects.toThrow('read-only');
    await expect(scope.updateItem()).rejects.toThrow('read-only');
    await expect(
      operatorDatabase(db).update(users).set({ name: 'forbidden' }).where(eq(users.id, MEMBER)),
    ).rejects.toThrow('read-only');
    await expect(
      guardOperatorScope(
        db,
        OTHER,
        MEMBER,
        {
          getItem: () => Promise.resolve('wrong team'),
        },
        { getItem: OPERATOR_CAPABILITIES.read },
      ).getItem(),
    ).rejects.toThrow('restricted');
    await expect(tagOperatorJob({ teamId: TEAM })).rejects.toThrow();
  });
  it('lets spies on nested methods intercept closed-over callers after wrapping', async () => {
    const inner = { write: async () => await Promise.resolve('inner') };
    const outer = {
      inner,
      callInner: async () => inner.write(),
    };
    const scope = guardOperatorScope(db, TEAM, MEMBER, outer, {
      'inner.write': OPERATOR_CAPABILITIES.write,
      callInner: OPERATOR_CAPABILITIES.write,
    });
    const write = scope.inner.write;
    const spy = vi.spyOn(scope.inner, 'write').mockImplementation(async () => {
      await write();
      return 'spy';
    });
    try {
      expect(await scope.callInner()).toBe('spy');
    } finally {
      spy.mockRestore();
    }
  });
  it('does not wrap a nested database handle carried on the scope', async () => {
    const originalSelect = Reflect.get(db, 'select');
    const scope = guardOperatorScope(
      db,
      TEAM,
      MEMBER,
      {
        postCommitDb: db,
        readItem: () => Promise.resolve('ok'),
      },
      { readItem: OPERATOR_CAPABILITIES.read },
    );
    expect(scope.postCommitDb).toBe(db);
    expect(Reflect.get(db, 'select')).toBe(originalSelect);
    expect(await scope.readItem()).toBe('ok');
  });
  it('retains document attribution when recovery reconstructs a job after operator exit', async () => {
    const { token } = await startImpersonation(db, actor, input);
    const { session } = await resolveImpersonation(db, actor, token);
    registerOperatorContextResolver(() =>
      Promise.resolve({
        actorUserId: ADMIN,
        actorEmail: actor.email,
        effectiveUserId: MEMBER,
        teamId: TEAM,
        sessionId: session.id,
        readOnly: false,
      }),
    );
    const { withTeam } = await import('#src/team-scope.js');
    const scope = withTeam(db, TEAM, MEMBER).documents;
    const created = await scope.createDocument({
      name: 'recovery.pdf',
      filename: 'recovery.pdf',
      contentType: 'application/pdf',
      folderId: null,
    });
    await scope.finalizeDocumentVersion({
      versionId: created.version.id,
      byteSize: 10,
      contentType: 'application/pdf',
    });
    registerOperatorContextResolver(() => Promise.resolve(null));
    const recovered = { teamId: TEAM, documentVersionId: created.version.id };
    expect(await runGuardedJob(recovered, () => Promise.resolve('authorized'), db)).toBe(
      'authorized',
    );
    await endImpersonation(db, ADMIN, token);
    let executed = false;
    await expect(
      runGuardedJob(
        recovered,
        () => {
          executed = true;
          return Promise.resolve();
        },
        db,
      ),
    ).rejects.toThrow('authorization expired');
    expect(executed).toBe(false);
  });

  it('rechecks impersonation before executing an attributed job', async () => {
    const { token } = await startImpersonation(db, actor, input);
    const { session } = await resolveImpersonation(db, actor, token);
    const data = { teamId: TEAM, userId: MEMBER, platformOperatorSessionId: session.id };
    expect(await runGuardedJob(data, () => Promise.resolve('executed'), db)).toBe('executed');
    await expect(
      runGuardedJob({ ...data, userId: ADMIN }, () => Promise.resolve('bad'), db),
    ).rejects.toThrow();
    await endImpersonation(db, ADMIN, token);
    await expect(
      runGuardedJob(data, () => Promise.resolve('must not execute'), db),
    ).rejects.toThrow();
  });
});

// Sharing permissions are content-free metadata, available only through verified operator reads.
it('exposes workspace sharing permissions to verified platform admins', async () => {
  await db
    .update(teams)
    .set({
      diagnosticSharingEnabled: true,
      evaluationTracing: {
        enabled: true,
        sources: ['telegram'],
        revision: 'synthetic',
        policyVersion: 'synthetic-policy',
      },
    })
    .where(eq(teams.id, TEAM));
  await db.insert(integrations).values([
    { teamId: TEAM, provider: 'github', displayName: 'GitHub' },
    { teamId: TEAM, provider: 'mcp', displayName: 'Legacy connection' },
  ]);
  const detail = await readPlatformTeam(db, actor, TEAM);
  expect(detail?.integrationCount).toBe(1);
  expect(detail?.diagnosticSharingEnabled).toBe(true);
  expect(detail?.evaluationTracing.sources).toEqual(['telegram']);
  const list = await listPlatformTeams(db, actor, TEAM, 1);
  expect(list.rows[0]?.evaluationTracing.enabled).toBe(true);
  await expect(
    readPlatformTeam(db, { userId: MEMBER, email: 'member@example.test' }, TEAM),
  ).rejects.toThrow();
});
