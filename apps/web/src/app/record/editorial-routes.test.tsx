import { readFileSync } from 'node:fs';

import { expect, vi } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import DailyUpdatesGuidePage from '@/app/guides/automate-daily-team-updates-in-slack/page';
import SentryIncidentGuidePage from '@/app/guides/connect-sentry-incidents-to-releases-discussions-and-fixes/page';
import DecisionLogGuidePage from '@/app/guides/decision-log-template/page';
import GranolaTeamContextGuidePage from '@/app/guides/granola-meeting-notes-with-slack-email-and-project-updates/page';
import GuidesPage from '@/app/guides/page';
import SlackAndDriveGuidePage from '@/app/guides/search-slack-and-google-drive-together/page';
import ClaudeCodeMemoryGuidePage from '@/app/guides/shared-team-memory-for-claude-code/page';
import ProjectHandoverGuidePage from '@/app/guides/software-project-handover-checklist-template/page';
import SlackSummariesGuidePage from '@/app/guides/summarize-slack-channels/page';
import TelegramSummaryBotGuidePage from '@/app/guides/telegram-summary-bot-for-work-groups/page';
import TelegramVsSlackGuidePage from '@/app/guides/telegram-vs-slack-for-work/page';
import ActionItemsGuidePage from '@/app/guides/track-action-items-meetings-slack-email/page';
import WeeklyEngineeringUpdatesGuidePage from '@/app/guides/weekly-engineering-updates-from-slack-linear-and-github/page';
import CompanyBrainGuidePage from '@/app/guides/what-is-a-company-brain/page';
import HowItWorksPage from '@/app/how-it-works/page';
import {
  EDITORIAL_GUIDES,
  findEditorialGuideByRoute,
  GUIDE_ROUTES,
  GUIDE_SOURCE_SECTION_INTRO,
  GUIDE_SOURCE_SECTION_TITLE,
  guideHasSourceCards,
} from '@/components/marketing/editorial/content';
import { EditorialShell } from '@/components/marketing/editorial/editorial-shell';
import { findEditorialPublicDocument } from '@/components/marketing/editorial/public-documents';
import { moreList } from '@/components/marketing/editorial-more';
const route = { pathname: '/how-it-works' };
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({ ...(await import('next/navigation')), usePathname: () => route.pathname }),
  () => import('next/navigation'),
);

const GUIDE_PAGES = [
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.granolaTeamContext),
    Page: GranolaTeamContextGuidePage,
  },
  { guide: findEditorialGuideByRoute(GUIDE_ROUTES.dailyUpdates), Page: DailyUpdatesGuidePage },
  { guide: findEditorialGuideByRoute(GUIDE_ROUTES.actionItems), Page: ActionItemsGuidePage },
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.projectHandover),
    Page: ProjectHandoverGuidePage,
  },
  { guide: findEditorialGuideByRoute(GUIDE_ROUTES.slackSummaries), Page: SlackSummariesGuidePage },
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.telegramSummaryBot),
    Page: TelegramSummaryBotGuidePage,
  },
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.telegramVsSlack),
    Page: TelegramVsSlackGuidePage,
  },
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.slackAndDrive),
    Page: SlackAndDriveGuidePage,
  },
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.weeklyEngineeringUpdates),
    Page: WeeklyEngineeringUpdatesGuidePage,
  },
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.sentryReleaseIncidents),
    Page: SentryIncidentGuidePage,
  },
  { guide: findEditorialGuideByRoute(GUIDE_ROUTES.decisionLog), Page: DecisionLogGuidePage },
  { guide: findEditorialGuideByRoute(GUIDE_ROUTES.companyBrain), Page: CompanyBrainGuidePage },
  {
    guide: findEditorialGuideByRoute(GUIDE_ROUTES.claudeCodeMemory),
    Page: ClaudeCodeMemoryGuidePage,
  },
] as const;

describe('how-it-works and guide routes', () => {
  it('shows Granola sharing, activation and history instructions in the walkthrough', () => {
    const html = renderToStaticMarkup(<GranolaTeamContextGuidePage />);
    expect(html).toContain('Last 30 days');
    expect(html).toContain('workspace admin activate');
    expect(html).toContain('creation date at activation');
    expect(html).toContain('does not erase retained copies');
    expect(html).toContain('href="/integrations/granola#setup"');
  });

  it('covers every current editorial guide', () => {
    expect(GUIDE_PAGES).toHaveLength(EDITORIAL_GUIDES.length);
    expect([...GUIDE_PAGES.map((entry) => entry.guide.route)].sort()).toEqual(
      [...EDITORIAL_GUIDES.map((guide) => guide.route)].sort(),
    );
  });
  it('renders one plain-language how-it-works index without publication taxonomy', () => {
    const html = renderToStaticMarkup(<HowItWorksPage />);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('From activity to a shared work record.');
    expect(html).toContain('data-how-it-works-hero="true"');
    expect(html).toContain('data-how-it-works-flow="true"');
    expect(html).toContain('data-how-it-works-evidence="true"');
    expect(html.indexOf('data-how-it-works-hero="true"')).toBeLessThan(
      html.indexOf('data-how-it-works-flow="true"'),
    );
    expect(html.indexOf('data-how-it-works-flow="true"')).toBeLessThan(
      html.indexOf('data-how-it-works-evidence="true"'),
    );
    expect(html).toContain('max-w-6xl');
    expect(html).toContain('data-marketing-container');
    expect(html).toContain('data-marketing-section');
    expect(html).not.toContain('lg:grid-cols-[0.45fr_1fr]');
    expect(html).toContain('How Timeline works');
    expect(html).not.toContain('Last reviewed');
    expect(html).not.toContain('product overview');
    expect(html).toContain('What changed with the login issue?');
    expect(html).toContain('How scattered work becomes useful context.');
    expect(html).toContain('The next change belongs to the same story.');
    expect(html).toContain('What Timeline preserves');
    expect(html).toContain('Release and customer verification are still open.');
    expect(html).toContain('data-screenshot-file="11-timeline-dark.png"');
    expect(html).toContain('data-screenshot-present="true"');
    expect(html).not.toContain('Screenshot placeholder');
    expect(html).toContain('Start with one channel.');
    expect(html).toContain('href="/sign-up"');
    expect(html).toContain('Start free');
    expect(html).toContain('Read the first walkthrough');
    expect(html).not.toContain('<video');
    expect(html).not.toMatch(/watch (?:the )?demo|interactive demo/iu);
    expect(html).not.toMatch(/href="(?:\/(?:app\/)?demo|\/workspace\/demo|https?:\/\/t\.me\/)/u);
    expect(html).not.toMatch(/Publication|Edition 00|Playbooks|Dossiers|field guide/u);
    for (const guide of EDITORIAL_GUIDES.filter((item) =>
      [
        'decision-log-template',
        'automate-daily-team-updates-in-slack',
        'shared-team-memory-for-claude-code',
      ].includes(item.slug),
    )) {
      expect(html).toContain(`href="${guide.route}"`);
      expect(html).toContain(guide.title);
    }
  });

  it('renders a server-readable guides directory with all reviewed walkthroughs', () => {
    const html = renderToStaticMarkup(<GuidesPage />);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html.match(/<article\b/g)).toHaveLength(EDITORIAL_GUIDES.length);
    for (const guide of EDITORIAL_GUIDES) {
      const reviewed = findEditorialPublicDocument(guide.route).dates.reviewed;
      expect(html).toContain(`dateTime="${reviewed}"`);
    }
    expect(html).not.toContain('type="search"');
    for (const guide of EDITORIAL_GUIDES) {
      expect(html).toContain(`href="${guide.route}"`);
      expect(html).toContain(guide.shortTitle);
      expect(html).toContain(guide.summary);
    }
  });

  it('keeps the old record URL as a permanent redirect only', () => {
    const legacyRoute = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');

    expect(legacyRoute).toContain('permanentRedirect(HOW_IT_WORKS_ROUTE)');
    expect(legacyRoute).not.toContain('<main');
  });

  it('uses the shared public canvas without decorative texture or background motion', () => {
    const styles = readFileSync(
      new URL('../../components/public-site.module.css', import.meta.url),
      'utf8',
    );

    expect(styles).not.toContain('fractalNoise');
    expect(styles).not.toContain('mix-blend-mode');
    expect(styles).not.toMatch(/animation:/);
  });

  it.each(GUIDE_PAGES)(
    'renders $guide.route as a substantial answer-first article',
    ({ guide, Page }) => {
      const html = renderToStaticMarkup(<Page />);

      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).toContain(guide.title);
      expect(html).not.toContain('Start with the answer');
      expect(html).toContain(guide.workflowHeading);
      if (guide.comparison) expect(html).toContain(guide.comparison.title);
      if (guide.fields) {
        expect(html).toContain(guide.fields.heading);
        for (const item of guide.fields.items) {
          expect(html).toContain(item.label);
        }
      }
      if (guide.exampleTable) {
        expect(html).toContain(guide.exampleTable.heading);
        expect(html).toContain(guide.exampleTable.caption);
        expect(html).not.toContain('<code');
        for (const column of guide.exampleTable.columns) {
          expect(html).toContain(column);
        }
      }
      if (!guide.exampleTable && !guide.illustration)
        expect(html).toContain(`>${guide.diagram.answerTitle}</h3>`);
      expect(html).toContain(`>${guide.cta.title}</h2>`);
      expect(html).toContain(guide.cta.body);
      expect(html).not.toContain(
        'Each source contributes a different part of the answer. Timeline keeps those roles distinct instead of flattening everything into one activity feed.',
      );
      expect(html).not.toContain('lg:grid-cols-[minmax(0,0.9fr)_minmax(0,1.1fr)]');
      expect(html).not.toContain('lg:grid-cols-3');
      expect(html).not.toContain('lg:grid-cols-2');
      if (guideHasSourceCards(guide)) {
        expect(html).toContain(GUIDE_SOURCE_SECTION_TITLE);
        expect(html).toContain(GUIDE_SOURCE_SECTION_INTRO);
        expect(html).toContain('flex flex-wrap');
        expect(html).toContain('sm:basis-[min(100%,20rem)]');
      } else {
        expect(html).not.toContain(GUIDE_SOURCE_SECTION_TITLE);
        expect(html).not.toContain(GUIDE_SOURCE_SECTION_INTRO);
      }
      if (guide.limitations.length > 0) {
        expect(html).toContain('Limits');
      } else {
        expect(html).not.toContain('>Limits<');
      }
      expect(html).not.toContain('Illustrative');
      expect(html).not.toContain('not a live');
      expect(html).not.toContain('fictional team');
      expect(html).not.toContain('Fictional Acme example, not customer data.');
      for (const shot of guide.screenshots ?? []) {
        expect(html).toContain(`data-screenshot-file="${shot.file}"`);
        expect(html).toContain('data-screenshot-present="true"');
      }
      expect(html).not.toContain('Try this question');
      expect(html).not.toContain('Reusable template');
      expect(html).not.toContain('Worked example · fictional');
      if (guideHasSourceCards(guide)) {
        for (const boundary of guide.boundaries) {
          expect(html).toContain(renderToStaticMarkup(<>{boundary.role}</>));
          expect(html).toContain(renderToStaticMarkup(<>{boundary.boundary}</>));
          for (const item of moreList(boundary.more)) {
            expect(html).toContain(`href="${item.href}"`);
            expect(html).toContain(item.label);
          }
        }
      } else {
        for (const boundary of guide.boundaries) {
          for (const item of moreList(boundary.more)) {
            expect(html).toContain(`href="${item.href}"`);
            expect(html).toContain(item.label);
          }
        }
      }
      for (const step of guide.workflow) {
        for (const item of moreList(step.more)) {
          expect(html).toContain(`href="${item.href}"`);
          expect(html).toContain(item.label);
        }
      }
      expect(html).not.toMatch(/Native \/|Prompt pattern|Source boundaries/u);
      expect(html).toContain('application/ld+json');
      expect(html).toMatch(/href="\/sign-up(?:\?source=(?:slack|telegram))?"/);
      expect(html).toContain('Start free');
      expect(html).toContain('aria-label="Breadcrumb"');
      expect(html).toContain('href="/guides"');
      expect(html).toContain('Browse all guides');
      expect(html).not.toMatch(/Publication|Edition 00|field notes|field guide/u);
      for (const connector of guide.nativeConnectors) {
        const slug = connector
          .toLowerCase()
          .replace('google drive', 'google-drive')
          .replace('.com', '');
        expect(html).toContain(`href="/integrations/${slug}"`);
      }
      expect(html).not.toMatch(/\b(?:statistic|testimonial)\b/i);
    },
  );

  it('marks the publication navigation for index and guide contexts', () => {
    const recordShell = renderToStaticMarkup(
      <EditorialShell>
        <main id="main" />
      </EditorialShell>,
    );
    const guideShell = renderToStaticMarkup(
      <EditorialShell>
        <main id="main" />
      </EditorialShell>,
    );

    expect(recordShell).toContain('aria-label="Public navigation"');
    expect(guideShell).toContain('aria-label="Public navigation menu"');
    expect(recordShell).toContain('href="/integrations"');
    expect(guideShell).toContain('href="/help"');
    expect(recordShell).toContain('data-public-header="true"');
    expect(recordShell).toContain('How it works');
    expect(guideShell).toContain('>Start free</a>');
    expect(guideShell).not.toMatch(
      /href="(?:\/(?:app\/)?demo|\/workspace\/demo|https?:\/\/t\.me\/)/u,
    );
    expect(
      recordShell.match(/<a(?=[^>]*aria-current="page")(?=[^>]*href="\/how-it-works")[^>]*>/g),
    ).not.toBeNull();
    expect(
      guideShell.match(/<a(?=[^>]*aria-current="page")(?=[^>]*href="\/how-it-works")[^>]*>/g),
    ).not.toBeNull();
    expect(recordShell).toContain('aria-label="Legal and privacy"');
    expect(recordShell).toContain('href="/help/support"');
    expect(recordShell).toContain('href="/trust"');
    expect(recordShell).toContain('href="/terms"');
    expect(recordShell).toContain('href="/privacy"');
    expect(recordShell).toContain('href="/cookies"');
  });

  it('keeps editorial chrome static until the session island resolves', () => {
    const html = renderToStaticMarkup(
      <EditorialShell>
        <main id="main" />
      </EditorialShell>,
    );

    expect(html).toContain('data-public-session="unknown"');
    expect(html).toContain('>Start free</a>');
    expect(html).toContain('href="/sign-in"');
  });
});
