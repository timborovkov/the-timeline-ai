import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import {
  COMPARE_HUB,
  COMPARE_HUB_ROUTE,
  COMPARE_PAGES,
} from '@/components/marketing/compare/content';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import heading from '@/components/marketing/public-heading.module.css';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

const hubDocument = PUBLIC_DOCUMENT_REGISTRY.require(COMPARE_HUB_ROUTE);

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
          title="Shared context, meetings and updates"
          intro="Start with the workflow you are choosing. Each comparison includes dated first-party references."
        />
        <div className="mt-10 grid gap-px bg-border sm:grid-cols-2 sm:[&>:last-child:nth-child(odd)]:col-span-2">
          {COMPARE_PAGES.filter((page) => !['Day AI', 'Folk', 'Glean'].includes(page.name))
            .sort(
              (a, b) =>
                ['GBrain', 'Granola', 'Geekbot', 'Suda', 'MemoryCrow', 'Achiral'].indexOf(a.name) -
                ['GBrain', 'Granola', 'Geekbot', 'Suda', 'MemoryCrow', 'Achiral'].indexOf(b.name),
            )
            .map((page) => (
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
        <details className="mt-10 text-sm leading-7">
          <summary className="cursor-pointer py-2 font-medium focus-visible:outline-2">
            Sales tools and enterprise search
          </summary>
          <p className="mt-3 text-fg-muted">
            These tools serve different primary jobs. Use these short comparisons if they are
            already part of your evaluation.
          </p>
          <ul className="mt-3 grid gap-6 sm:grid-cols-3">
            {COMPARE_PAGES.filter((page) => ['Day AI', 'Folk', 'Glean'].includes(page.name)).map(
              (page) => (
                <li key={page.route}>
                  <Link href={page.route} className="underline underline-offset-4">
                    {page.navLabel}
                  </Link>
                  <p className="mt-2 text-fg-muted">{page.summary}</p>
                </li>
              ),
            )}
          </ul>
        </details>
        <p className="mt-10 max-w-2xl text-sm leading-7 text-fg-muted">
          How existing tools plug into The Timeline lives on{' '}
          <Link
            href="/integrations"
            className="rounded-sm font-medium text-fg underline decoration-border-strong underline-offset-4 outline-none hover:decoration-fg focus-visible:ring-2 focus-visible:ring-ring"
          >
            Integrations
          </Link>
          , with setup guidance and availability limits for implemented connections.
        </p>
      </section>

      <MarketingCtaBand
        title="Start with a real project."
        body="Connect a relevant source and ask what changed."
      />
    </main>
  );
}
