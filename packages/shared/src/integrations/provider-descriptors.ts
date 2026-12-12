import { isNativeProviderId, type NativeProviderId } from '@timeline/db/integration-providers';

import type { Env } from '#src/env.js';

const HOUR_MS = 60 * 60_000;

export interface ProviderSyncPolicy {
  reconciliationIntervalMs: number;
  budgetScopes: readonly string[];
  /** Webhook work may enqueue targeted syncs; otherwise it falls back to broad catch-up. */
  supportsTargetedSync: boolean;
  /**
   * Webhook payloads carry the full change, so a delivery that yields no sync
   * task is already handled and needs no catch-up.
   */
  webhookPayloadIsComplete: boolean;
}

/**
 * Per-provider facts shared by the server, worker and browser. Keep this module
 * free of adapters and env reads so client components can import it.
 */
export interface NativeProviderDescriptor {
  label: string;
  /** Catalog card copy. */
  description: string;
  /** Connector asset under apps/web/public. */
  logo: string;
  authentication: 'oauth' | 'api_key';
  /** Provider application identity. Request budgets are shared by every account of one app. */
  applicationKey(env: Env): string | undefined;
  /** Whether this deployment has the credentials needed to connect. */
  isConfigured(env: Env): boolean;
  sync: ProviderSyncPolicy;
  /** Admins choose how far back the first team sync reaches. */
  teamHistory: boolean;
  /** Selected resources are software projects; their records are provider-authoritative evidence. */
  softwareProject: boolean;
  /** Synced documents are harvested into workspace documents. */
  documentHarvest: boolean;
  /** Issue/task tracker that owns the lifecycle of the work it records. */
  workTracker: boolean;
}

const defaults = {
  authentication: 'oauth',
  teamHistory: true,
  softwareProject: false,
  documentHarvest: false,
  workTracker: false,
} as const;

const dailySync = {
  reconciliationIntervalMs: 24 * HOUR_MS,
  budgetScopes: ['requests'],
  supportsTargetedSync: true,
  webhookPayloadIsComplete: false,
} as const satisfies ProviderSyncPolicy;

// Key order is the catalog order.
export const NATIVE_PROVIDER_DESCRIPTORS = {
  granola: {
    ...defaults,
    label: 'Granola',
    description: 'Capture selected meeting summaries and transcripts with an API key.',
    logo: '/connectors/granola.svg',
    authentication: 'api_key',
    applicationKey: () => undefined,
    isConfigured: () => true,
    sync: dailySync,
    teamHistory: false,
  },
  github: {
    ...defaults,
    label: 'GitHub',
    description:
      'Capture repository activity. Import issues and track merged pull requests on a board.',
    logo: '/connectors/github.svg',
    applicationKey: (env) => configured(env.GITHUB_APP_ID) ?? configured(env.GITHUB_APP_CLIENT_ID),
    isConfigured: (env) => Boolean(env.GITHUB_APP_CLIENT_ID && env.GITHUB_APP_CLIENT_SECRET),
    sync: { ...dailySync, budgetScopes: ['requests', 'primary', 'secondary'] },
    softwareProject: true,
    workTracker: true,
  },
  linear: {
    ...defaults,
    label: 'Linear',
    description:
      'Import a Linear team’s issues into a board and keep task statuses in sync. Issues, comments, and projects also provide cited evidence.',
    logo: '/connectors/linear.svg',
    applicationKey: (env) => configured(env.LINEAR_CLIENT_ID),
    isConfigured: (env) => Boolean(env.LINEAR_CLIENT_ID && env.LINEAR_CLIENT_SECRET),
    sync: { ...dailySync, supportsTargetedSync: false, webhookPayloadIsComplete: true },
    workTracker: true,
  },
  google_drive: {
    ...defaults,
    label: 'Google Drive',
    description:
      'Selected Drive folders and files become cited timeline events after a quiet editing window. Timeline keeps the latest extracted text to detect changes, then deletes it on disconnect or file removal.',
    logo: '/connectors/google-drive.svg',
    applicationKey: (env) => configured(env.GOOGLE_CLIENT_ID),
    isConfigured: (env) => Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET),
    sync: dailySync,
    teamHistory: false,
  },
  monday: {
    ...defaults,
    label: 'Monday.com',
    description:
      'Native workspace sync: boards, records, subitems, updates, column activity, and WorkDocs become cited events.',
    logo: '/connectors/monday.svg',
    applicationKey: (env) => configured(env.MONDAY_CLIENT_ID),
    isConfigured: (env) => Boolean(env.MONDAY_CLIENT_ID && env.MONDAY_CLIENT_SECRET),
    sync: {
      ...dailySync,
      budgetScopes: ['requests', 'daily', 'minute', 'complexity', 'concurrency'],
    },
    documentHarvest: true,
    workTracker: true,
  },
  slack: {
    ...defaults,
    label: 'Slack',
    description:
      'Native workspace sync: selected channels, threads, files, reactions, and edits become cited events.',
    logo: '/connectors/slack.svg',
    applicationKey: (env) => configured(env.SLACK_CLIENT_ID),
    isConfigured: (env) => Boolean(env.SLACK_CLIENT_ID && env.SLACK_CLIENT_SECRET),
    sync: {
      ...dailySync,
      budgetScopes: ['requests', 'web_api'],
      supportsTargetedSync: false,
      webhookPayloadIsComplete: true,
    },
  },
  sentry: {
    ...defaults,
    label: 'Sentry',
    description:
      'Native issue sync: issue updates, resolved issues, and releases become cited events and incident evidence.',
    logo: '/connectors/sentry.svg',
    applicationKey: (env) => configured(env.SENTRY_INTEGRATION_CLIENT_ID),
    isConfigured: (env) =>
      Boolean(env.SENTRY_INTEGRATION_CLIENT_ID && env.SENTRY_INTEGRATION_CLIENT_SECRET),
    sync: dailySync,
    softwareProject: true,
    workTracker: true,
  },
  notion: {
    ...defaults,
    label: 'Notion',
    description:
      'Capture selected Notion pages and database entries for cited answers and project updates.',
    logo: '/connectors/notion.svg',
    applicationKey: (env) => configured(env.NOTION_CLIENT_ID),
    isConfigured: (env) =>
      Boolean(
        env.NOTION_CLIENT_ID && env.NOTION_CLIENT_SECRET && env.NOTION_WEBHOOK_VERIFICATION_TOKEN,
      ),
    sync: dailySync,
  },
  hubspot: {
    ...defaults,
    label: 'HubSpot',
    description: 'Capture deals, associated companies, and stage changes from selected pipelines.',
    logo: '/connectors/hubspot.svg',
    applicationKey: (env) => configured(env.HUBSPOT_CLIENT_ID),
    isConfigured: (env) => Boolean(env.HUBSPOT_CLIENT_ID && env.HUBSPOT_CLIENT_SECRET),
    sync: { ...dailySync, reconciliationIntervalMs: 6 * HOUR_MS, supportsTargetedSync: false },
  },
} as const satisfies Record<NativeProviderId, NativeProviderDescriptor>;

type Descriptors = typeof NATIVE_PROVIDER_DESCRIPTORS;
type SoftwareProjectProvider = {
  [K in NativeProviderId]: Descriptors[K]['softwareProject'] extends true ? K : never;
}[NativeProviderId];

function configured(value: string | undefined): string | undefined {
  const trimmed = value?.trim() ?? '';
  return trimmed.length > 0 ? trimmed : undefined;
}

function descriptorFor(provider: string): NativeProviderDescriptor | undefined {
  return isNativeProviderId(provider) ? NATIVE_PROVIDER_DESCRIPTORS[provider] : undefined;
}

export function providerSyncPolicy(provider: NativeProviderId): ProviderSyncPolicy {
  return NATIVE_PROVIDER_DESCRIPTORS[provider].sync;
}

/** Budget key for the provider application, falling back to the provider id when unset. */
export function providerApplicationKey(provider: NativeProviderId, env: Env): string {
  return NATIVE_PROVIDER_DESCRIPTORS[provider].applicationKey(env) ?? provider;
}

export function usesApiKeyAuthentication(provider: string): boolean {
  return descriptorFor(provider)?.authentication === 'api_key';
}

export function supportsTeamHistory(provider: string): boolean {
  return descriptorFor(provider)?.teamHistory ?? false;
}

export function isSoftwareProjectProvider(provider: string): provider is SoftwareProjectProvider {
  return descriptorFor(provider)?.softwareProject ?? false;
}

export function harvestsProviderDocuments(provider: string): boolean {
  return descriptorFor(provider)?.documentHarvest ?? false;
}

export function isWorkTrackerProvider(provider: string): boolean {
  return descriptorFor(provider)?.workTracker ?? false;
}
