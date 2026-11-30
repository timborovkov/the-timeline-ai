import Link from 'next/link';

import {
  EDITORIAL_GUIDES,
  GUIDES_ROUTE,
  HOW_IT_WORKS_ROUTE,
} from '@/components/marketing/editorial/content';
import { EditorialStructuredData } from '@/components/marketing/editorial/editorial-structured-data';
import {
  buildGuidesStructuredData,
  createGuidesMetadata,
} from '@/components/marketing/editorial/metadata';
import { findEditorialPublicDocument } from '@/components/marketing/editorial/public-documents';
import heading from '@/components/marketing/public-heading.module.css';

export const metadata = createGuidesMetadata();

const reviewDateFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

export default function GuidesPage() {
  const document = findEditorialPublicDocument(GUIDES_ROUTE);
  return (
    <>
      <EditorialStructuredData data={buildGuidesStructuredData()} />
      <main id="main" tabIndex={-1} className="mx-auto max-w-6xl px-4 py-14 sm:px-6 sm:py-20">
        <nav aria-label="Breadcrumb" className="mb-9 text-sm text-fg-muted">
          <ol className="flex flex-wrap items-center gap-3">
            <li>
              <Link href="/" className="underline underline-offset-4">
                Home
              </Link>
            </li>
            <li aria-hidden="true">/</li>
            <li aria-current="page">Guides</li>
          </ol>
        </nav>
        <header className="max-w-3xl">
          <h1 className={`${heading.h1} text-4xl sm:text-6xl`}>{document.title}</h1>
          <p className="mt-7 text-lg leading-8 text-fg-muted">{document.description}</p>
          <p className="mt-5 leading-7 text-fg-muted">
            New to The Timeline?{' '}
            <Link href={HOW_IT_WORKS_ROUTE} className="text-fg underline underline-offset-4">
              See how it works
            </Link>
            , then choose a workflow below.
          </p>
        </header>
        {[
          {
            title: 'Catch up on work',
            slugs: [
              'automate-daily-team-updates-in-slack',
              'summarize-slack-channels',
              'telegram-summary-bot-for-work-groups',
              'weekly-engineering-updates-from-slack-linear-and-github',
            ],
          },
          {
            title: 'Recover decisions and context',
            slugs: [
              'decision-log-template',
              'search-slack-and-google-drive-together',
              'telegram-vs-slack-for-work',
              'connect-sentry-incidents-to-releases-discussions-and-fixes',
            ],
          },
          {
            title: 'Follow through and hand over',
            slugs: [
              'granola-meeting-notes-with-slack-email-and-project-updates',
              'track-action-items-meetings-slack-email',
              'software-project-handover-checklist-template',
            ],
          },
          {
            title: 'Share context with agents',
            slugs: ['shared-team-memory-for-claude-code', 'what-is-a-company-brain'],
          },
        ].map((group) => (
          <section key={group.title} className="mt-14" aria-label={group.title}>
            <h2 className={`${heading.h2} text-2xl`}>{group.title}</h2>
            <div className="mt-6 grid gap-6 md:grid-cols-2">
              {group.slugs
                .flatMap((slug) => EDITORIAL_GUIDES.filter((guide) => guide.slug === slug))
                .map((guide) => {
                  const reviewed = findEditorialPublicDocument(guide.route).dates.reviewed;
                  return (
                    <article key={guide.route} className="rounded-md border border-border p-6">
                      <h3 className={`${heading.cardTitle} text-xl`}>
                        <Link
                          href={guide.route}
                          className="rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                        >
                          {guide.shortTitle}
                        </Link>
                      </h3>
                      <p className="mt-3 text-sm leading-7 text-fg-muted">{guide.summary}</p>
                      <p className="mt-5 text-xs text-fg-muted">
                        Reviewed{' '}
                        <time dateTime={reviewed}>
                          {reviewDateFormat.format(new Date(`${reviewed}T00:00:00Z`))}
                        </time>
                      </p>
                    </article>
                  );
                })}
            </div>
          </section>
        ))}
      </main>
    </>
  );
}
