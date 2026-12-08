import { ArrowDown, Check, Link2 } from 'lucide-react';

import type { UseCaseContent } from '@/components/marketing/use-cases/content';
import styles from '@/components/marketing/use-cases/use-case-preview.module.css';

const previews = {
  'work-record': {
    title: 'Acme rollout',
    label: 'One project. The work behind it.',
    rows: [
      ['Mon · Telegram', 'Migration handoff requested'],
      ['Mon · Slack', 'Keep the old importer'],
      ['Tue · Linear', 'Backfill validation remains open'],
      ['Wed · GitHub', 'New importer implementation merged'],
    ],
  },
  'team-daily-log': {
    title: 'Your team’s daily update',
    label: 'What changed. What needs attention.',
    rows: [
      ['Merged', 'New importer implementation merged'],
      ['Decided', 'Keep the old importer'],
      ['Open', 'Backfill validation before launch'],
    ],
  },
  'communication-trail': {
    title: 'Keep the old importer.',
    label: 'A decision, with its reason and remaining work.',
    rows: [
      ['Slack · #acme-rollout', 'Keep it until backfill validation passes.'],
      ['Linear · ENG-241', 'Backfill validation remains open.'],
      ['Document · Checklist', 'Priya owns the validation check.'],
    ],
  },
  crm: {
    title: 'A customer, in context.',
    label: 'People, commitments and open questions.',
    rows: [
      ['Stakeholder', 'Maya Chen · Technical evaluation'],
      ['Interest', 'Two-region expansion option'],
      ['Next commitment', 'Security answers before the review'],
      ['Still unknown', 'Budget authority and purchase timing'],
    ],
  },
  'task-board': {
    title: 'Migration checklist',
    label: 'A conversation becomes a proposed task.',
    rows: [
      ['Owner', 'Priya Shah'],
      ['Due', 'The 14th'],
      ['Source', 'Slack · #acme-rollout'],
    ],
  },
  'onboarding-and-repeat-questions': {
    title: 'The handoff starts here.',
    label: 'Acme rollout · A new owner joins.',
    rows: [
      ['Current state', 'New importer merged; backfill validation open.'],
      ['Decision', 'Keep the old importer until validation passes.'],
      ['Next owner', 'Priya owns backfill validation.'],
      ['Sources', 'Slack decision, Linear task and checklist.'],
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
        {useCase.slug === 'task-board' || useCase.slug === 'crm' ? (
          <>
            <ArrowDown size={16} aria-hidden="true" /> Proposed changes wait for your approval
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
