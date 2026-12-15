import { ArrowRight, Plug, Search } from 'lucide-react';
import Link from 'next/link';

import {
  COMPARE_HUB,
  COMPARE_HUB_ROUTE,
  COMPARE_PAGES,
} from '@/components/marketing/compare/content';
import styles from '@/components/marketing/editorial/editorial.module.css';
import kit from '@/components/marketing/kit/kit.module.css';
import { PageHero, PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

const hubDocument = PUBLIC_DOCUMENT_REGISTRY.require(COMPARE_HUB_ROUTE);

const LEAD_ORDER = ['GBrain', 'Granola', 'Geekbot', 'Suda', 'MemoryCrow', 'Achiral'];
const ADJACENT = ['Day AI', 'Folk', 'Glean'];

/* The two questions most visitors bring; each is answered on the homepage. */
const FIRST_QUESTIONS = [
  {
    href: '/#memory',
    icon: Search,
    title: 'Isn’t this a company brain?',
    body: 'Search finds what was written and returns the matches. Timeline keeps what was decided, who owns it and what is still open, with the history behind each.',
    more: 'See search beside a record',
  },
  {
    href: '/#connectors',
    icon: Plug,
    title: 'Why not connect Claude to Slack and GitHub?',
    body: 'Connectors give your agent sources to investigate. Timeline maintains the decisions, progress and history it can reuse.',
    more: 'See one question answered both ways',
  },
] as const;

export function CompareHubPage() {
  return (
    <main id="main" tabIndex={-1} data-compare-hub>
      <StructuredDataScript data={buildPublicStructuredData(hubDocument, getSiteUrl())} />
      <PageHero kicker="Compare" title={COMPARE_HUB.title} lede={COMPARE_HUB.summary} />

      <PublicSection aria-labelledby="compare-questions-title">
        <SectionHeading
          id="compare-questions-title"
          title="Two questions to settle first"
          lede="Before comparing products, check how Timeline differs from search and from connecting an agent to your tools directly."
          split
        />
        <ul className={styles.guideCards}>
          {FIRST_QUESTIONS.map((question) => (
            <li key={question.href}>
              <Link href={question.href} className={kit.card}>
                <span className={kit.cardIcon}>
                  <question.icon aria-hidden="true" size={18} />
                </span>
                <h3 className={kit.cardTitle}>{question.title}</h3>
                <p className={kit.cardBody}>{question.body}</p>
                <span className={kit.cardMore}>
                  {question.more} <ArrowRight aria-hidden="true" size={15} />
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </PublicSection>

      <PublicSection tint aria-labelledby="compare-products-title">
        <SectionHeading
          id="compare-products-title"
          title="Shared context, meetings and updates"
          lede="Start with the workflow you are choosing. Each comparison includes dated first-party references."
          split
        />
        <ul className={kit.cards}>
          {COMPARE_PAGES.filter((page) => !ADJACENT.includes(page.name))
            .sort((a, b) => LEAD_ORDER.indexOf(a.name) - LEAD_ORDER.indexOf(b.name))
            .map((page) => (
              <li key={page.route}>
                <Link href={page.route} className={cn(kit.card, styles.relatedCard)}>
                  <h3 className={kit.cardTitle}>{page.navLabel}</h3>
                  <p className={kit.cardBody}>{page.summary}</p>
                  <span className={kit.cardMore}>
                    Read the comparison
                    <ArrowRight aria-hidden="true" size={15} />
                  </span>
                </Link>
              </li>
            ))}
        </ul>
        <div className={cn(kit.panel, styles.disclosures, styles.disclosuresWide, 'mt-4')}>
          <details className={styles.disclosure}>
            <summary>
              Sales tools and enterprise search
              <span aria-hidden="true" className={styles.disclosureMark} />
            </summary>
            <div className={cn(styles.disclosureBody, 'max-w-none')}>
              <p>
                These tools serve different primary jobs. Use these short comparisons if they are
                already part of your evaluation.
              </p>
              <ul className={styles.secondaryList}>
                {COMPARE_PAGES.filter((page) => ADJACENT.includes(page.name)).map((page) => (
                  <li key={page.route}>
                    <Link href={page.route} className={styles.inlineLink}>
                      {page.navLabel}
                    </Link>
                    <p>{page.summary}</p>
                  </li>
                ))}
              </ul>
            </div>
          </details>
        </div>
        <p className={styles.afterNote}>
          How existing tools plug into The Timeline lives on{' '}
          <Link href="/integrations" className={styles.inlineLink}>
            Integrations
          </Link>
          , with setup guidance and availability limits for implemented connections.
        </p>
      </PublicSection>

      <MarketingCtaBand
        title="Start with a real project."
        body="Connect a relevant source and ask what changed."
      />
    </main>
  );
}
