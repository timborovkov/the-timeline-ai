import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import { COMPARE_HUB, COMPARE_PAGES } from '@/components/marketing/compare/content';
import { findCompareHubDocument } from '@/components/marketing/compare/public-documents';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import heading from '@/components/marketing/public-heading.module.css';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { buildPublicStructuredData } from '@/lib/public-site';
import { getSiteUrl } from '@/lib/site-url';

const hubDocument = findCompareHubDocument();

export function CompareHubPage() {
  return (
    <main id="main" tabIndex={-1} data-compare-hub>
      <EditorialStructuredData data={buildPublicStructuredData(hubDocument, getSiteUrl())} />
      <header className="border-b border-border">
        <MarketingContainer className="py-16 sm:py-24 lg:py-28">
          <h1 className={styles.displayTitle}>{COMPARE_HUB.title}</h1>
          <p className="mt-7 max-w-2xl text-lg leading-8 text-fg-muted sm:text-xl">
            {COMPARE_HUB.summary}
          </p>
        </MarketingContainer>
      </header>

      <section className="mx-auto max-w-6xl px-4 py-16 sm:px-6 sm:py-24">
        <EditorialSectionHeading
          title="Head to head"
          intro="Each page cites the competitor's own site and says when that tool is the better pick. Unverified claims are left out."
        />
        <div className="mt-10 grid gap-px bg-border sm:grid-cols-2 sm:[&>:last-child:nth-child(odd)]:col-span-2">
          {COMPARE_PAGES.map((page) => (
            <Link
              key={page.route}
              href={page.route}
              className="group flex flex-col bg-bg p-6 outline-none hover:bg-surface focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:p-8"
            >
              <h2 className={`${heading.cardTitle} text-2xl`}>{page.navLabel}</h2>
              <p className="mt-3 grow text-sm leading-7 text-fg-muted">{page.summary}</p>
              <span className="mt-6 inline-flex items-center gap-2 text-sm font-medium">
                Read the comparison
                <ArrowRight
                  aria-hidden="true"
                  className="size-4 motion-safe:transition-transform motion-safe:group-hover:translate-x-1"
                />
              </span>
            </Link>
          ))}
        </div>
        <p className="mt-10 max-w-2xl text-sm leading-7 text-fg-muted">
          How existing tools plug into The Timeline lives on{' '}
          <Link
            href="/integrations"
            className="rounded-sm font-medium text-fg underline decoration-border-strong underline-offset-4 outline-none hover:decoration-fg focus-visible:ring-2 focus-visible:ring-ring"
          >
            Integrations
          </Link>
          , with native sync and coming-soon tools labelled for what ships today.
        </p>
      </section>

      <MarketingCtaBand
        title="Start with the conversation record."
        body="Link one Slack channel or Telegram group. Keep HubSpot, Jira, Linear or Notion where they are."
      />
    </main>
  );
}
