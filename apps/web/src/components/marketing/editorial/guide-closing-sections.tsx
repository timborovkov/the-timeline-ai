import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import {
  findEditorialGuideByRoute,
  HOW_IT_WORKS_ROUTE,
  GUIDES_ROUTE,
} from '@/components/marketing/editorial/content';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { GuideSourceLogos } from '@/components/marketing/editorial/guide-sources';
import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
import { EditorialMoreLink } from '@/components/marketing/editorial-more-link';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection } from '@/components/marketing/kit/page-hero';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { cn } from '@/lib/utils';

export function GuideClosingSections({ guide }: { guide: EditorialGuide }) {
  return (
    <>
      {guide.limitations.length > 0 ? (
        <PublicSection>
          <EditorialSectionHeading title="Limits" />
          <ul className={cn(kit.panel, styles.limits)}>
            {guide.limitations.map((limitation) => (
              <li key={limitation}>
                <span>{limitation}</span>
              </li>
            ))}
          </ul>
        </PublicSection>
      ) : null}

      <PublicSection tint>
        <EditorialSectionHeading title="Common follow-up questions" />
        <div className={cn(kit.panel, styles.disclosures)}>
          {guide.faqs.map((faq) => (
            <details key={faq.question} className={styles.disclosure}>
              <summary>
                {faq.question}
                <span aria-hidden="true" className={styles.disclosureMark} />
              </summary>
              <div className={styles.disclosureBody}>
                <p>{faq.answer}</p>
                <EditorialMoreLink more={faq.more} />
              </div>
            </details>
          ))}
        </div>
      </PublicSection>

      <PublicSection>
        <EditorialSectionHeading title="Related walkthroughs" />
        <div className={styles.relatedCards}>
          {guide.relatedRoutes.map((route) => {
            const related = findEditorialGuideByRoute(route);
            return (
              <Link
                key={related.route}
                href={related.route}
                className={cn(kit.card, styles.relatedCard)}
              >
                <GuideSourceLogos sources={related.nativeConnectors} />
                <h3 className={kit.cardTitle}>{related.title}</h3>
                <span className={kit.cardMore}>
                  Read walkthrough
                  <ArrowRight aria-hidden="true" size={15} />
                </span>
              </Link>
            );
          })}
        </div>
        <nav aria-label="Guide resources" className={styles.resourceLinks}>
          <Link href={GUIDES_ROUTE}>Browse all guides</Link>
          <Link href="/help">Setup and help</Link>
          <Link href="/trust">Trust and data privacy</Link>
          <Link href={HOW_IT_WORKS_ROUTE}>How it works</Link>
        </nav>
      </PublicSection>

      <MarketingCtaBand
        title={guide.cta.title}
        body={guide.cta.body}
        sourceIntent={guide.ctaSourceIntent}
      />
    </>
  );
}
