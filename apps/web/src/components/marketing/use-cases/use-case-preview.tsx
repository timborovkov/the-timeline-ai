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
  'audit-and-ops-firms': {
    title: 'Point closed on the export.',
    label: 'A conclusion, its reason and its sources.',
    rows: [
      ['Meeting · Review call', 'Client walks through removed accounts'],
      ['Email · Client', 'Updated access export attached'],
      ['Document · Working notes', 'Export matches the request'],
    ],
  },
  'product-and-engineering': {
    title: 'Pilot export',
    label: 'A conversation proposes a task change.',
    rows: [
      ['Status', 'Blocked on validation'],
      ['Planned date', 'Friday, moved from Thursday'],
      ['Source', 'Customer email'],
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
      {useCase.slug === 'product-and-engineering' ? (
        <blockquote>“Friday works better for us.”</blockquote>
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
        {useCase.slug === 'product-and-engineering' ||
        useCase.slug === 'consultancies-and-agencies' ? (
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
