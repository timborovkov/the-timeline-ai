import type { OBJECT_TYPES } from '@timeline/shared/objects/types';

const LABELS = {
  person: 'People',
  company: 'Companies',
  project: 'Projects',
  topic: 'Topics',
  deal: 'Deals',
  vendor: 'Vendors',
  incident: 'Incidents',
  document: 'Documents',
  decision: 'Decisions',
  hiring_loop: 'Hiring loops',
  task: 'Tasks',
  follow_up: 'Follow-ups',
  other: 'Other',
} satisfies Record<(typeof OBJECT_TYPES)[number], string>;

/** Indexed by untrusted URL and row values, so lookups stay string-keyed. */
export const OBJECT_TYPE_LABELS: Readonly<Record<string, string>> = LABELS;
