import { ArrowLeft, Plus } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import styles from '@/components/marketing/integrations/integration-detail.module.css';
import kit from '@/components/marketing/kit/kit.module.css';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { cn } from '@/lib/utils';

/** The opening every integration detail page shares. Renders the page heading. */
export function IntegrationHero({
  identity,
  title,
  lede,
  actions,
  note,
  visual,
  nav,
}: {
  identity?: ReactNode;
  title: ReactNode;
  lede: ReactNode;
  actions: ReactNode;
  note?: ReactNode;
  visual: ReactNode;
  nav?: ReactNode;
}) {
  return (
    <header className={cn(kit.hero, styles.hero)}>
      <MarketingContainer>
        <Link href="/integrations" className={styles.back}>
          <ArrowLeft aria-hidden="true" size={15} />
          All integrations
        </Link>
        <div className={kit.heroGrid}>
          <div>
            {identity ? <div className={styles.identity}>{identity}</div> : null}
            <h1 className={kit.heroTitle}>{title}</h1>
            <p className={kit.heroLede}>{lede}</p>
            <div className={kit.heroActions}>{actions}</div>
            {note ? <p className={kit.heroNote}>{note}</p> : null}
          </div>
          <div className={kit.heroVisual}>{visual}</div>
        </div>
        {nav ? (
          <nav aria-label="On this integration page" className={styles.nav}>
            {nav}
          </nav>
        ) : null}
      </MarketingContainer>
    </header>
  );
}

export function IntegrationFaqList({
  items,
}: {
  items: readonly { question: string; answer: ReactNode }[];
}) {
  return (
    <div className={cn(kit.panel, styles.faqList)}>
      {items.map((item) => (
        <details key={item.question}>
          <summary>
            {item.question}
            <Plus aria-hidden="true" size={16} />
          </summary>
          <p>{item.answer}</p>
        </details>
      ))}
    </div>
  );
}
