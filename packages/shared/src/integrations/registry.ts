import { isNativeProviderId } from '@timeline/db/integration-providers';

import { getEnv } from '#src/env.js';
import { NATIVE_PROVIDER_LABELS } from '#src/integrations/provider-labels.js';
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

// Native adapters drive sync. The settings catalog also includes planned integrations.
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
  const env = getEnv();
  const appKey =
    {
      granola: 'granola',
      google_drive: env.GOOGLE_CLIENT_ID,
      linear: env.LINEAR_CLIENT_ID,
      hubspot: env.HUBSPOT_CLIENT_ID,
      notion: env.NOTION_CLIENT_ID,
      github: env.GITHUB_APP_ID ?? env.GITHUB_APP_CLIENT_ID,
      monday: env.MONDAY_CLIENT_ID,
      slack: env.SLACK_CLIENT_ID,
      sentry: env.SENTRY_INTEGRATION_CLIENT_ID,
    }[id] ?? id;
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

export function listRegisteredNativeProviderIds(): NativeProviderId[] {
  return (Object.keys(_registry) as NativeProviderId[]).sort();
}

export type IntegrationCategory =
  | 'dev-tools'
  | 'project-management'
  | 'productivity'
  | 'communication'
  | 'crm'
  | 'analytics'
  | 'other';

export type IntegrationKind = 'native';

export type IntegrationStatus = 'native_available' | 'native_unconfigured';

export type IntegrationIngestStatus = 'implemented';

export interface CatalogEntry {
  id: string;
  label: string;
  /** Marketing description shown on cards / settings catalog. */
  description: string;
  /** SVG path relative to /public, e.g. `/connectors/github.svg`. */
  logo: string;
  category: IntegrationCategory;
  kind: IntegrationKind;
  status: IntegrationStatus;
  ingestStatus: IntegrationIngestStatus;
  /** True when shown on the landing-page integration cloud. */
  featured: boolean;
  /** Native adapters expose Connect on `/app/connections/sources`. */
  connectablePath?: '/app/connections/sources';
  /**
   * One example prompt the agent could answer once this is connected.
   * Shown under the cloud on the landing page; gives the visitor a
   * concrete reason to care.
   */
  examplePrompt: string;
}

interface CatalogSeed extends Omit<CatalogEntry, 'status'> {
  /** When set, status flips between native_available / native_unconfigured
   *  based on whether the env returns true. */
  envCheck?: () => boolean;
}

const CATALOG_SEEDS: CatalogSeed[] = [
  {
    id: 'granola',
    label: 'Granola',
    description: 'Capture selected meeting summaries and transcripts with an API key.',
    logo: '/connectors/granola.svg',
    category: 'productivity',
    kind: 'native',
    featured: true,
    ingestStatus: 'implemented',
    examplePrompt: 'What did we promise the customer, and what has shipped since?',
    connectablePath: '/app/connections/sources',
    envCheck: () => true,
  },
  // ─────────────────────── Native adapters ───────────────────────────
  {
    id: 'github',
    label: NATIVE_PROVIDER_LABELS.github,
    description:
      'Capture repository activity. Import issues and track merged pull requests on a board.',
    logo: '/connectors/github.svg',
    category: 'dev-tools',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'What shipped in last week’s releases?',
    envCheck: () => {
      const env = getEnv();
      return Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET);
    },
  },
  {
    id: 'linear',
    label: NATIVE_PROVIDER_LABELS.linear,
    description:
      'Import a Linear team’s issues into a board and keep task statuses in sync. Issues, comments, and projects also provide cited evidence.',
    logo: '/connectors/linear.svg',
    category: 'project-management',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'Which ENG issues did Alice complete this week?',
    envCheck: () => {
      const env = getEnv();
      return Boolean(env.LINEAR_CLIENT_ID && env.LINEAR_CLIENT_SECRET);
    },
  },
  {
    id: 'google_drive',
    label: NATIVE_PROVIDER_LABELS.google_drive,
    description:
      'Selected Drive folders and files become cited timeline events after a quiet editing window. Timeline keeps the latest extracted text to detect changes, then deletes it on disconnect or file removal.',
    logo: '/connectors/google-drive.svg',
    category: 'productivity',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'Summarize the latest version of the partnership agreement.',
    envCheck: () => {
      const env = getEnv();
      return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
    },
  },
  {
    id: 'monday',
    label: NATIVE_PROVIDER_LABELS.monday,
    description:
      'Native workspace sync: boards, records, subitems, updates, column activity, and WorkDocs become cited events.',
    logo: '/connectors/monday.svg',
    category: 'project-management',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'Which launch board records changed this week?',
    envCheck: () => {
      const env = getEnv();
      return Boolean(env.MONDAY_CLIENT_ID && env.MONDAY_CLIENT_SECRET);
    },
  },
  {
    id: 'slack',
    label: NATIVE_PROVIDER_LABELS.slack,
    description:
      'Native workspace sync: selected channels, threads, files, reactions, and edits become cited events.',
    logo: '/connectors/slack.svg',
    category: 'communication',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'What did the team decide about pricing in #leadership last week?',
    envCheck: () => {
      const env = getEnv();
      return Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET);
    },
  },
  {
    id: 'sentry',
    label: NATIVE_PROVIDER_LABELS.sentry,
    description:
      'Native issue sync: issue updates, resolved issues, and releases become cited events and incident evidence.',
    logo: '/connectors/sentry.svg',
    category: 'dev-tools',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'What broke after yesterday’s deploy?',
    envCheck: () => {
      const env = getEnv();
      return Boolean(env.SENTRY_INTEGRATION_CLIENT_ID && env.SENTRY_INTEGRATION_CLIENT_SECRET);
    },
  },

  {
    id: 'notion',
    label: NATIVE_PROVIDER_LABELS.notion,
    description:
      'Capture selected Notion pages and database entries for cited answers and project updates.',
    logo: '/connectors/notion.svg',
    category: 'productivity',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'When did the launch date change?',
    envCheck: () =>
      Boolean(
        getEnv().NOTION_CLIENT_ID &&
        getEnv().NOTION_CLIENT_SECRET &&
        getEnv().NOTION_WEBHOOK_VERIFICATION_TOKEN,
      ),
  },

  {
    id: 'hubspot',
    label: NATIVE_PROVIDER_LABELS.hubspot,
    description: 'Capture deals, associated companies, and stage changes from selected pipelines.',
    logo: '/connectors/hubspot.svg',
    category: 'crm',
    kind: 'native',
    featured: true,
    connectablePath: '/app/connections/sources',
    ingestStatus: 'implemented',
    examplePrompt: 'Which deals moved through our sales pipeline?',
    envCheck: () => Boolean(getEnv().HUBSPOT_CLIENT_ID && getEnv().HUBSPOT_CLIENT_SECRET),
  },
];

function resolveStatus(seed: CatalogSeed): IntegrationStatus {
  // OAuth providers need application credentials; API-key connections do not.
  // Missing environment during prerender must not prevent the catalog from loading.
  try {
    return seed.envCheck?.() ? 'native_available' : 'native_unconfigured';
  } catch {
    return 'native_unconfigured';
  }
}

export function listCatalog(): CatalogEntry[] {
  return CATALOG_SEEDS.map((seed) => {
    const { envCheck: _envCheck, ...rest } = seed;
    return { ...rest, status: resolveStatus(seed) };
  });
}

export function listFeaturedCatalog(): CatalogEntry[] {
  return listCatalog().filter((c) => c.featured && c.status === 'native_available');
}

export interface LegacyCatalogEntry {
  id: NativeProviderId;
  label: string;
  description: string;
  logo: string;
  available: boolean;
}

export function listAvailableProviders(): LegacyCatalogEntry[] {
  return listCatalog().map((c) => ({
    id: c.id as LegacyCatalogEntry['id'],
    label: c.label,
    description: c.description,
    logo: c.logo,
    available: c.status === 'native_available',
  }));
}
