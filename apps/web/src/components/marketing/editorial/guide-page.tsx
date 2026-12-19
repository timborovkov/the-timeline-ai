import Link from 'next/link';

import { START_FREE_HREF } from '@/components/marketing/copy';
import { GUIDES_ROUTE } from '@/components/marketing/editorial/content';
import { EditorialBreadcrumb } from '@/components/marketing/editorial/editorial-breadcrumb';
import { EditorialSectionHeading } from '@/components/marketing/editorial/editorial-section-heading';
import styles from '@/components/marketing/editorial/editorial.module.css';
import { GuideClosingSections } from '@/components/marketing/editorial/guide-closing-sections';
import { GuideComparison } from '@/components/marketing/editorial/guide-comparison';
import { GuideExampleTable, GuideFieldCards } from '@/components/marketing/editorial/guide-example';
import { GuideMethodSections } from '@/components/marketing/editorial/guide-method-sections';
import { guideSourceLogo } from '@/components/marketing/editorial/guide-source-logo';
import type { EditorialGuide } from '@/components/marketing/editorial/guide-types';
import { ProvenanceDiagram } from '@/components/marketing/editorial/provenance-diagram';
import { TelegramGroupIllustration } from '@/components/marketing/editorial/telegram-group-illustration';
import { findConnectorByName } from '@/components/marketing/integrations/connector-content';
import { TELEGRAM_PAGE } from '@/components/marketing/integrations/telegram-content';
import { MemoryVsSearch } from '@/components/marketing/kit/explainers';
import kit from '@/components/marketing/kit/kit.module.css';
import { ArrowLink, PublicSection } from '@/components/marketing/kit/page-hero';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingScreenshotBlock } from '@/components/marketing/product-screenshot';
import { StartFreeLink } from '@/components/marketing/start-free-cta';
import { ProviderLogo } from '@/components/provider-logo';
import { cn } from '@/lib/utils';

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
        <header className={kit.hero}>
          <MarketingContainer>
            <EditorialBreadcrumb
              items={[
                { href: '/', label: 'Home' },
                { href: GUIDES_ROUTE, label: 'Guides' },
                { label: guide.shortTitle },
              ]}
            />
            <div className={kit.heroSolo}>
              <h1 className={cn(kit.heroTitle, styles.articleTitle)}>{guide.title}</h1>
              <p className={kit.heroLede}>{guide.summary}</p>
              <ul className={styles.sourceLinks} aria-label="Sources in this walkthrough">
                {guide.nativeConnectors.map((connectorName) => {
                  const href = guideSourceHref(connectorName);
                  return href ? (
                    <li key={connectorName}>
                      <Link href={href} className={styles.sourceLink}>
                        <ProviderLogo src={guideSourceLogo(connectorName)} size="xs" />
                        {connectorName}
                      </Link>
                    </li>
                  ) : null;
                })}
              </ul>
              <div className={kit.heroActions}>
                <StartFreeLink
                  href={startHref}
                  analyticsCta={
                    guide.ctaSourceIntent ? `start_free_${guide.ctaSourceIntent}` : 'start_free'
                  }
                  className={kit.button}
                />
                <ArrowLink href={GUIDES_ROUTE}>Browse all guides</ArrowLink>
              </div>
            </div>
          </MarketingContainer>
        </header>

        {guide.fields ? <GuideFieldCards fields={guide.fields} /> : null}
        {guide.exampleTable ? <GuideExampleTable example={guide.exampleTable} /> : null}

        {guide.illustration?.kind === 'telegram-group' ? (
          <TelegramGroupIllustration illustration={guide.illustration} />
        ) : null}

        {!guide.exampleTable && !guide.illustration ? (
          <PublicSection rule={false} aria-label="Worked example" className={styles.leadFigure}>
            <ProvenanceDiagram diagram={guide.diagram} />
          </PublicSection>
        ) : null}

        <PublicSection tint>
          <EditorialSectionHeading title={guide.contextHeading} />
          <div className={styles.prose}>
            {guide.context.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        </PublicSection>

        {guide.figure?.kind === 'memory-vs-search' ? (
          <PublicSection aria-label={guide.figure.heading}>
            <EditorialSectionHeading title={guide.figure.heading} intro={guide.figure.intro} />
            <MemoryVsSearch />
          </PublicSection>
        ) : null}

        {guide.comparison ? <GuideComparison comparison={guide.comparison} /> : null}

        <GuideMethodSections guide={guide} />
        {guide.screenshots && guide.screenshots.length > 0 ? (
          <PublicSection>
            <MarketingScreenshotBlock shots={guide.screenshots} priorityFirst />
          </PublicSection>
        ) : null}

        <GuideClosingSections guide={guide} />
      </article>
    </main>
  );
}
