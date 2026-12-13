import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import { resetEnvForTests } from '#src/env.js';
import {
  NATIVE_PROVIDER_DESCRIPTORS,
  providerSyncPolicy,
} from '#src/integrations/provider-descriptors.js';
import { getProvider, listProviderCatalog } from '#src/integrations/registry.js';
import { NATIVE_PROVIDER_IDS } from '#src/integrations/types.js';
const ENV_BACKUP = { ...process.env };

function resetEnv(overrides: NodeJS.ProcessEnv = {}): void {
  process.env = {
    ...ENV_BACKUP,
    AUTH_SECRET: 'test-auth-secret-at-least-sixteen',
    DATABASE_URL: 'postgres://timeline:timeline_dev@localhost:5432/timeline',
    GOOGLE_CLIENT_ID: '',
    GOOGLE_CLIENT_SECRET: '',
    LINEAR_CLIENT_ID: '',
    LINEAR_CLIENT_SECRET: '',
    GITHUB_APP_CLIENT_ID: '',
    GITHUB_APP_CLIENT_SECRET: '',
    MONDAY_CLIENT_ID: '',
    MONDAY_CLIENT_SECRET: '',
    SLACK_CLIENT_ID: '',
    SLACK_CLIENT_SECRET: '',
    SLACK_SIGNING_SECRET: '',
    SENTRY_INTEGRATION_CLIENT_ID: '',
    SENTRY_INTEGRATION_CLIENT_SECRET: '',
    ...overrides,
  };
  resetEnvForTests();
}

describe('integration registry catalog visibility', () => {
  afterEach(() => {
    process.env = { ...ENV_BACKUP };
    resetEnvForTests();
  });

  it('lists unconfigured native providers as unavailable', () => {
    resetEnv();

    expect(listProviderCatalog()).toHaveLength(NATIVE_PROVIDER_IDS.length);
    expect(
      listProviderCatalog()
        .filter((entry) => entry.available)
        .map((entry) => entry.id),
    ).toEqual(['granola']);
  });

  it('shows only native providers whose required env vars are configured', () => {
    resetEnv({
      GITHUB_APP_CLIENT_ID: 'github-client-id',
      GITHUB_APP_CLIENT_SECRET: 'github-client-secret',
    });

    expect(
      listProviderCatalog()
        .filter((entry) => entry.available)
        .map((entry) => entry.id),
    ).toEqual(['granola', 'github']);
  });

  it('shows Slack native sync when OAuth credentials are configured without Events API signing', () => {
    resetEnv({
      SLACK_CLIENT_ID: 'slack-client-id',
      SLACK_CLIENT_SECRET: 'slack-client-secret',
      SLACK_SIGNING_SECRET: '',
    });

    expect(
      listProviderCatalog()
        .filter((entry) => entry.available)
        .map((entry) => entry.id),
    ).toEqual(['granola', 'slack']);
  });

  it('has a shared sync policy for every registered native provider', () => {
    resetEnv();

    for (const provider of NATIVE_PROVIDER_IDS) {
      const policy = providerSyncPolicy(provider);
      expect(policy, `${provider} should have a provider sync policy`).toBe(
        NATIVE_PROVIDER_DESCRIPTORS[provider].sync,
      );
      expect(
        policy.reconciliationIntervalMs,
        `${provider} reconciliation should be bounded`,
      ).toBeGreaterThan(0);
      expect(
        policy.budgetScopes.length,
        `${provider} should declare budget scopes`,
      ).toBeGreaterThan(0);
    }
  });

  it('keeps descriptor authentication in step with each adapter', () => {
    resetEnv();

    for (const providerId of NATIVE_PROVIDER_IDS) {
      expect(
        getProvider(providerId).authentication ?? 'oauth',
        `${providerId} descriptor authentication should match its adapter`,
      ).toBe(NATIVE_PROVIDER_DESCRIPTORS[providerId].authentication);
    }
  });

  it('points catalog logos at checked-in assets', () => {
    resetEnv();

    for (const entry of listProviderCatalog()) {
      expect(entry.logo, `${entry.id} should use a local connector asset`).toMatch(
        /^\/connectors\/.+\.(svg|png)$/,
      );
      expect(
        existsSync(join(process.cwd(), '../../apps/web/public', entry.logo)),
        `${entry.id} logo should exist at ${entry.logo}`,
      ).toBe(true);
    }
  });
});
