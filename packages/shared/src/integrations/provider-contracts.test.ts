import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { providerSyncPolicy } from '#src/integrations/provider-descriptors.js';
import { getProvider } from '#src/integrations/registry.js';
import { NATIVE_PROVIDER_IDS, type NativeProviderId } from '#src/integrations/types.js';
const requiredAdapterMethods = [
  'browseResources',
  'validateResourceSelections',
  'backfill',
  'incrementalSync',
] as const;

function providerTestPath(provider: NativeProviderId): string {
  return join(
    process.cwd(),
    'src/integrations/providers',
    `${provider.replaceAll('_', '-')}.test.ts`,
  );
}

function expectWebhookContract(providerId: NativeProviderId): void {
  const provider = getProvider(providerId);
  expect(
    typeof Reflect.get(provider, 'handleWebhook'),
    `${providerId} should normalize verified webhooks`,
  ).toBe('function');
  expect(
    typeof Reflect.get(provider, 'provisionWebhooks'),
    `${providerId} provisions and deprovisions webhooks together`,
  ).toBe(typeof Reflect.get(provider, 'deprovisionWebhook'));
}

describe('native provider adapter contracts', () => {
  it('keeps the registry, native provider list, and policy table in lockstep', () => {
    for (const providerId of NATIVE_PROVIDER_IDS) {
      const provider = getProvider(providerId);
      const policy = providerSyncPolicy(providerId);

      expect(provider.id, `${providerId} provider id should match registry id`).toBe(providerId);
      expect(
        policy.budgetScopes.length,
        `${providerId} should define quota scopes`,
      ).toBeGreaterThan(0);
      expect(
        new Set(policy.budgetScopes).size,
        `${providerId} budget scopes should be unique`,
      ).toBe(policy.budgetScopes.length);
    }
  });

  it('requires every native provider to implement the shared adapter surface', () => {
    for (const providerId of NATIVE_PROVIDER_IDS) {
      const provider = getProvider(providerId);
      if (provider.authentication !== 'api_key') {
        expect(typeof provider.startOAuth).toBe('function');
        expect(typeof provider.handleOAuthCallback).toBe('function');
      }
      for (const method of requiredAdapterMethods) {
        expect(typeof provider[method], `${providerId}.${method} should be implemented`).toBe(
          'function',
        );
      }
    }
  });

  it('requires every native provider to accept verified webhooks', () => {
    for (const providerId of NATIVE_PROVIDER_IDS) {
      expectWebhookContract(providerId);
    }
  });

  it('requires provider-specific tests beside every implemented adapter', () => {
    for (const providerId of NATIVE_PROVIDER_IDS) {
      expect(
        existsSync(providerTestPath(providerId)),
        `${providerId} should have provider-specific tests`,
      ).toBe(true);
    }
  });
});

describe('provider target selection authorization', () => {
  it('allows selected parent resources to cover their supported child targets', () => {
    const cases = [
      {
        provider: 'github',
        parent: { kind: 'github.org', externalId: 'acme' },
        target: { resourceType: 'github.repo', externalId: 'acme/app' },
        expected: { kind: 'github.repo', externalId: 'acme/app' },
      },
      {
        provider: 'sentry',
        parent: { kind: 'sentry.org', externalId: 'acme' },
        target: { resourceType: 'sentry.project', externalId: 'acme/app' },
        expected: { kind: 'sentry.project', externalId: 'acme/app' },
      },
      {
        provider: 'monday',
        parent: { kind: 'monday.board', externalId: 'board-1' },
        target: { resourceType: 'monday.item', externalId: 'board-1:item-1' },
        expected: { kind: 'monday.board', externalId: 'board-1' },
      },
    ] as const;
    for (const { provider, parent, target, expected } of cases) {
      const policy = getProvider(provider).syncSelectionPolicy;
      expect(policy.resolveTarget([parent], target)).toEqual([expected]);
      expect(policy.resolveTarget([{ ...parent, externalId: 'different-parent' }], target)).toEqual(
        [],
      );
    }
  });

  it('does not broaden ordinary targets to unrelated selected resources', () => {
    for (const id of NATIVE_PROVIDER_IDS) {
      const policy = getProvider(id).syncSelectionPolicy;
      const selected = { kind: 'selected.resource', externalId: 'selected-id' };
      expect(
        policy.resolveTarget([selected], {
          resourceType: selected.kind,
          externalId: selected.externalId,
        }),
      ).toEqual([selected]);
      expect(
        policy.resolveTarget([selected], {
          resourceType: selected.kind,
          externalId: 'unselected-id',
        }),
      ).toEqual([]);
    }
  });

  it('keeps all selections attached to shared-feed pagination continuations', () => {
    const selections = [
      { kind: 'folder', externalId: 'one' },
      { kind: 'folder', externalId: 'two' },
    ];
    expect(
      getProvider('google_drive').syncSelectionPolicy.resolveTarget(selections, {
        resourceType: 'drive.changes',
        externalId: 'integration',
        reason: 'provider_pagination_continuation',
      }),
    ).toEqual(selections);
    expect(
      getProvider('linear').syncSelectionPolicy.resolveTarget(selections, {
        resourceType: 'linear.issues',
        externalId: 'integration',
        reason: 'provider_pagination_continuation',
      }),
    ).toEqual(selections);
  });
});
