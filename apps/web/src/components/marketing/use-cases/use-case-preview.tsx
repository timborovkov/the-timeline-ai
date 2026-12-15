import { ArrowDown, Check, Link2 } from 'lucide-react';

import type { UseCaseContent } from '@/components/marketing/use-cases/content';
import styles from '@/components/marketing/use-cases/use-case-preview.module.css';

const previews = {
  founders: {
    title: 'The pilot, this week.',
    label: 'Written from the call, the thread and the email.',
    rows: [
      ['Pilot call', 'Customer asks for field mapping first'],
      ['Slack', 'Keep the CSV import until mapping is checked'],
      ['Email', 'Review moves to next Tuesday'],
      ['Status', 'On CSV import, mapping open'],
    ],
  },
  'consultancies-and-agencies': {
    title: 'The client project, in context.',
    label: 'Commitments, changes and open questions.',
    rows: [
      ['Client email', 'Field-mapping confirmation delayed'],
      ['Team decision', 'Keep the CSV fallback'],
      ['Linked task', 'Pilot-export validation blocked'],
      ['Before the call', 'Confirm the new date with the client'],
    ],
  },
  'product-and-team-leads': {
    title: 'Pilot export',
    label: 'A conversation proposes a task change.',
    rows: [
      ['Status', 'Blocked on validation'],
      ['Planned date', 'Friday, moved from Thursday'],
      ['Source', 'Customer email'],
    ],
  },
  'team-daily-log': {
    title: 'Your team’s daily update',
    label: 'What changed. What needs attention.',
    rows: [
      ['Merged', 'New importer'],
      ['Decided', 'Keep the old importer until validation passes'],
      ['Blocked', 'backfill validation before launch'],
    ],
  },
  'communication-trail': {
    title: 'Keep the old importer.',
    label: 'A decision, its reason and remaining work.',
    rows: [
      ['Slack · #pilot-rollout', 'Keep it until backfill validation passes.'],
      ['Meeting · Launch review', 'backfill is still blocking launch.'],
      ['Document · Checklist', 'The release owner runs the review.'],
    ],
  },
  'customer-context': {
    title: 'A customer, in context.',
    label: 'People, commitments and open questions.',
    rows: [
      ['Customer email', 'Field-mapping confirmation delayed'],
      ['Team decision', 'Keep the CSV fallback'],
      ['Linked task', 'Pilot-export validation blocked'],
      ['Before the call', 'Confirm the new date with the customer'],
    ],
  },
  'task-board': {
    title: 'Migration checklist',
    label: 'A conversation becomes a proposed task.',
    rows: [
      ['Owner', 'Release owner'],
      ['Planned review', 'The 14th'],
      ['Source', 'Slack · #pilot-rollout'],
    ],
  },
  'onboarding-and-repeat-questions': {
    title: 'The handoff starts here.',
    label: 'Pilot rollout · A new owner joins.',
    rows: [
      ['Current state', 'Implementation merged; backfill validation open.'],
      ['Decision', 'Keep the old importer until validation passes.'],
      ['Next owner', 'The release owner has the migration checklist.'],
      ['Sources', 'Decision thread, review meeting and linked change.'],
    ],
  },
} as const;

export function UseCasePreview({ useCase }: { useCase: UseCaseContent }) {
  const preview = previews[useCase.slug];
  return (
    <figure className={styles.preview} data-preview-kind={useCase.slug}>
      <div className={styles.head}>
        <p className={styles.title}>{preview.title}</p>
        <p className={styles.label}>
          <Link2 size={16} aria-hidden="true" />
          {preview.label}
        </p>
      </div>
      {useCase.slug === 'task-board' ? (
        <blockquote>
          “The release owner takes the migration checklist. Review on the 14th.”
        </blockquote>
      ) : null}
      <dl className={styles.rows}>
        {preview.rows.map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      <div className={styles.foot}>
        {useCase.slug === 'consultancies-and-agencies' ||
        useCase.slug === 'product-and-team-leads' ||
        useCase.slug === 'task-board' ||
        useCase.slug === 'customer-context' ? (
          <>
            <ArrowDown size={16} aria-hidden="true" /> Review suggested changes with their sources
          </>
        ) : (
          <>
            <Check size={16} aria-hidden="true" /> Sources stay attached
          </>
        )}
      </div>
      <figcaption>Illustrative example · {useCase.navLabel}</figcaption>
    </figure>
  );
}
