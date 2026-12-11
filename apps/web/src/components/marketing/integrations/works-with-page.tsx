import { ArrowRight } from 'lucide-react';
import Link from 'next/link';

import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import { findConnector } from '@/components/marketing/integrations/connector-content';
import styles from '@/components/marketing/integrations/integration-detail.module.css';
import {
  findWorksWithTool,
  worksWithStatusHeadings,
  type WorksWithTool,
} from '@/components/marketing/integrations/works-with-content';
import {
  WorksWithGuidance,
  WorksWithSetup,
} from '@/components/marketing/integrations/works-with-sections';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { MarketingCtaBand } from '@/components/marketing/start-free-cta';
import { ProviderLogo } from '@/components/provider-logo';
import { PublicShell } from '@/components/public-shell';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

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
  return (
    <PublicShell footerLabel={`${tool.name} and The Timeline`} currentSection="integrations">
      <EditorialStructuredData
        data={buildPublicStructuredData(PUBLIC_DOCUMENT_REGISTRY.require(tool.route), getSiteUrl())}
      />
      <main id="main" tabIndex={-1} data-works-with-route={tool.route}>
        <article>
          <header>
            <MarketingContainer className={styles.hero}>
              <Link href="/integrations" className={styles.back}>
                All integrations
              </Link>
              <div className={styles.heroGrid}>
                <div>
                  <div className={styles.identity}>
                    <ProviderLogo src={tool.logo} size="md" />
                    <span>
                      {tool.name} · {tool.statusLabel}
                    </span>
                  </div>
                  <h1 className={styles.title}>{tool.title}</h1>
                  <p className={styles.intro}>{tool.summary}</p>
                  <div className={styles.actions}>
                    <Link
                      href={action.href}
                      className="inline-flex min-h-12 items-center gap-3 rounded-sm bg-signal px-5 font-semibold text-signal-fg"
                    >
                      {action.label}
                      <ArrowRight size={16} aria-hidden="true" />
                    </Link>
                  </div>
                </div>
                <div className={styles.preview}>
                  <div className={styles.status}>
                    <div>
                      <h2>{worksWithStatusHeadings(tool).today}</h2>
                      <p>{tool.today}</p>
                    </div>
                    <div>
                      <h2>{worksWithStatusHeadings(tool).later}</h2>
                      <p>{tool.later}</p>
                    </div>
                  </div>
                </div>
              </div>
              {tool.setupSections?.length ? (
                <nav aria-label="On this integration page" className={styles.nav}>
                  {tool.setupSections.map((section) => (
                    <a key={section.id} href={`#${section.id}`}>
                      {section.title}
                    </a>
                  ))}
                </nav>
              ) : null}
            </MarketingContainer>
          </header>
          <MarketingContainer>
            <section className={styles.section} aria-labelledby="how-it-plugs-in">
              <div className={styles.split}>
                <h2 id="how-it-plugs-in">Where {tool.name} fits.</h2>
                <div>
                  <p className="text-base leading-7 text-fg-muted">{tool.howItPlugsIn}</p>
                </div>
              </div>
            </section>
            <WorksWithGuidance name={tool.name} guidance={tool} />
            <WorksWithSetup tool={tool} />
            <section className={styles.section} aria-labelledby="related-tools">
              <h2 id="related-tools">The rest of your stack.</h2>
              <div className="mt-6 divide-y divide-border">
                {related.map((item) => (
                  <Link
                    key={item.route}
                    href={item.route}
                    className="group flex min-h-20 items-center justify-between gap-4 py-4 hover:text-signal focus-visible:outline-2"
                  >
                    <span className="flex items-center gap-4">
                      <ProviderLogo src={item.logo} size="sm" />
                      <span className="font-medium">{item.name}</span>
                    </span>
                    <span className="flex items-center gap-3 text-sm text-fg-muted">
                      {item.statusLabel}
                      <ArrowRight size={16} aria-hidden="true" />
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          </MarketingContainer>
          <MarketingCtaBand
            title="Start with the sources you already use."
            body="Build a shared work record around your team’s tools. Open sources and record history, and review changes that need a decision."
          />
        </article>
      </main>
    </PublicShell>
  );
}
