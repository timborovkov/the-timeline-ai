import { isNativeProviderId } from '@timeline/db/integration-providers';

import { getEnv } from '#src/env.js';
import {
  NATIVE_PROVIDER_DESCRIPTORS,
  providerApplicationKey,
} from '#src/integrations/provider-descriptors.js';
import { githubProvider } from '#src/integrations/providers/github.js';
import { googleDriveProvider } from '#src/integrations/providers/google-drive.js';
import { granolaProvider } from '#src/integrations/providers/granola.js';
import { hubspotProvider } from '#src/integrations/providers/hubspot.js';
import { linearProvider } from '#src/integrations/providers/linear.js';
import { mondayProvider } from '#src/integrations/providers/monday.js';
import { notionProvider } from '#src/integrations/providers/notion.js';
import { sentryProvider } from '#src/integrations/providers/sentry.js';
import { slackProvider } from '#src/integrations/providers/slack.js';
import { withProviderRequestContext } from '#src/integrations/request.js';
import type {
  IntegrationProvider,
  NativeProviderId,
  OAuthCallbackInput,
} from '#src/integrations/types.js';

const _registry: Record<NativeProviderId, IntegrationProvider> = {
  granola: granolaProvider,
  google_drive: googleDriveProvider,
  linear: linearProvider,
  github: githubProvider,
  hubspot: hubspotProvider,
  notion: notionProvider,
  monday: mondayProvider,
  slack: slackProvider,
  sentry: sentryProvider,
};

export function getProvider(id: string): IntegrationProvider {
  if (!isNativeProviderId(id)) throw new Error(`Unknown integration provider: ${id}`);
  const provider = _registry[id];
  const provisionWebhooks = provider.provisionWebhooks?.bind(provider);
  const deprovisionWebhook = provider.deprovisionWebhook?.bind(provider);
  const handleWebhook = provider.handleWebhook?.bind(provider);
  const appKey = providerApplicationKey(id, getEnv());
  const run = <T>(
    purpose: 'setup' | 'backfill' | 'resync' | 'webhook' | 'recovery',
    account: string | null | undefined,
    fn: () => T,
  ) =>
    withProviderRequestContext(
      { provider: id, appKey, purpose, ...(account ? { externalAccountId: account } : {}) },
      fn,
    );
  return {
    ...provider,
    ...(provisionWebhooks
      ? {
          provisionWebhooks: (
            input: Parameters<NonNullable<IntegrationProvider['provisionWebhooks']>>[0],
          ) =>
            run('setup', input.integration.externalAccountId, () =>
              provisionWebhooks.call(provider, input),
            ),
        }
      : {}),
    ...(deprovisionWebhook
      ? {
          deprovisionWebhook: (
            input: Parameters<NonNullable<IntegrationProvider['deprovisionWebhook']>>[0],
          ) =>
            run('setup', input.integration.externalAccountId, () =>
              deprovisionWebhook.call(provider, input),
            ),
        }
      : {}),
    ...(provider.authentication !== 'api_key'
      ? {
          handleOAuthCallback: (input: OAuthCallbackInput) =>
            run('setup', undefined, () => provider.handleOAuthCallback(input)),
        }
      : {}),
    browseResources: (integration, tokens, ctx) =>
      run('setup', integration.externalAccountId, () =>
        provider.browseResources(integration, tokens, ctx),
      ),
    validateResourceSelections: (identity, tokens, selections, ctx) =>
      run('setup', identity.externalAccountId, () =>
        provider.validateResourceSelections(identity, tokens, selections, ctx),
      ),
    backfill: (input) =>
      run(input.purpose ?? 'backfill', input.integration.externalAccountId, () =>
        provider.backfill(input),
      ),
    incrementalSync: (input) =>
      run(
        input.purpose ?? (input.target?.triggeredBy === 'webhook' ? 'webhook' : 'recovery'),
        input.integration.externalAccountId,
        () => provider.incrementalSync(input),
      ),
    ...(handleWebhook
      ? {
          handleWebhook: (
            input: Parameters<NonNullable<IntegrationProvider['handleWebhook']>>[0],
          ) =>
            run('webhook', input.integration.externalAccountId, () =>
              handleWebhook.call(provider, input),
            ),
        }
      : {}),
  };
}

export interface ProviderCatalogEntry {
  id: NativeProviderId;
  label: string;
  description: string;
  logo: string;
  /** This deployment has the credentials needed to connect. */
  available: boolean;
}

export function listProviderCatalog(): ProviderCatalogEntry[] {
  return (Object.keys(NATIVE_PROVIDER_DESCRIPTORS) as NativeProviderId[]).map((id) => {
    const { label, description, logo } = NATIVE_PROVIDER_DESCRIPTORS[id];
    return { id, label, description, logo, available: isConfigured(id) };
  });
}

function isConfigured(id: NativeProviderId): boolean {
  // Missing environment during prerender must not prevent the catalog from loading.
  try {
    return NATIVE_PROVIDER_DESCRIPTORS[id].isConfigured(getEnv());
  } catch {
    return false;
  }
}
