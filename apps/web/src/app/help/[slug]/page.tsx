import { ArrowLeft, ExternalLink } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';

import { AgentInstallGuide } from '@/components/help/agent-install-guide';
import { HelpAppLink } from '@/components/help/app-link';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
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

const supportLinkClass =
  'rounded-sm text-fg transition-colors hover:text-signal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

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
    <EditorialStructuredData data={buildPublicStructuredData(document, getSiteUrl())} />
  );

  if (page.slug === 'agents') {
    return (
      <article className="space-y-8">
        {structuredData}
        <AgentInstallGuide />
        <RelatedGuides related={page.related} />
      </article>
    );
  }

  return (
    <article className="space-y-10">
      {structuredData}
      <header className="max-w-[70ch] space-y-4">
        <Link
          href="/help"
          className="inline-flex min-h-10 items-center gap-2 rounded-sm text-sm font-medium text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-bg"
        >
          <ArrowLeft aria-hidden="true" className="size-4" />
          All guides
        </Link>
        <div className="flex items-center gap-3">
          <page.icon className="size-8 text-signal" />
          <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
            {page.title}
          </h1>
        </div>
        <p className="text-lg text-fg-muted">{page.description}</p>
      </header>

      <div className="space-y-8">
        {page.sections.map((section) => (
          <section
            key={section.title}
            id={section.id}
            className="scroll-mt-24 border-t border-border pt-8"
          >
            <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_14rem]">
              <div className="space-y-4">
                <h2 className="text-2xl font-semibold text-fg">{section.title}</h2>
                <p className="text-base text-fg-muted">{section.body}</p>
                {section.items ? (
                  <ul className="space-y-3">
                    {section.items.map((item) => (
                      <li key={item} className="flex gap-3 text-sm text-fg">
                        <span className="mt-2 size-1.5 shrink-0 rounded-full bg-signal" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
              {section.appLink || section.resourceLinks?.length ? (
                <div className="flex flex-col items-start gap-2 lg:pt-11">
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
            </div>
          </section>
        ))}
      </div>

      <RelatedGuides related={page.related} />
    </article>
  );
}

function RelatedGuides({ related }: { related: string[] }) {
  return (
    <section className="space-y-7 border-t border-border pt-8">
      <div>
        <h2 className="mb-3 text-base font-semibold text-fg">Related</h2>
        <div className="flex flex-wrap gap-2">
          {related.map((relatedSlug) => {
            const relatedPage = findHelpPage(relatedSlug);
            if (!relatedPage) return null;
            return (
              <Link
                key={relatedPage.slug}
                href={`/help/${relatedPage.slug}`}
                className="rounded-sm border border-border px-3 py-2 text-sm text-fg-muted transition-colors hover:border-signal/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-bg forced-colors:focus-visible:outline forced-colors:focus-visible:outline-2"
              >
                {relatedPage.title}
              </Link>
            );
          })}
          <Link
            href="/help/support"
            className="rounded-sm border border-border px-3 py-2 text-sm text-fg-muted transition-colors hover:border-signal/50 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-bg forced-colors:focus-visible:outline forced-colors:focus-visible:outline-2"
          >
            Contact support
          </Link>
        </div>
      </div>
      <div>
        <h2 className="text-base font-semibold text-fg">Need another route?</h2>
        <p className="mt-1 max-w-[62ch] text-sm leading-6 text-fg-muted">
          Keep account details and sensitive reports private. Public GitHub issues must not contain
          customer content, personal data, credentials, or private URLs.
        </p>
        <div className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-sm font-semibold">
          <SupportMailto className={supportLinkClass}>Email support</SupportMailto>
          <a
            className={supportLinkClass}
            href={GITHUB_BUG_REPORT_URL}
            target="_blank"
            rel="noreferrer"
          >
            Report a bug
          </a>
          <a
            className={supportLinkClass}
            href={GITHUB_SECURITY_URL}
            target="_blank"
            rel="noreferrer"
          >
            Security
          </a>
          <a
            className={supportLinkClass}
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
