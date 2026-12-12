import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
type ServerActionInstrumentation = (
  operation: string,
  options: { headers: Headers | Promise<Headers> },
  callback: () => unknown,
) => Promise<unknown>;

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  getRequestIdentity: vi.fn(),
  headers: vi.fn<() => Headers>(),
  redirect: vi.fn(),
  withServerActionInstrumentation: vi.fn<ServerActionInstrumentation>(
    (_operation, _options, callback) => Promise.resolve(callback()),
  ),
}));

await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: mocks.auth, getRequestIdentity: mocks.getRequestIdentity }),
  () => import('@/lib/auth'),
);

await vi.mock(
  import.meta.resolve('@/lib/auth.config'),
  () => ({
    hasCurrentLegalSession: (user: {
      legalTermsVersion?: string | null;
      legalPrivacyVersion?: string | null;
      legalAcceptedAt?: string | null;
    }) =>
      user.legalTermsVersion === TERMS_VERSION &&
      user.legalPrivacyVersion === PRIVACY_VERSION &&
      Boolean(user.legalAcceptedAt),
  }),
  () => import('@/lib/auth.config'),
);

await vi.mock(
  import.meta.resolve('next/headers'),
  () => ({
    headers: mocks.headers,
  }),
  () => import('next/headers'),
);

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    redirect: mocks.redirect,
  }),
  () => import('next/navigation'),
);

await vi.mock(
  import.meta.resolve('@sentry/nextjs'),
  () => ({
    withServerActionInstrumentation: mocks.withServerActionInstrumentation,
  }),
  () => import('@sentry/nextjs'),
);

const { PRIVACY_VERSION, TERMS_VERSION } = await import('@/lib/legal-versions');
const { runSentryServerAction } = await import('@/lib/sentry-action');

describe('runSentryServerAction', () => {
  beforeEach(() => {
    mocks.auth.mockReset();
    mocks.getRequestIdentity.mockResolvedValue({ impersonation: null });
    mocks.headers.mockReturnValue(
      new Headers({
        'sentry-trace': '0123456789abcdef0123456789abcdef-0123456789abcdef-1',
      }),
    );
    mocks.redirect.mockReset();
    mocks.redirect.mockImplementation(() => {
      throw new Error('NEXT_REDIRECT');
    });
    mocks.withServerActionInstrumentation.mockClear();
    vi.unstubAllEnvs();
  });

  it('blocks provisioning writes during impersonation', async () => {
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'untrusted-action-id' }));
    mocks.auth.mockResolvedValue({
      user: {
        legalTermsVersion: TERMS_VERSION,
        legalPrivacyVersion: PRIVACY_VERSION,
        legalAcceptedAt: '2026-08-21T00:00:00.000Z',
      },
    });
    mocks.getRequestIdentity.mockResolvedValue({ impersonation: { readOnly: false } });
    for (const operation of ['create_agent_provisioning', 'revoke_agent_provisioning']) {
      const callback = vi.fn();
      await expect(
        runSentryServerAction(operation, callback, { blockDuringImpersonation: true }),
      ).rejects.toThrow('Exit impersonation');
      expect(callback).not.toHaveBeenCalled();
    }
    await expect(runSentryServerAction('update_object', () => 'updated')).resolves.toBe('updated');
  });

  it('blocks exactly the account actions that act as the impersonated user', () => {
    // Snapshot of the operations the former operation-name pattern blocked; a change here is a
    // security review, not a refactor.
    const expected = [
      'accept_invite',
      'accept_legal',
      'accept_recipient_invite',
      'assign_comped_plan',
      'bind_slack_conversation',
      'confirm_email_verification',
      'create_agent_provisioning',
      'create_team',
      'create_team_export',
      'decline_invite',
      'generate_group_link_token',
      'generate_personal_link_token',
      'guest_invite_accept',
      'guest_invite_create',
      'invite_member',
      'link_github_oauth',
      'remove_telegram_event',
      'request_password_reset',
      'resend_email_verification',
      'resend_invite',
      'reset_password',
      'revoke_agent_provisioning',
      'revoke_invite',
      'revoke_link_token',
      'set_integration_visibility_default',
      'sign_in',
      'sign_in_with_git_hub',
      'sign_in_with_google',
      'sign_up',
      'start_billing_checkout',
      'start_billing_portal',
      'unbind_chat',
      'unbind_slack_conversation',
      'update_billing_spend_cap',
      'update_mcp_reporting',
    ];
    const sourceRoot = join(process.cwd(), 'src');
    const flagged = new Set<string>();
    const call =
      /\b(?:runSentryServerAction|runGuestAction)(?:<[^>]*>)?\(\s*'([^']+)'[\s\S]*?(?=\b(?:runSentryServerAction|runGuestAction)(?:<[^>]*>)?\(\s*'|$)/g;
    for (const file of readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
      if (file === join('lib', 'sentry-action.ts')) continue;
      const source = readFileSync(join(sourceRoot, file), 'utf8');
      for (const match of source.matchAll(call)) {
        if (match[0].includes('blockDuringImpersonation: true')) flagged.add(match[1] ?? '');
      }
    }
    expect([...flagged].sort()).toEqual(expected);
  });

  it('allows only explicitly classified document reads during suspended inspection', async () => {
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'untrusted-action-id' }));
    mocks.auth.mockResolvedValue(null);
    mocks.getRequestIdentity.mockResolvedValue({ impersonation: { readOnly: true } });
    for (const operation of ['get_document_download_url', 'get_document_preview_url']) {
      await expect(runSentryServerAction(operation, () => 'read')).resolves.toBe('read');
    }
    for (const operation of [
      'finalize_document_version',
      'delete_document',
      'get_unknown_url',
      'accept_legal',
    ]) {
      const callback = vi.fn();
      await expect(runSentryServerAction(operation, callback)).rejects.toThrow(
        'Exit impersonation',
      );
      expect(callback).not.toHaveBeenCalled();
    }
  });

  it('blocks exactly the account actions that act as the impersonated user', () => {
    // Snapshot of the operations the former operation-name pattern blocked; a change here is a
    // security review, not a refactor.
    const expected = [
      'accept_invite',
      'accept_legal',
      'accept_recipient_invite',
      'assign_comped_plan',
      'bind_slack_conversation',
      'confirm_email_verification',
      'create_agent_provisioning',
      'create_team',
      'create_team_export',
      'decline_invite',
      'generate_group_link_token',
      'generate_personal_link_token',
      'guest_invite_accept',
      'guest_invite_create',
      'invite_member',
      'link_github_oauth',
      'remove_telegram_event',
      'request_password_reset',
      'resend_email_verification',
      'resend_invite',
      'reset_password',
      'revoke_agent_provisioning',
      'revoke_invite',
      'revoke_link_token',
      'set_integration_visibility_default',
      'sign_in',
      'sign_in_with_git_hub',
      'sign_in_with_google',
      'sign_up',
      'start_billing_checkout',
      'start_billing_portal',
      'unbind_chat',
      'unbind_slack_conversation',
      'update_billing_spend_cap',
      'update_mcp_reporting',
    ];
    const sourceRoot = join(process.cwd(), 'src');
    const flagged = new Set<string>();
    const call =
      /\b(?:runSentryServerAction|runGuestAction)(?:<[^>]*>)?\(\s*'([^']+)'[\s\S]*?(?=\b(?:runSentryServerAction|runGuestAction)(?:<[^>]*>)?\(\s*'|$)/g;
    for (const file of readdirSync(sourceRoot, { recursive: true, encoding: 'utf8' })) {
      if (!/\.tsx?$/.test(file) || /\.test\.tsx?$/.test(file)) continue;
      if (file === join('lib', 'sentry-action.ts')) continue;
      const source = readFileSync(join(sourceRoot, file), 'utf8');
      for (const match of source.matchAll(call)) {
        if (match[0].includes('blockDuringImpersonation: true')) flagged.add(match[1] ?? '');
      }
    }
    expect([...flagged].sort()).toEqual(expected);
  });

  it('passes only a valid trace header into Sentry instrumentation', async () => {
    mocks.headers.mockReturnValue(
      new Headers({
        'sentry-trace': '0123456789abcdef0123456789abcdef-0123456789abcdef-1',
        referer: 'https://timeline.test/accept-invite/secret?token=private',
        'x-forwarded-for': '203.0.113.10',
        'x-private-secret': 'must-not-reach-sentry',
      }),
    );
    await expect(
      runSentryServerAction('accept_legal', async () => {
        await Promise.resolve();
        return 'ok';
      }),
    ).resolves.toBe('ok');

    const call = mocks.withServerActionInstrumentation.mock.calls[0];
    expect(call).toBeDefined();
    if (!call) return;
    expect(call[0]).toBe('accept_legal');
    const sentryHeaders = await call[1].headers;
    expect(Object.fromEntries(sentryHeaders)).toEqual({
      'sentry-trace': '0123456789abcdef0123456789abcdef-0123456789abcdef-1',
    });
    expect(typeof call[2]).toBe('function');
    expect(mocks.auth).not.toHaveBeenCalled();
  });

  it('drops malformed trace headers instead of forwarding arbitrary text', async () => {
    mocks.headers.mockReturnValue(
      new Headers({ 'sentry-trace': 'person@example.test-private-project' }),
    );

    await runSentryServerAction('accept_legal', () => 'ok');

    const call = mocks.withServerActionInstrumentation.mock.calls[0];
    expect(call).toBeDefined();
    if (!call) return;
    expect(Object.fromEntries(await call[1].headers)).toEqual({});
  });

  it('runs protected actions for a current legal session', async () => {
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'action-id' }));
    mocks.auth.mockResolvedValue({
      user: {
        legalTermsVersion: TERMS_VERSION,
        legalPrivacyVersion: PRIVACY_VERSION,
        legalAcceptedAt: '2026-08-21T00:00:00.000Z',
      },
    });

    await expect(runSentryServerAction('create_team', () => 'ok')).resolves.toBe('ok');
    expect(mocks.redirect).not.toHaveBeenCalled();
  });

  it('skips the legal session gate while publication is withheld', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LEGAL_PUBLICATION_READY', 'false');
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'action-id' }));
    const callback = vi.fn(() => 'ok');
    mocks.auth.mockResolvedValue({
      user: {
        legalTermsVersion: 'old',
        legalPrivacyVersion: 'old',
        legalAcceptedAt: '2026-06-02T00:00:00.000Z',
      },
    });

    await expect(runSentryServerAction('create_team', callback)).resolves.toBe('ok');
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledOnce();
    vi.unstubAllEnvs();
  });

  it('redirects a stale production session once publication is ready', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('LEGAL_PUBLICATION_READY', 'true');
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'action-id' }));
    const callback = vi.fn(() => 'should not run');
    mocks.auth.mockResolvedValue({
      user: {
        legalTermsVersion: 'old',
        legalPrivacyVersion: 'old',
        legalAcceptedAt: '2026-06-02T00:00:00.000Z',
      },
    });

    await expect(runSentryServerAction('create_team', callback)).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.redirect).toHaveBeenCalledWith('/legal/accept?returnTo=%2Fapp');
    expect(callback).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('redirects a stale authenticated action before its callback runs', async () => {
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'action-id' }));
    const callback = vi.fn(() => 'should not run');
    mocks.auth.mockResolvedValue({
      user: {
        legalTermsVersion: 'old',
        legalPrivacyVersion: 'old',
        legalAcceptedAt: '2026-06-02T00:00:00.000Z',
      },
    });

    await expect(runSentryServerAction('create_team', callback)).rejects.toThrow('NEXT_REDIRECT');
    expect(mocks.redirect).toHaveBeenCalledWith('/legal/accept?returnTo=%2Fapp');
    expect(callback).not.toHaveBeenCalled();
  });

  it('leaves the invite return target to the token-aware invite action', async () => {
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'action-id' }));
    const callback = vi.fn(() => 'invite action result');

    await expect(runSentryServerAction('accept_invite', callback)).resolves.toBe(
      'invite action result',
    );
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
    expect(callback).toHaveBeenCalledOnce();
  });

  it('leaves unauthenticated rejection to the action itself', async () => {
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'action-id' }));
    mocks.auth.mockResolvedValue(null);

    await expect(runSentryServerAction('create_team', () => 'action result')).resolves.toBe(
      'action result',
    );
  });

  it('keeps every server-action module on the shared legal and tracing boundary', () => {
    const actionsDirectory = join(process.cwd(), 'src/app/actions');
    const serverActionFiles = readdirSync(actionsDirectory)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .filter((file) =>
        readFileSync(join(actionsDirectory, file), 'utf8').includes("'use server'"),
      );

    expect(serverActionFiles.length).toBeGreaterThan(0);
    for (const file of serverActionFiles) {
      expect(readFileSync(join(actionsDirectory, file), 'utf8'), file).toContain(
        'runSentryServerAction',
      );
    }
  });
  it('allows recovery before legal acceptance for both recovery actions', async () => {
    mocks.headers.mockReturnValue(new Headers({ 'next-action': 'action-id' }));
    for (const operation of ['request_password_reset', 'reset_password']) {
      await expect(runSentryServerAction(operation, () => 'recovered')).resolves.toBe('recovered');
    }
    expect(mocks.auth).not.toHaveBeenCalled();
    expect(mocks.redirect).not.toHaveBeenCalled();
  });
});
