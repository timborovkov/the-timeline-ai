import { ArrowDown, Check, Link2 } from 'lucide-react';

import type { UseCaseContent } from '@/components/marketing/use-cases/content';
import styles from '@/components/marketing/use-cases/use-case-preview.module.css';

const previews = {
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
      ['Slack · #acme-rollout', 'Keep it until backfill validation passes.'],
      ['Meeting · Launch review', 'backfill is still blocking launch.'],
      ['Document · Checklist', 'Priya owns the review.'],
    ],
  },
  'customer-context': {
    title: 'A customer, in context.',
    label: 'People, commitments and open questions.',
    rows: [
      ['Customer email', 'Field-mapping confirmation delayed'],
      ['Team decision', 'Keep the CSV fallback'],
      ['Linked task', 'Pilot-export validation blocked'],
      ['Before the call', 'Confirm the new date with Elena'],
    ],
  },
  'task-board': {
    title: 'Migration checklist',
    label: 'A conversation becomes a proposed task.',
    rows: [
      ['Owner', 'Priya Shah'],
      ['Planned review', 'The 14th'],
      ['Source', 'Slack · #acme-rollout'],
    ],
  },
  'onboarding-and-repeat-questions': {
    title: 'The handoff starts here.',
    label: 'Acme rollout · A new owner joins.',
    rows: [
      ['Current state', 'Implementation merged; backfill validation open.'],
      ['Decision', 'Keep the old importer until validation passes.'],
      ['Next owner', 'Priya owns the migration checklist.'],
      ['Sources', 'Decision thread, review meeting and linked change.'],
    ],
  },
} as const;

export function UseCasePreview({ useCase }: { useCase: UseCaseContent }) {
  const preview = previews[useCase.slug];
  return (
    <figure className={styles.preview} data-preview-kind={useCase.slug}>
      <h2>{preview.title}</h2>
      <div className={styles.heading}>
        <span className={styles.mark} aria-hidden="true">
          <Link2 size={20} />
        </span>
        <p>{preview.label}</p>
      </div>
      {useCase.slug === 'task-board' ? (
        <blockquote>“Priya will own the migration checklist. Review on the 14th.”</blockquote>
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
        {useCase.slug === 'task-board' || useCase.slug === 'customer-context' ? (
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
