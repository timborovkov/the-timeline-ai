import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  COMPARE_ALTERNATIVES_PHRASE,
  COMPARE_HUB,
  COMPARE_PAGES,
  COMPARE_SLUGS,
  LEGACY_COMPARE_REDIRECTS,
  findComparePage,
  findComparePageByRoute,
  isLegacyCompareSlug,
} from '@/components/marketing/compare/content';
import { COMPARE_NAV_ITEMS } from '@/components/marketing/copy';

describe('compare content', () => {
  it('publishes a hub, nine cited head-to-head pages, and legacy works-with redirects', () => {
    expect(COMPARE_HUB.route).toBe('/compare');
    expect(COMPARE_PAGES).toHaveLength(9);
    expect(COMPARE_PAGES.map((page) => page.slug)).toEqual([...COMPARE_SLUGS]);
    expect(COMPARE_NAV_ITEMS.map((item) => item.href)).toEqual(
      COMPARE_PAGES.map((page) => page.route),
    );

    expect(LEGACY_COMPARE_REDIRECTS).toEqual({
      hubspot: '/integrations/hubspot',
      jira: '/integrations/jira',
      linear: '/integrations/linear',
      notion: '/integrations/notion',
    });
    expect(isLegacyCompareSlug('hubspot')).toBe(true);
    expect(isLegacyCompareSlug('the-timeline-vs-day-ai')).toBe(false);
    expect(COMPARE_SLUGS).not.toContain('the-timeline-vs-notion');
    expect(COMPARE_SLUGS).not.toContain('the-timeline-vs-mem0');

    for (const page of COMPARE_PAGES) {
      expect(findComparePage(page.slug)).toBe(page);
      expect(findComparePageByRoute(page.route)).toBe(page);
    }
  });

  it('targets competitor-alternatives queries on existing vs URLs without changing the H1', () => {
    expect(COMPARE_HUB.seoDescription.toLowerCase()).toContain('alternatives');
    expect(COMPARE_HUB.summary.toLowerCase()).toContain('alternatives');
    expect(new Set(COMPARE_PAGES.map((page) => page.seoTitle)).size).toBe(COMPARE_PAGES.length);

    for (const page of COMPARE_PAGES) {
      const alternative = `${page.name} alternative`;
      expect(page.title).toBe(`The Timeline vs ${page.name}`);
      expect(page.navLabel).toBe(`The Timeline vs ${page.name}`);
      expect(page.seoTitle).toBe(`${page.name} alternatives: The Timeline vs ${page.name}`);
      expect(page.seoDescription.toLowerCase()).toContain(`${alternative.toLowerCase()}s`);
      expect(page.summary.toLowerCase()).not.toContain('alternative only as');
      expect(page.summary.toLowerCase()).not.toMatch(/\bis an? .+ alternative\b/u);
      expect(page.summary.toLowerCase()).not.toMatch(/does not replace/u);
    }
  });

  it('does not invent Telegram gaps or developer-memory vs pages', () => {
    expect(COMPARE_HUB.summary).toContain(COMPARE_ALTERNATIVES_PHRASE);
    expect(COMPARE_HUB.seoTitle).toBe('Compare The Timeline');

    for (const page of COMPARE_PAGES) {
      const published = `${page.facts.map((fact) => fact.claim).join(' ')} ${page.whenCompetitorBetter}`;
      expect(published).not.toMatch(/does not (?:support|include|offer) Telegram/iu);
      expect(published).not.toMatch(/\blacks Telegram\b/iu);
    }
  });

  it('cites every competitor fact to that competitor’s own site', () => {
    for (const page of COMPARE_PAGES) {
      expect(page.facts.length).toBeGreaterThan(0);
      expect(page.whenCompetitorBetter.toLowerCase()).toContain(
        `choose ${page.name.toLowerCase()}`,
      );
      expect(page.whenCompetitorBetter).toContain(
        page.competitorUrl.replace('https://www.', '').replace('https://', ''),
      );

      for (const fact of page.facts) {
        const sourceHost = new URL(fact.source.href).hostname.replace(/^www\./u, '');
        const competitorHost = new URL(page.competitorUrl).hostname.replace(/^www\./u, '');
        const allowedHosts = new Set([
          competitorHost,
          ...(page.citationHosts ?? []).map((host) => host.replace(/^www\./u, '')),
        ]);
        expect(fact.source.href.startsWith('https://')).toBe(true);
        expect(allowedHosts.has(sourceHost)).toBe(true);
      }
    }
  });

  it('keeps GBrain and Granola pages inside first-party, fair-tone copy rules', () => {
    for (const page of COMPARE_PAGES) {
      const text = `${page.summary} ${page.seoDescription} ${page.timelineSide} ${page.whenCompetitorBetter} ${page.facts.map((fact) => fact.claim).join(' ')}`;
      expect(text).not.toContain('—');
      expect(text).not.toMatch(/works today/i);
      expect(text).not.toMatch(/\bThe Timeline is (?:an |a )?CRM\b/i);
    }

    const gbrain = findComparePage('the-timeline-vs-gbrain');
    const granola = findComparePage('the-timeline-vs-granola');
    expect(gbrain?.summary).toBe(
      'GBrain is an open-source company brain: you write Markdown files and your agents search them. The Timeline builds the record for you from Slack, Telegram, email, calls, Notion and HubSpot, with a source on every fact.',
    );
    expect(granola?.summary).toBe(
      "Granola is an AI notepad for meetings. The Timeline keeps the whole team's work record current from Slack, Telegram, email, calls, Notion and HubSpot, meetings included, with a source on every fact.",
    );
    expect(
      gbrain?.facts.some((fact) => fact.source.href.includes('github.com/garrytan/gbrain')),
    ).toBe(true);
    expect(gbrain?.facts.some((fact) => fact.source.href === 'https://gbrain.io')).toBe(true);
    expect(
      granola?.facts.every((fact) => new URL(fact.source.href).hostname.endsWith('granola.ai')),
    ).toBe(true);
  });
});
