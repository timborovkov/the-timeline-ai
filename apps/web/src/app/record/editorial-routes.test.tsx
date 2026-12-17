import { expect, vi } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import GuideRoutePage, { generateStaticParams } from '@/app/guides/[slug]/page';
import GuidesPage from '@/app/guides/page';
import {
  EDITORIAL_GUIDES,
  findEditorialGuideByRoute,
  GUIDE_SOURCE_SECTION_INTRO,
  GUIDE_SOURCE_SECTION_TITLE,
  guideHasSourceCards,
} from '@/components/marketing/editorial/content';
import { EditorialShell } from '@/components/marketing/editorial/editorial-shell';
import { GUIDE_ROUTES } from '@/components/marketing/editorial/guide-types';
import { moreList } from '@/components/marketing/editorial-more';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
const route = { pathname: '/how-it-works' };
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({ ...(await import('next/navigation')), usePathname: () => route.pathname }),
  () => import('next/navigation'),
);

async function renderGuide(slug: string) {
  return renderToStaticMarkup(await GuideRoutePage({ params: Promise.resolve({ slug }) }));
}

describe('how-it-works and guide routes', () => {
  it('shows Granola sharing, activation and history instructions in the walkthrough', async () => {
    const html = await renderGuide(findEditorialGuideByRoute(GUIDE_ROUTES.granolaTeamContext).slug);
    expect(html).toContain('Last 30 days');
    expect(html).toContain('workspace admin activate');
    expect(html).toContain('creation date at activation');
    expect(html).toContain('does not erase retained copies');
    expect(html).toContain('href="/integrations/granola#setup"');
  });

  it('serves every current editorial guide from its canonical route', () => {
    expect(
      generateStaticParams()
        .map(({ slug }) => `/guides/${slug}`)
        .sort(),
    ).toEqual([...EDITORIAL_GUIDES.map((guide) => guide.route)].sort());
  });

  it('renders a server-readable guides directory with all reviewed walkthroughs', () => {
    const html = renderToStaticMarkup(<GuidesPage />);
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html.match(/<article\b/g)).toHaveLength(EDITORIAL_GUIDES.length);
    for (const guide of EDITORIAL_GUIDES) {
      const reviewed = PUBLIC_DOCUMENT_REGISTRY.require(guide.route).dates.reviewed;
      expect(html).toContain(`dateTime="${reviewed}"`);
    }
    expect(html).not.toContain('type="search"');
    for (const guide of EDITORIAL_GUIDES) {
      expect(html).toContain(`href="${guide.route}"`);
      expect(html).toContain(guide.shortTitle);
      expect(html).toContain(guide.summary);
    }
  });

  it.each(EDITORIAL_GUIDES.map((guide) => ({ guide })))(
    'renders $guide.route as a substantial answer-first article',
    async ({ guide }) => {
      const html = await renderGuide(guide.slug);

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
      // An opted-in explainer figure carries its own “Illustrative example” caption.
      if (!guide.figure) expect(html).not.toContain('Illustrative');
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
