// next.config.ts loads this file directly, so it cannot use the `@/` alias or import page content.

interface PublicRedirect {
  source: string;
  destination: string;
  permanent: true;
}

/** Retired pages that had a Markdown twin; the `.md` URL redirects to the destination's twin. */
export const RETIRED_PAGES_WITH_MARKDOWN: Readonly<Record<string, string>> = {
  '/features': '/how-it-works',
  '/use-cases/work-history': '/use-cases/team-daily-log',
  '/use-cases/crm': '/use-cases/customer-context',
  '/solutions/client-project-handoffs': '/use-cases/onboarding-and-repeat-questions',
  '/solutions/weekly-project-updates': '/use-cases/team-daily-log',
  '/solutions/crm-context-from-team-activity': '/use-cases/customer-context',
};

export const LEGACY_COMPARE_REDIRECTS = {
  '/compare/hubspot': '/integrations/hubspot',
  '/compare/jira': '/integrations',
  '/compare/linear': '/integrations/linear',
  '/compare/notion': '/integrations/notion',
} as const;

const RETIRED_PAGES: Readonly<Record<string, string>> = {
  '/use-cases/work-record': '/how-it-works',
  '/docs': '/help',
  '/security': '/trust',
  '/record': '/how-it-works',
  '/integrations/mcp': '/integrations',
  ...LEGACY_COMPARE_REDIRECTS,
};

export const PUBLIC_REDIRECTS: readonly PublicRedirect[] = [
  ...Object.entries(RETIRED_PAGES_WITH_MARKDOWN).flatMap(([source, destination]) => [
    { source, destination, permanent: true as const },
    { source: `${source}.md`, destination: `${destination}.md`, permanent: true as const },
  ]),
  ...Object.entries(RETIRED_PAGES).map(([source, destination]) => ({
    source,
    destination,
    permanent: true as const,
  })),
];
