import { ArrowLeft, ExternalLink, LifeBuoy } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AgentInstallGuide } from '@/components/help/agent-install-guide';
import { HelpAppLink } from '@/components/help/app-link';
import styles from '@/components/help/help.module.css';
import kit from '@/components/marketing/kit/kit.module.css';
import { StructuredDataScript } from '@/components/marketing/structured-data-script';
import { SupportMailto } from '@/components/support-email-provider';
import { Button } from '@/components/ui/button';
import { findHelpPage, HELP_PAGES } from '@/lib/help-content';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { metadataForPublicDocument } from '@/lib/public-site/metadata';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';
import {
  GITHUB_BUG_REPORT_URL,
  GITHUB_CONTRIBUTING_URL,
  GITHUB_SECURITY_URL,
} from '@/lib/support-links';
import { cn } from '@/lib/utils';

/* The route-state test reads these focus utilities from the related links. */
const relatedLinkFocus =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-bg forced-colors:focus-visible:outline forced-colors:focus-visible:outline-2';

const reviewDateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

interface HelpPageProps {
  params: Promise<{ slug: string }>;
}

export function generateStaticParams() {
  return HELP_PAGES.map((page) => ({ slug: page.slug }));
}

export async function generateMetadata({ params }: HelpPageProps): Promise<Metadata> {
  const { slug } = await params;
  const page = findHelpPage(slug);
  if (!page) return {};
  return metadataForPublicDocument(PUBLIC_DOCUMENT_REGISTRY.require(`/help/${page.slug}`));
}

export default async function HelpTopicPage({ params }: HelpPageProps) {
  const { slug } = await params;
  const page = findHelpPage(slug);
  if (!page) notFound();

  const document = PUBLIC_DOCUMENT_REGISTRY.require(`/help/${page.slug}`);
  const structuredData = (
    <StructuredDataScript data={buildPublicStructuredData(document, getSiteUrl())} />
  );

  if (page.agentInstallGuide) {
    return (
      <article className={styles.article}>
        {structuredData}
        <AgentInstallGuide />
        <RelatedGuides related={page.related} />
      </article>
    );
  }

  const linkedSections = page.sections.filter((section) => section.id);

  return (
    <article className={styles.article}>
      {structuredData}
      <header className={styles.articleHeader}>
        <Link href="/help" className={styles.backLink}>
          <ArrowLeft aria-hidden="true" className="size-4" />
          All guides
        </Link>
        <div className={styles.articleTitleRow}>
          <span className={styles.articleIcon}>
            <page.icon aria-hidden="true" className="size-5" />
          </span>
          <h1 className={cn(kit.heroTitle, styles.title)}>{page.title}</h1>
        </div>
        <p className={styles.articleLede}>{page.description}</p>
        {page.updatedAt ? (
          <p className={styles.articleMeta}>
            Updated{' '}
            <time dateTime={page.updatedAt}>
              {reviewDateFormat.format(new Date(`${page.updatedAt}T00:00:00Z`))}
            </time>
          </p>
        ) : null}
      </header>

      {linkedSections.length > 2 ? (
        <nav aria-label="On this page" className={cn(kit.panel, styles.contents)}>
          <p className={styles.contentsTitle}>On this page</p>
          <ol className={styles.contentsList}>
            {linkedSections.map((section) => (
              <li key={section.title}>
                <a href={`#${section.id}`}>{section.title}</a>
              </li>
            ))}
          </ol>
        </nav>
      ) : null}

      <div className={styles.sections}>
        {page.sections.map((section) => (
          <section key={section.title} id={section.id} className={styles.section}>
            <div className={styles.sectionCopy}>
              <h2 className={styles.sectionTitle}>{section.title}</h2>
              <p className={styles.sectionBody}>{section.body}</p>
              {section.items ? (
                <ul className={styles.items}>
                  {section.items.map((item) => (
                    <li key={item}>
                      <span>{item}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
            {section.appLink || section.resourceLinks?.length ? (
              <div className={cn(kit.panel, styles.sectionAside)}>
                <p className={styles.asideLabel}>
                  {section.appLink ? 'Do this in Timeline' : 'Reference'}
                </p>
                {section.appLink ? (
                  <HelpAppLink href={section.appLink.href} label={section.appLink.label} />
                ) : null}
                {section.resourceLinks?.map((link) => (
                  <Button
                    key={link.href}
                    asChild
                    size="sm"
                    variant="outline"
                    className="h-auto min-h-8 max-w-full whitespace-normal py-2 text-left"
                  >
                    <a href={link.href} target="_blank" rel="noreferrer">
                      {link.label}
                      <ExternalLink aria-hidden="true" className="size-3.5" />
                    </a>
                  </Button>
                ))}
              </div>
            ) : null}
          </section>
        ))}
      </div>

      <RelatedGuides related={page.related} />
    </article>
  );
}

function RelatedGuides({ related }: { related: string[] }) {
  return (
    <section className={styles.related}>
      <div>
        <h2 className={cn(kit.cardTitle, 'mb-3')}>Related guides</h2>
        <div className={styles.relatedList}>
          {related.map((relatedSlug) => {
            const relatedPage = findHelpPage(relatedSlug);
            if (!relatedPage) return null;
            return (
              <Link
                key={relatedPage.slug}
                href={`/help/${relatedPage.slug}`}
                className={cn(styles.relatedLink, relatedLinkFocus)}
              >
                <relatedPage.icon aria-hidden="true" className="size-4" />
                {relatedPage.title}
              </Link>
            );
          })}
          <Link href="/help/support" className={cn(styles.relatedLink, relatedLinkFocus)}>
            <LifeBuoy aria-hidden="true" className="size-4" />
            Contact support
          </Link>
        </div>
      </div>
      <div className={cn(kit.panel, styles.footPanel)}>
        <h2 className={kit.cardTitle}>Need another route?</h2>
        <p className={kit.cardBody}>
          Keep account details and sensitive reports private. Public GitHub issues must not contain
          customer content, personal data, credentials, or private URLs.
        </p>
        <div className={styles.footLinks}>
          <SupportMailto className={styles.footLink}>Email support</SupportMailto>
          <a
            className={styles.footLink}
            href={GITHUB_BUG_REPORT_URL}
            target="_blank"
            rel="noreferrer"
          >
            Report a bug
          </a>
          <a
            className={styles.footLink}
            href={GITHUB_SECURITY_URL}
            target="_blank"
            rel="noreferrer"
          >
            Security
          </a>
          <a
            className={styles.footLink}
            href={GITHUB_CONTRIBUTING_URL}
            target="_blank"
            rel="noreferrer"
          >
            Contribute
          </a>
        </div>
      </div>
    </section>
  );
}
