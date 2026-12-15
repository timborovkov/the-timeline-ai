import { ArrowRight, LifeBuoy, ShieldCheck } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';

import { HelpGuideDirectory } from '@/components/help/help-guide-directory';
import styles from '@/components/help/help.module.css';
import kit from '@/components/marketing/kit/kit.module.css';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { SupportMailto } from '@/components/support-email-provider';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import {
  GITHUB_BUG_REPORT_URL,
  GITHUB_CONTRIBUTING_URL,
  GITHUB_SECURITY_URL,
} from '@/lib/support-links';
import { cn } from '@/lib/utils';

const helpDocument = PUBLIC_DOCUMENT_REGISTRY.require('/help');

export const metadata: Metadata = metadataForPublicDocument(helpDocument);

export default function HelpIndexPage() {
  return (
    <article className={styles.overview}>
      <StructuredDataScript data={buildPublicStructuredData(helpDocument, getSiteUrl())} />
      <div>
        <header className={styles.overviewHero}>
          <p className={kit.kicker}>Help center</p>
          <h1 className={cn(kit.heroTitle, styles.title)}>
            Find the guide for the work in front of you.
          </h1>
          <p className={kit.heroLede}>
            Set up a first source, recover a decision, or connect your agent to shared work memory.
            No account is needed to read.
          </p>
        </header>
        <HelpGuideDirectory />
      </div>

      <div className={styles.footPanels}>
        <section className={cn(kit.panel, styles.footPanel)} aria-labelledby="help-trust-title">
          <span className={kit.cardIcon}>
            <ShieldCheck aria-hidden="true" className="size-[1.125rem]" />
          </span>
          <h2 id="help-trust-title" className={kit.cardTitle}>
            Security and data privacy
          </h2>
          <p className={kit.cardBody}>
            Review AI training and retention, infrastructure, permissions, meeting media, analytics,
            human access, processors, and current assurance status.
          </p>
          <div className={styles.footLinks}>
            <Link href="/trust" className={styles.footLink}>
              Read the Trust page
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
          </div>
        </section>

        <section className={cn(kit.panel, styles.footPanel)} aria-labelledby="help-support-title">
          <span className={kit.cardIcon}>
            <LifeBuoy aria-hidden="true" className="size-[1.125rem]" />
          </span>
          <h2 id="help-support-title" className={kit.cardTitle}>
            Get help or contribute
          </h2>
          <p className={kit.cardBody}>
            Send account details privately. Use GitHub only for non-sensitive, reproducible bugs and
            proposed contributions.
          </p>
          <div className={styles.footLinks}>
            <Link className={styles.footLink} href="/help/support">
              Contact support
            </Link>
            <SupportMailto className={styles.footLink} prefix="Email " />
            <a
              className={styles.footLink}
              href={GITHUB_BUG_REPORT_URL}
              target="_blank"
              rel="noreferrer"
            >
              Report a bug
            </a>
            <a
              className={styles.footLink}
              href={GITHUB_SECURITY_URL}
              target="_blank"
              rel="noreferrer"
            >
              Security
            </a>
            <a
              className={styles.footLink}
              href={GITHUB_CONTRIBUTING_URL}
              target="_blank"
              rel="noreferrer"
            >
              Contribute
            </a>
          </div>
        </section>
      </div>
    </article>
  );
}
