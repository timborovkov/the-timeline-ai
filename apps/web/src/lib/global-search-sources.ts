import { EVENT_SOURCES } from '@timeline/db/contracts/event-sources';
import { EVENT_SOURCE_LABELS } from '@timeline/shared/integrations/provider-labels';

export const GLOBAL_SEARCH_SOURCE_VALUES = EVENT_SOURCES;

type GlobalSearchSource = (typeof GLOBAL_SEARCH_SOURCE_VALUES)[number];

const SOURCE_ORDER = [
  'web',
  'telegram',
  'slack',
  'email',
  'document',
  'meeting',
  'integration',
  'ingest_webhook',
  'calendar',
  'system',
] as const satisfies readonly GlobalSearchSource[];

export const GLOBAL_SEARCH_SOURCE_OPTIONS = SOURCE_ORDER.map((value) => ({
  value,
  // One stored source holds both, so the filter names both.
  label: value === 'ingest_webhook' ? 'Agents and webhooks' : EVENT_SOURCE_LABELS[value],
}));
