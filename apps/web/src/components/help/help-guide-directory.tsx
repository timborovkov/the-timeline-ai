'use client';

import { ArrowRight, Search, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { EmptyState } from '@/components/empty-state';
import { TIMELINE_AGENT_HELP_SEARCH_TEXT } from '@/lib/agent-install-content';
import styles from '@/components/help/help.module.css';
import kit from '@/components/marketing/kit/kit.module.css';
import { findHelpPage, HELP_GROUPS, HELP_PAGES } from '@/lib/help-content';
import { cn } from '@/lib/utils';

function searchableText(page: (typeof HELP_PAGES)[number]): string {
  return [
    page.title,
    page.description,
    page.agentInstallGuide ? TIMELINE_AGENT_HELP_SEARCH_TEXT : '',
    ...page.sections.flatMap((section) => [
      section.title,
      section.body,
      ...(section.items ?? []),
      ...(section.resourceLinks ?? []).flatMap((link) => [link.label, link.href]),
    ]),
  ]
    .join(' ')
    .toLocaleLowerCase();
}

type HelpPageEntry = (typeof HELP_PAGES)[number];

/* The overview test reads these focus utilities from the link itself. */
const guideLinkFocus =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-fg focus-visible:ring-offset-2 focus-visible:ring-offset-bg forced-colors:focus-visible:outline forced-colors:focus-visible:outline-2';

function GuideRows({ pages }: { pages: readonly HelpPageEntry[] }) {
  return (
    <ul className={styles.rows}>
      {pages.map((page) => (
        <li key={page.slug}>
          <Link href={`/help/${page.slug}`} className={cn(styles.row, guideLinkFocus)}>
            <span className={styles.rowIcon}>
              <page.icon aria-hidden="true" className="size-[1.125rem]" />
            </span>
            <span className="min-w-0">
              <span className={styles.rowTitle}>{page.title}</span>
              <span className={styles.rowBody}>{page.description}</span>
            </span>
            <ArrowRight aria-hidden="true" className={cn(styles.rowArrow, 'size-4')} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

function groupPages(slugs: readonly string[]): HelpPageEntry[] {
  return slugs.flatMap((slug) => {
    const page = findHelpPage(slug);
    return page ? [page] : [];
  });
}

export function HelpGuideDirectory() {
  const [query, setQuery] = useState('');
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const matches = normalizedQuery
    ? HELP_PAGES.filter((page) => searchableText(page).includes(normalizedQuery))
    : HELP_PAGES;

  return (
    <div>
      <label className={styles.searchField}>
        <span className="sr-only">Search guides</span>
        <Search aria-hidden="true" className="size-5" />
        <input
          type="search"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
          placeholder="Search guides"
          className={cn(styles.searchInput, '[&::-webkit-search-cancel-button]:appearance-none')}
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              setQuery('');
            }}
            aria-label="Clear guide search"
            className={styles.searchClear}
          >
            <X aria-hidden="true" className="size-4" />
          </button>
        ) : null}
      </label>
      <p className={styles.searchHint}>
        Search by task, source or part of the product. Results match the steps inside each guide,
        not only its title.
      </p>

      <p className="sr-only" role="status" aria-live="polite">
        {matches.length} {matches.length === 1 ? 'guide' : 'guides'} found
      </p>

      {normalizedQuery ? (
        <section aria-labelledby="guide-results-title" className={styles.groups}>
          <div>
            <div className={styles.groupHead}>
              <h2 id="guide-results-title" className={styles.groupTitle}>
                Matching guides
              </h2>
            </div>
            {matches.length > 0 ? (
              <GuideRows pages={matches} />
            ) : (
              <div className={kit.panel}>
                <EmptyState
                  icon={Search}
                  size="inset"
                  title={`No guide matches “${query.trim()}”`}
                  body="Try a broader term, or clear the search to see every guide."
                >
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                    }}
                    className="min-h-11 rounded-md border border-border px-4 text-sm font-medium text-fg transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
                  >
                    Clear search
                  </button>
                </EmptyState>
              </div>
            )}
          </div>
        </section>
      ) : (
        <div className={styles.groups}>
          {HELP_GROUPS.map((group, groupIndex) => {
            const pages = groupPages(group.slugs);
            return (
              <section key={group.id} aria-labelledby={`help-group-${group.id}`}>
                <div className={styles.groupHead}>
                  <h2 id={`help-group-${group.id}`} className={styles.groupTitle}>
                    {group.title}
                  </h2>
                  <p className={styles.groupIntro}>{group.intro}</p>
                </div>
                {groupIndex === 0 ? (
                  <ol className={styles.startCards}>
                    {pages.map((page, index) => (
                      <li key={page.slug}>
                        <Link
                          href={`/help/${page.slug}`}
                          className={cn(kit.card, guideLinkFocus)}
                        >
                          <span className={styles.startCardTop}>
                            <span className={kit.cardIcon}>
                              <page.icon aria-hidden="true" className="size-[1.125rem]" />
                            </span>
                            <span className={styles.startStep} aria-hidden="true">
                              {index + 1}
                            </span>
                          </span>
                          <span className={cn(kit.cardTitle, 'block')}>{page.title}</span>
                          <span className={cn(kit.cardBody, 'block')}>{page.description}</span>
                          <span className={kit.cardMore}>
                            Read the guide <ArrowRight aria-hidden="true" size={15} />
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <GuideRows pages={pages} />
                )}
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
