import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  attentionCategoryForHealthKind,
  classifyIntegrationHealthFailure,
  formatHealthPauseNotice,
  healthPauseAction,
  healthPauseNotificationDedupeKey,
  highestCountedHealthKind,
  integrationHealthPauseAfterMs,
  isReconnectWithoutRetryFailure,
} from '#src/integrations/health.js';
import { ProviderAuthorizationError } from '#src/integrations/types.js';
describe('integration health classification', () => {
  it('requires reconnect instead of retrying unavailable provider authorization', () => {
    for (const provider of ['linear', 'google_drive', 'hubspot', 'notion']) {
      const { message } = new ProviderAuthorizationError(provider);
      expect(classifyIntegrationHealthFailure(message)).toEqual({ counted: true, kind: 'auth' });
      expect(isReconnectWithoutRetryFailure(message)).toBe(true);
    }
  });
  it('counts 401/403/404 and lost GitHub access as access_revoked', () => {
    expect(classifyIntegrationHealthFailure('GitHub GET /repos/acme/app: 403 forbidden')).toEqual({
      counted: true,
      kind: 'access_revoked',
    });
    expect(
      classifyIntegrationHealthFailure('GitHub GET /repos/acme/app failed with status 404'),
    ).toEqual({
      counted: true,
      kind: 'access_revoked',
    });
    expect(classifyIntegrationHealthFailure('Resource not accessible by integration')).toEqual({
      counted: true,
      kind: 'access_revoked',
    });
    expect(classifyIntegrationHealthFailure('Bad credentials')).toEqual({
      counted: true,
      kind: 'access_revoked',
    });
    expect(attentionCategoryForHealthKind('access_revoked')).toBe('access_revoked');
  });

  it('counts connectivity failures and ignores rate limits and 5xx', () => {
    expect(classifyIntegrationHealthFailure('TypeError fetch failed code=ETIMEDOUT')).toEqual({
      counted: true,
      kind: 'connectivity',
    });
    expect(classifyIntegrationHealthFailure('connect ECONNREFUSED 140.82.112.6:443')).toEqual({
      counted: true,
      kind: 'connectivity',
    });
    expect(classifyIntegrationHealthFailure('github_rate_limited retry later')).toEqual({
      counted: false,
      reason: 'rate_limited',
    });
    expect(classifyIntegrationHealthFailure('GitHub GET /repos/acme/app: 503')).toEqual({
      counted: false,
      reason: 'transient',
    });
    expect(classifyIntegrationHealthFailure('GitHub temporarily overloaded')).toEqual({
      counted: false,
      reason: 'transient',
    });
  });

  it('counts Slack auth error codes so revoked workspaces pause', () => {
    expect(
      classifyIntegrationHealthFailure('Slack conversations.history failed: token_revoked'),
    ).toEqual({ counted: true, kind: 'access_revoked' });
    expect(
      classifyIntegrationHealthFailure('Slack conversations.history failed: invalid_auth'),
    ).toEqual({ counted: true, kind: 'access_revoked' });
    expect(
      classifyIntegrationHealthFailure('Slack conversations.list failed: account_inactive'),
    ).toEqual({ counted: true, kind: 'access_revoked' });
    expect(
      classifyIntegrationHealthFailure('Slack conversations.history failed: not_authed'),
    ).toEqual({ counted: true, kind: 'access_revoked' });
    expect(
      classifyIntegrationHealthFailure('Slack conversations.history failed: token_expired'),
    ).toEqual({ counted: true, kind: 'auth' });
  });

  it('counts expired tokens as auth and gone resources as permanent', () => {
    expect(classifyIntegrationHealthFailure('invalid_grant')).toEqual({
      counted: true,
      kind: 'auth',
    });
    expect(
      classifyIntegrationHealthFailure(
        "Unauthorized to load field 'Query.account', Reason: missing required scopes.",
      ),
    ).toEqual({ counted: true, kind: 'auth' });
    expect(
      classifyIntegrationHealthFailure(
        'github_installation_missing: install the GitHub App for the selected repository and retry sync',
      ),
    ).toEqual({ counted: true, kind: 'auth' });
    expect(isReconnectWithoutRetryFailure('invalid_grant')).toBe(true);
    expect(isReconnectWithoutRetryFailure('GitHub GET /repos/acme/app: 403 forbidden')).toBe(true);
    expect(isReconnectWithoutRetryFailure('GitHub GET /repos/acme/app: 503')).toBe(false);
    expect(classifyIntegrationHealthFailure('No tokens — reconnect required')).toEqual({
      counted: true,
      kind: 'auth',
    });
    expect(
      classifyIntegrationHealthFailure(
        'Pull requests read permission required; update GitHub App repository permissions and reconnect',
      ),
    ).toEqual({ counted: true, kind: 'auth' });
    expect(classifyIntegrationHealthFailure('410 Gone: repository permanently deleted')).toEqual({
      counted: true,
      kind: 'permanent',
    });
    expect(classifyIntegrationHealthFailure('account suspended')).toEqual({
      counted: true,
      kind: 'permanent',
    });
  });

  it('picks the most severe counted kind from mixed partial failures', () => {
    expect(
      highestCountedHealthKind([
        'GitHub temporarily overloaded',
        'fetch failed ECONNREFUSED',
        'GitHub GET /repos/acme/app: 403',
      ]),
    ).toBe('access_revoked');
    expect(highestCountedHealthKind(['503', 'rate limited'])).toBeNull();
  });
});

describe('integration health pause copy', () => {
  it('builds a minimal Paused notice and reconnect vs resume action', () => {
    expect(formatHealthPauseNotice({ provider: 'github', kind: 'access_revoked' })).toBe(
      'Paused: GitHub access was revoked.',
    );
    expect(
      formatHealthPauseNotice({
        provider: 'github',
        kind: 'connectivity',
        firstFailedAt: new Date('2026-06-25T12:00:00.000Z'),
        now: new Date('2026-06-28T12:00:00.000Z'),
      }),
    ).toBe("Paused: GitHub hasn't responded for 3 days.");
    expect(healthPauseAction('access_revoked')).toEqual({
      action: 'reconnect',
      href: '/app/connections/sources',
      label: 'Reconnect',
    });
    expect(healthPauseAction('connectivity')).toEqual({
      action: 'resume',
      label: 'Resume',
    });
    expect(integrationHealthPauseAfterMs(72)).toBe(72 * 60 * 60 * 1000);
    expect(
      healthPauseNotificationDedupeKey(
        '33333333-3333-4333-8333-333333333333',
        new Date('2026-06-28T12:00:00.000Z'),
      ),
    ).toBe(
      'integration_health_pause:33333333-3333-4333-8333-333333333333:2026-06-28T12:00:00.000Z',
    );
  });
});
