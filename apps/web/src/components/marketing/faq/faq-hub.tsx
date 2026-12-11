import Link from 'next/link';

import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import { FAQ_GROUPS, FAQ_HUB } from '@/components/marketing/faq/content';
import { MarketingContainer } from '@/components/marketing/marketing-layout';
import { PublicShell } from '@/components/public-shell';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { buildPublicStructuredData } from '@/lib/public-site/structured-data';
import { getSiteUrl } from '@/lib/site-url';

const faqDocument = PUBLIC_DOCUMENT_REGISTRY.require(FAQ_HUB.route);

export function FaqHubPage() {
  return (
    <PublicShell footerLabel="Questions" currentSection="faq">
      <EditorialStructuredData data={buildPublicStructuredData(faqDocument, getSiteUrl())} />
      <main id="main" tabIndex={-1} data-faq-hub>
        <article>
          <MarketingContainer className="py-16 sm:py-24">
            <header className="max-w-[70ch] space-y-4">
              <h1 className="text-3xl font-semibold tracking-tight text-fg sm:text-4xl">
                {FAQ_HUB.title}
              </h1>
              <p className="max-w-[62ch] text-lg leading-8 text-fg-muted">{FAQ_HUB.summary}</p>
            </header>
            <div className="mt-12 space-y-12">
              {FAQ_GROUPS.map((group, index) => (
                <section key={group.href} aria-labelledby={`faq-group-${index}`}>
                  <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-border pb-3">
                    <h2
                      id={`faq-group-${index}`}
                      className="text-xl font-semibold tracking-tight text-fg"
                    >
                      {group.heading}
                    </h2>
                    <Link
                      href={group.href}
                      className="text-sm font-semibold text-fg underline underline-offset-4 hover:text-signal"
                    >
                      Open {group.heading}
                    </Link>
                  </div>
                  <div className="divide-y divide-border">
                    {group.entries.map((entry) => (
                      <details key={entry.question} className="group py-1">
                        <summary className="flex cursor-pointer list-none items-center justify-between gap-6 rounded-sm py-5 text-left font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden">
                          {entry.question}
                          <span
                            aria-hidden="true"
                            className="font-mono text-signal group-open:rotate-45"
                          >
                            +
                          </span>
                        </summary>
                        <div className="max-w-3xl pb-6 text-sm leading-7 text-fg-muted sm:text-base">
                          <p>{entry.answer}</p>
                          {'more' in entry ? (
                            <Link
                              href={entry.more.href}
                              className="mt-3 inline-flex underline underline-offset-4"
                            >
                              {entry.more.label}
                            </Link>
                          ) : null}
                        </div>
                      </details>
                    ))}
                  </div>
                </section>
              ))}
            </div>
          </MarketingContainer>
        </article>
      </main>
    </PublicShell>
  );
}
