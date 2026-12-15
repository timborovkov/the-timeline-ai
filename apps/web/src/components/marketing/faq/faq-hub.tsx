import Link from 'next/link';

import styles from '@/components/marketing/editorial/editorial.module.css';
import { FAQ_GROUPS, FAQ_HUB } from '@/components/marketing/faq/content';
import kit from '@/components/marketing/kit/kit.module.css';
import { ArrowLink, PageHero, PublicSection } from '@/components/marketing/kit/page-hero';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { PublicShell } from '@/components/public-shell';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

const faqDocument = PUBLIC_DOCUMENT_REGISTRY.require(FAQ_HUB.route);

export function FaqHubPage() {
  return (
    <PublicShell footerLabel="Questions" currentSection="faq">
      <StructuredDataScript data={buildPublicStructuredData(faqDocument, getSiteUrl())} />
      <main id="main" tabIndex={-1} data-faq-hub>
        <article>
          <PageHero
            kicker="FAQ"
            title={FAQ_HUB.title}
            lede={FAQ_HUB.summary}
            actions={
              <nav aria-label="Question topics">
                <ul className={styles.faqJump}>
                  {FAQ_GROUPS.map((group, index) => (
                    <li key={group.href}>
                      <a href={`#faq-group-${index}`}>{group.heading}</a>
                    </li>
                  ))}
                </ul>
              </nav>
            }
          />
          {FAQ_GROUPS.map((group, index) => (
            <PublicSection
              key={group.href}
              tint={index % 2 === 1}
              aria-labelledby={`faq-group-${index}`}
            >
              <div className={styles.faqGroup}>
                <div className={styles.faqGroupHead}>
                  <h2 id={`faq-group-${index}`} className={styles.faqGroupTitle}>
                    {group.heading}
                  </h2>
                  <span className={styles.faqCount}>{group.entries.length} questions</span>
                  <ArrowLink href={group.href}>Open {group.heading}</ArrowLink>
                </div>
                <div className={cn(kit.panel, styles.disclosures, styles.disclosuresWide)}>
                  {group.entries.map((entry) => (
                    <details key={entry.question} className={styles.disclosure}>
                      <summary>
                        {entry.question}
                        <span aria-hidden="true" className={styles.disclosureMark} />
                      </summary>
                      <div className={styles.disclosureBody}>
                        <p>{entry.answer}</p>
                        {'more' in entry ? (
                          <Link href={entry.more.href} className={styles.inlineLink}>
                            {entry.more.label}
                          </Link>
                        ) : null}
                      </div>
                    </details>
                  ))}
                </div>
              </div>
            </PublicSection>
          ))}
          <MarketingCtaBand
            title="Still deciding? Try one real question."
            body="Connect one source, ask what changed and open the sources behind the answer."
          />
        </article>
      </main>
    </PublicShell>
  );
}
