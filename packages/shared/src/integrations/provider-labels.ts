import type { EventSource } from '@timeline/db/contracts/event-sources';
import {
  isNativeProviderId,
  NATIVE_PROVIDER_IDS,
  type NativeProviderId,
} from '@timeline/db/integration-providers';

import { NATIVE_PROVIDER_DESCRIPTORS } from '#src/integrations/provider-descriptors.js';

export const NATIVE_PROVIDER_LABELS = Object.fromEntries(
  NATIVE_PROVIDER_IDS.map((id) => [id, NATIVE_PROVIDER_DESCRIPTORS[id].label]),
) as Record<NativeProviderId, string>;

export function nativeProviderLabel(provider: string): string {
  return isNativeProviderId(provider) ? NATIVE_PROVIDER_LABELS[provider] : provider;
}

/** Neutral names for raw event sources. Surfaces override only where their wording differs. */
export const EVENT_SOURCE_LABELS: Record<EventSource, string> = {
  web: 'Web',
  telegram: 'Telegram',
  email: 'Email',
  system: 'System',
  document: 'Document',
  meeting: 'Meeting',
  integration: 'Integration',
  ingest_webhook: 'Ingest webhook',
  calendar: 'Calendar',
  slack: 'Slack',
};

/** Providers recognised in provenance metadata that have no native adapter. */
export const EXTERNAL_PROVIDER_LABELS = {
  asana: 'Asana',
  attio: 'Attio',
  basecamp: 'Basecamp',
  bitbucket: 'Bitbucket',
  close: 'Close',
  confluence: 'Confluence',
  datadog: 'Datadog',
  discord: 'Discord',
  figma: 'Figma',
  gitlab: 'GitLab',
  gmail: 'Gmail',
  google_calendar: 'Google Calendar',
  google_meet: 'Google Meet',
  intercom: 'Intercom',
  jira: 'Jira',
  microsoft_teams: 'Microsoft Teams',
  pipedrive: 'Pipedrive',
  recall: 'Recall.ai',
  salesforce: 'Salesforce',
  stripe: 'Stripe',
  trello: 'Trello',
  zendesk: 'Zendesk',
  zoom: 'Zoom',
} as const satisfies Record<string, string>;
