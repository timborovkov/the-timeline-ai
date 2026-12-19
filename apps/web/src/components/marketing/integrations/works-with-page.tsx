import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import { Logo } from '@/components/brand/logo';
import { findConnector } from '@/components/marketing/integrations/connector-content';
import styles from '@/components/marketing/integrations/integration-detail.module.css';
import { IntegrationHero } from '@/components/marketing/integrations/integration-page-parts';
import {
  findWorksWithTool,
  worksWithStatusHeadings,
  type WorksWithTool,
} from '@/components/marketing/integrations/works-with-content';
import {
  WorksWithGuidance,
  WorksWithSetup,
} from '@/components/marketing/integrations/works-with-sections';
import kit from '@/components/marketing/kit/kit.module.css';
import { PublicSection, SectionHeading } from '@/components/marketing/kit/page-hero';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { ProviderLogo } from '@/components/provider-logo';
import { PublicShell } from '@/components/public-shell';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import { cn } from '@/lib/utils';

// Works-with pages list these neighbours, native connector pages included.
const STACK_SLUGS = ['linear', 'notion', 'hubspot', 'granola'] as const;

function stackEntry(slug: (typeof STACK_SLUGS)[number]) {
  const tool = findWorksWithTool(slug);
  if (tool) return tool;
  const connector = findConnector(slug);
  if (!connector) throw new Error(`Unknown integration in the works-with stack: ${slug}`);
  return {
    route: `/integrations/${connector.slug}`,
    logo: connector.logo,
    name: connector.name,
    statusLabel: 'Native sync',
  };
}

export function WorksWithPage({ tool }: { tool: WorksWithTool }) {
  const related = STACK_SLUGS.filter((slug) => slug !== tool.slug).map(stackEntry);
  const action = { href: `/app/connections/sources#${tool.slug}`, label: `Connect ${tool.name}` };
  const headings = worksWithStatusHeadings(tool);
  return (
    <PublicShell footerLabel={`${tool.name} and The Timeline`} currentSection="integrations">
      <StructuredDataScript
        data={buildPublicStructuredData(PUBLIC_DOCUMENT_REGISTRY.require(tool.route), getSiteUrl())}
      />
      <main id="main" tabIndex={-1} data-works-with-route={tool.route} className={styles.page}>
        <article>
          <IntegrationHero
            identity={
              <>
                <ProviderLogo src={tool.logo} size="md" />
                <span>
                  {tool.name} · {tool.statusLabel}
                </span>
              </>
            }
            title={tool.title}
            lede={tool.summary}
            actions={
              <Link href={action.href} className={kit.button}>
                {action.label}
                <ArrowRight size={16} aria-hidden="true" />
              </Link>
            }
            visual={
              <div className={cn(kit.panel, kit.panelRaised, styles.status)}>
                <div>
                  <h2>
                    <Logo ariaHidden className="size-4" />
                    {headings.today}
                  </h2>
                  <p>{tool.today}</p>
                </div>
                <div>
                  <h2>
                    <ProviderLogo src={tool.logo} size="xs" />
                    {headings.later}
                  </h2>
                  <p>{tool.later}</p>
                </div>
              </div>
            }
            nav={
              tool.setupSections?.length
                ? tool.setupSections.map((section) => (
                    <a key={section.id} href={`#${section.id}`}>
                      {section.title}
                    </a>
                  ))
                : undefined
            }
          />
          <PublicSection aria-labelledby="how-it-plugs-in">
            <div className={styles.split}>
              <h2 id="how-it-plugs-in" className={styles.splitTitle}>
                Where {tool.name} fits.
              </h2>
              <div className={styles.prose}>
                <p>{tool.howItPlugsIn}</p>
              </div>
            </div>
          </PublicSection>
          <WorksWithGuidance name={tool.name} guidance={tool} />
          <WorksWithSetup tool={tool} />
          <PublicSection aria-labelledby="related-tools" tint>
            <SectionHeading id="related-tools" title="The rest of your stack." />
            <ul className={kit.cards}>
              {related.map((item) => (
                <li key={item.route} className={styles.cardItem}>
                  <Link href={item.route} className={cn(kit.card, styles.relatedCard)}>
                    <ProviderLogo src={item.logo} size="md" />
                    <h3 className={kit.cardTitle}>{item.name}</h3>
                    <span className={kit.cardMore}>
                      {item.statusLabel}
                      <ArrowRight size={16} aria-hidden="true" />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </PublicSection>
          <MarketingCtaBand
            title="Start with the sources you already use."
            body="Build a shared work record around your team’s tools. Open sources and record history, and review changes that need a decision."
          />
        </article>
      </main>
    </PublicShell>
  );
}
