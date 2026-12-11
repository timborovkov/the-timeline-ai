import Link from 'next/link';

import {
  COMPARE_HUB,
  COMPARE_PAGES,
  type ComparePageContent,
} from '@/components/marketing/compare/content';
import { EditorialBreadcrumb } from '@/components/marketing/editorial/editorial-breadcrumb';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { EditorialMoreLink } from '@/components/marketing/editorial-more-link';
import heading from '@/components/marketing/public-heading.module.css';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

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
      <EditorialStructuredData
        data={buildPublicStructuredData(PUBLIC_DOCUMENT_REGISTRY.require(page.route), getSiteUrl())}
      />
      <article>
        <header className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <EditorialBreadcrumb
            items={[
              { href: '/', label: 'The Timeline' },
              { href: COMPARE_HUB.route, label: 'Compare' },
              { label: page.navLabel },
            ]}
          />
          <h1 className={styles.guideTitle}>{page.title}</h1>
          <p className="mt-7 max-w-2xl text-lg leading-8 text-fg-muted sm:text-xl">
            {page.summary}
          </p>
          <p className="mt-3 text-sm text-fg-muted">
            Last reviewed <ReviewDate date={page.dates.reviewed} />
          </p>
        </header>

        <section className="mx-auto max-w-6xl px-4 pb-12 sm:px-6" aria-label="Comparison">
          <div className="overflow-x-auto rounded-md border border-border">
            <table className="w-full min-w-[36rem] border-collapse text-left text-sm leading-7">
              <caption className="sr-only">
                {page.name} and The Timeline compared by workflow
              </caption>
              <thead className="bg-surface">
                <tr>
                  <th scope="col" className="p-5">
                    Your workflow
                  </th>
                  <th scope="col" className="p-5">
                    {page.name}
                  </th>
                  <th scope="col" className="p-5">
                    The Timeline
                  </th>
                </tr>
              </thead>
              <tbody>
                {page.dimensions.map((row) => (
                  <tr key={row.label} className="border-t border-border align-top">
                    <th scope="row" className="p-5 font-medium">
                      {row.label}
                    </th>
                    <td className="w-2/5 p-5 text-fg-muted">{row.competitor}</td>
                    <td className="w-2/5 p-5 text-fg-muted">{row.timeline}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <details className="mt-6 text-sm leading-7 text-fg-muted">
            <summary className="cursor-pointer py-2 font-medium text-fg focus-visible:outline-2">
              Sources and review dates
            </summary>
            <ul className="mt-4 grid max-w-3xl gap-4">
              {page.facts.map((fact) => (
                <li key={fact.claim}>
                  {fact.claim}{' '}
                  <a
                    href={fact.source.href}
                    className="underline underline-offset-4"
                    rel="noreferrer"
                  >
                    {fact.source.label}
                  </a>{' '}
                  (checked <ReviewDate date={fact.reviewedOn ?? page.factsReviewedOn} />
                  ).
                </li>
              ))}
            </ul>
          </details>
        </section>

        <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24">
          <div className="grid gap-10 lg:grid-cols-2">
            <div>
              <EditorialSectionHeading title="When The Timeline fits" intro={page.timelineSide} />
              <EditorialMoreLink more={page.more} />
            </div>
            <div>
              <h2 className={`${heading.h2} text-2xl sm:text-3xl lg:text-4xl`}>
                When {page.name} fits
              </h2>
              <p className="mt-4 max-w-[68ch] text-base leading-7 text-fg-muted sm:text-lg">
                {page.whenCompetitorBetter}{' '}
                <a
                  href={page.competitorUrl}
                  className="rounded-sm font-medium text-fg underline decoration-border-strong underline-offset-4 outline-none hover:decoration-fg focus-visible:ring-2 focus-visible:ring-ring"
                  rel="noreferrer"
                >
                  Read {page.name}'s site
                </a>
                .
              </p>
            </div>
          </div>
        </section>

        <section className="border-t border-border">
          <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24">
            <EditorialSectionHeading title="Related comparisons" />
            <div className="mt-10 grid gap-px bg-border sm:grid-cols-2 sm:[&>:last-child:nth-child(odd)]:col-span-2">
              {related.map((item) => (
                <Link
                  key={item.route}
                  href={item.route}
                  className="group bg-bg p-6 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:p-8"
                >
                  <h3 className={`${heading.cardTitle} text-xl`}>{item.navLabel}</h3>
                  <p className="mt-3 text-sm leading-7 text-fg-muted">{item.summary}</p>
                </Link>
              ))}
            </div>
          </div>
        </section>

        <MarketingCtaBand
          title="Try it with a real project."
          body="Connect a source, ask what changed, and inspect the answer with your team."
        />
      </article>
    </main>
  );
}
