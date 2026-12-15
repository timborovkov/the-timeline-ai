import { Compass } from 'lucide-react';
import Link from 'next/link';

import styles from '@/components/help/help.module.css';
import kit from '@/components/marketing/kit/kit.module.css';
import { ArrowLink } from '@/components/marketing/kit/page-hero';
import { cn } from '@/lib/utils';

export default function HelpNotFound() {
  return (
    <section className={styles.article}>
      <header className={styles.articleHeader}>
        <p className={kit.kicker}>Help center</p>
        <h1 className={cn(kit.heroTitle, styles.title)}>Guide not found</h1>
        <p className={styles.articleLede}>
          This guide is unavailable or may have moved. Your workspace and support requests are
          unchanged.
        </p>
      </header>
      <div className={cn(kit.panel, styles.footPanel, 'max-w-[44rem]')}>
        <span className={kit.cardIcon}>
          <Compass aria-hidden="true" className="size-[1.125rem]" />
        </span>
        <nav className={kit.heroActions} aria-label="Continue navigating help">
          <Link href="/help" className={kit.button}>
            Browse guides
          </Link>
          <ArrowLink href="/help/support">Get support</ArrowLink>
        </nav>
      </div>
    </section>
  );
}
