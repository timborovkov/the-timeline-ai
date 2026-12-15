import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import {
  COMPARE_HUB,
  COMPARE_PAGES,
  type ComparePageContent,
} from '@/components/marketing/compare/content';
import { EditorialBreadcrumb } from '@/components/marketing/editorial/editorial-breadcrumb';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { EditorialMoreLink } from '@/components/marketing/editorial-more-link';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

const reviewDateFormat = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'long',
  timeZone: 'UTC',
});

function ReviewDate({ date }: { date: string }) {
  return <time dateTime={date}>{reviewDateFormat.format(new Date(date))}</time>;
}

export function ComparePage({ page }: { page: ComparePageContent }) {
  const related = COMPARE_PAGES.filter(
    (candidate) =>
      candidate.slug !== page.slug && ['GBrain', 'Granola', 'Geekbot'].includes(candidate.name),
  ).slice(0, 2);

  return (
    <main id="main" tabIndex={-1} data-compare-route={page.route}>
      <StructuredDataScript
        data={buildPublicStructuredData(PUBLIC_DOCUMENT_REGISTRY.require(page.route), getSiteUrl())}
      />
      <article>
        <header className={kit.hero}>
          <MarketingContainer>
            <EditorialBreadcrumb
              items={[
                { href: '/', label: 'The Timeline' },
                { href: COMPARE_HUB.route, label: 'Compare' },
                { label: page.navLabel },
              ]}
            />
            <div className={kit.heroSolo}>
              <h1 className={cn(kit.heroTitle, styles.articleTitle)}>{page.title}</h1>
              <p className={kit.heroLede}>{page.summary}</p>
              <p className={styles.heroMeta}>
                Last reviewed <ReviewDate date={page.dates.reviewed} />
              </p>
            </div>
          </MarketingContainer>
        </header>

        <PublicSection rule={false} aria-label="Comparison" className={styles.leadFigure}>
          <div className={cn(styles.comparison, styles.compareTable)}>
            <table>
              <caption className="sr-only">
                {page.name} and The Timeline compared by workflow
              </caption>
              <thead>
                <tr>
                  <th scope="col">Your workflow</th>
                  <th scope="col">{page.name}</th>
                  <th scope="col" className={styles.comparisonChoice}>
                    The Timeline
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.dimensions.map((row) => (
                  <tr key={row.label}>
                    <th scope="row">{row.label}</th>
                    <td data-label={page.name}>{row.competitor}</td>
                    <td data-label="The Timeline" className={styles.comparisonChoice}>
                      {row.timeline}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className={cn(kit.panel, styles.disclosures, styles.sourcesDisclosure)}>
            <details className={styles.disclosure}>
              <summary>
                Sources and review dates
                <span aria-hidden="true" className={styles.disclosureMark} />
              </summary>
              <div className={styles.disclosureBody}>
                <ul className={styles.sourceFacts}>
                  {page.facts.map((fact) => (
                    <li key={fact.claim}>
                      {fact.claim}{' '}
                      <a href={fact.source.href} rel="noreferrer">
                        {fact.source.label}
                      </a>{' '}
                      (checked <ReviewDate date={fact.reviewedOn ?? page.factsReviewedOn} />
                      ).
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          </div>
        </PublicSection>

        <PublicSection tint aria-label="Which one fits">
          <div className={styles.fitGrid}>
            <section className={cn(kit.panel, styles.fitPanel)} data-fit="timeline">
              <h2 className={styles.fitTitle}>When The Timeline fits</h2>
              <p className={styles.fitBody}>{page.timelineSide}</p>
              <EditorialMoreLink more={page.more} />
            </section>
            <section className={cn(kit.panel, styles.fitPanel)} data-fit="competitor">
              <h2 className={styles.fitTitle}>When {page.name} fits</h2>
              <p className={styles.fitBody}>
                {page.whenCompetitorBetter}{' '}
                <a href={page.competitorUrl} className={styles.inlineLink} rel="noreferrer">
                  Read {page.name}'s site
                </a>
                .
              </p>
            </section>
          </div>
        </PublicSection>

        <PublicSection aria-labelledby="related-comparisons-title">
          <SectionHeading id="related-comparisons-title" title="Related comparisons" />
          <div className={styles.relatedCards}>
            {related.map((item) => (
              <Link key={item.route} href={item.route} className={cn(kit.card, styles.relatedCard)}>
                <h3 className={kit.cardTitle}>{item.navLabel}</h3>
                <p className={kit.cardBody}>{item.summary}</p>
                <span className={kit.cardMore}>
                  Read the comparison
                  <ArrowRight aria-hidden="true" size={15} />
                </span>
              </Link>
            ))}
          </div>
          <nav aria-label="Comparison resources" className={styles.resourceLinks}>
            <Link href={COMPARE_HUB.route}>All comparisons</Link>
            <Link href="/#memory">How Timeline differs from search</Link>
            <Link href="/#connectors">How it differs from direct connectors</Link>
          </nav>
        </PublicSection>

        <MarketingCtaBand
          title="Try it with a real project."
          body="Connect a source, ask what changed, and inspect the answer with your team."
        />
      </article>
    </main>
  );
}
