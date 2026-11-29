import { ChevronRight } from 'lucide-react';
import Link from 'next/link';

import type { EditorialGuide } from '@/components/marketing/editorial/content';
import { GUIDES_ROUTE } from '@/components/marketing/editorial/content';
import { DirectAnswer } from '@/components/marketing/editorial/direct-answer';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { GuideClosingSections } from '@/components/marketing/editorial/guide-closing-sections';
import { GuideMethodSections } from '@/components/marketing/editorial/guide-method-sections';
import { GuideToolkit } from '@/components/marketing/editorial/guide-toolkit';
import { findConnectorByName } from '@/components/marketing/integrations/connector-content';
import { TELEGRAM_PAGE } from '@/components/marketing/integrations/telegram-content';
import { MarketingScreenshotBlock } from '@/components/marketing/product-screenshot';

function guideSourceHref(connectorName: EditorialGuide['nativeConnectors'][number]): string | null {
  if (connectorName === 'Telegram') return TELEGRAM_PAGE.route;
  const connector = findConnectorByName(connectorName);
  return connector ? `/integrations/${connector.slug}` : null;
}

export function EditorialGuidePage({ guide }: { guide: EditorialGuide }) {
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
          <div className={styles.heroGrid}>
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
            </div>
            <DirectAnswer answer={guide.answer} />
          </div>
        </header>

        {guide.screenshots && guide.screenshots.length > 0 ? (
          <div className="mx-auto max-w-6xl px-4 pb-14 sm:px-6 sm:pb-20">
            <MarketingScreenshotBlock shots={guide.screenshots} />
          </div>
        ) : null}

        {guide.toolkit ? <GuideToolkit toolkit={guide.toolkit} /> : null}
        <GuideMethodSections guide={guide} />
        <GuideClosingSections guide={guide} />
      </article>
    </main>
  );
}
