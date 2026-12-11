import { ChevronRight } from 'lucide-react';
import Link from 'next/link';

import { START_FREE_HREF } from '@/components/marketing/copy';
import { GUIDES_ROUTE } from '@/components/marketing/editorial/content';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { GuideClosingSections } from '@/components/marketing/editorial/guide-closing-sections';
import { GuideComparison } from '@/components/marketing/editorial/guide-comparison';
import { GuideExampleTable, GuideFieldCards } from '@/components/marketing/editorial/guide-example';
import { GuideMethodSections } from '@/components/marketing/editorial/guide-method-sections';
import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
import { ProvenanceDiagram } from '@/components/marketing/editorial/provenance-diagram';
import { TelegramGroupIllustration } from '@/components/marketing/editorial/telegram-group-illustration';
import { findConnectorByName } from '@/components/marketing/integrations/connector-content';
import { TELEGRAM_PAGE } from '@/components/marketing/integrations/telegram-content';
import { MarketingScreenshotBlock } from '@/components/marketing/product-screenshot';
import { StartFreeLink } from '@/components/marketing/start-free-cta';

function guideSourceHref(connectorName: EditorialGuide['nativeConnectors'][number]): string | null {
  if (connectorName === 'Granola') return '/integrations/granola';
  if (connectorName === 'Telegram') return TELEGRAM_PAGE.route;
  const connector = findConnectorByName(connectorName);
  return connector ? `/integrations/${connector.slug}` : null;
}

export function EditorialGuidePage({ guide }: { guide: EditorialGuide }) {
  const startHref = guide.ctaSourceIntent
    ? `${START_FREE_HREF}?source=${guide.ctaSourceIntent}`
    : START_FREE_HREF;

  return (
    <main id="main" tabIndex={-1}>
      <article>
        <header className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
          <nav aria-label="Breadcrumb" className="mb-9">
            <ol className="flex flex-wrap items-center gap-2 text-sm text-fg-muted">
              <li>
                <Link
                  href="/"
                  className="rounded-sm outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  Home
                </Link>
              </li>
              <li aria-hidden="true">
                <ChevronRight className="size-3.5" />
              </li>
              <li>
                <Link
                  href={GUIDES_ROUTE}
                  className="rounded-sm outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                >
                  Guides
                </Link>
              </li>
              <li aria-hidden="true">
                <ChevronRight className="size-3.5" />
              </li>
              <li aria-current="page" className="text-fg">
                {guide.shortTitle}
              </li>
            </ol>
          </nav>
          <div className="max-w-4xl">
            <div>
              <h1 className={styles.guideTitle}>{guide.title}</h1>
              <p className="mt-7 max-w-2xl text-lg leading-8 text-fg-muted sm:text-xl">
                {guide.summary}
              </p>
              <div className="mt-8 flex flex-wrap gap-2" aria-label="Sources in this walkthrough">
                {guide.nativeConnectors.map((connectorName) => {
                  const href = guideSourceHref(connectorName);
                  return href ? (
                    <Link
                      key={connectorName}
                      href={href}
                      className="inline-flex min-h-10 items-center border border-border bg-surface px-3 font-mono text-[0.65rem] tracking-[0.1em] text-fg-muted uppercase outline-none hover:border-border-strong hover:text-fg focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                    >
                      {connectorName}
                    </Link>
                  ) : null;
                })}
              </div>
              <div className="mt-8">
                <StartFreeLink
                  href={startHref}
                  analyticsCta={
                    guide.ctaSourceIntent ? `start_free_${guide.ctaSourceIntent}` : 'start_free'
                  }
                  className="inline-flex min-h-12 items-center gap-3 rounded-sm bg-signal px-5 font-semibold text-signal-fg outline-none hover:brightness-95 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                />
              </div>
            </div>
          </div>
        </header>

        {guide.fields ? <GuideFieldCards fields={guide.fields} /> : null}
        {guide.exampleTable ? <GuideExampleTable example={guide.exampleTable} /> : null}

        {guide.illustration?.kind === 'telegram-group' ? (
          <TelegramGroupIllustration illustration={guide.illustration} />
        ) : null}

        {!guide.exampleTable && !guide.illustration ? (
          <section aria-label="Worked example" className="mx-auto max-w-6xl px-4 pb-12 sm:px-6">
            <ProvenanceDiagram diagram={guide.diagram} />
          </section>
        ) : null}

        <section className="border-y border-border bg-surface/45">
          <div className="mx-auto max-w-5xl px-4 py-14 sm:px-6 sm:py-16">
            <EditorialSectionHeading title={guide.contextHeading} />
            <div className={`${styles.readingMeasure} mt-6 space-y-5 text-base leading-8`}>
              {guide.context.map((paragraph) => (
                <p key={paragraph}>{paragraph}</p>
              ))}
            </div>
          </div>
        </section>

        {guide.comparison ? <GuideComparison comparison={guide.comparison} /> : null}

        <GuideMethodSections guide={guide} />
        {guide.screenshots && guide.screenshots.length > 0 ? (
          <div className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
            <MarketingScreenshotBlock shots={guide.screenshots} priorityFirst />
          </div>
        ) : null}

        <GuideClosingSections guide={guide} />
      </article>
    </main>
  );
}
