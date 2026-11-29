import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import {
  EDITORIAL_CANONICAL_ROUTES,
  EDITORIAL_CAPTURE_SURFACES,
  EDITORIAL_GUIDES,
  EDITORIAL_MACHINE_SUMMARIES,
  EDITORIAL_PUBLICATION_NAME,
  findEditorialGuide,
  GUIDE_ROUTES,
  HOW_IT_WORKS_ROUTE,
  GUIDES_ROUTE,
  NATIVE_EDITORIAL_PROVIDERS,
} from '@/components/marketing/editorial/content';
describe('editorial content model', () => {
  it('exports stable canonical routes and machine-readable summaries', () => {
    expect(EDITORIAL_PUBLICATION_NAME).toBe('How Timeline works');
    expect(EDITORIAL_CANONICAL_ROUTES).toEqual([
      HOW_IT_WORKS_ROUTE,
      GUIDES_ROUTE,
      GUIDE_ROUTES.slackAndDrive,
      GUIDE_ROUTES.weeklyEngineeringUpdates,
      GUIDE_ROUTES.sentryReleaseIncidents,
      GUIDE_ROUTES.dailyUpdates,
      GUIDE_ROUTES.actionItems,
      GUIDE_ROUTES.projectHandover,
      GUIDE_ROUTES.slackSummaries,
      GUIDE_ROUTES.telegramSummaryBot,
      GUIDE_ROUTES.telegramVsSlack,
    ]);
    expect(new Set(EDITORIAL_CANONICAL_ROUTES).size).toBe(11);
    expect(EDITORIAL_MACHINE_SUMMARIES).toHaveLength(11);
    expect(EDITORIAL_MACHINE_SUMMARIES.every((entry) => entry.summary.length > 80)).toBe(true);
  });

  it('publishes nine substantial walkthroughs', () => {
    expect(EDITORIAL_GUIDES).toHaveLength(9);

    for (const guide of EDITORIAL_GUIDES) {
      expect(findEditorialGuide(guide.slug)).toBe(guide);
      expect(guide.answer.checklist.length).toBeGreaterThanOrEqual(4);
      expect(guide.workflow.length).toBeGreaterThanOrEqual(5);
      expect(guide.diagram.sources.length).toBeGreaterThanOrEqual(3);
      expect(guide.boundaries.length).toBeGreaterThanOrEqual(guide.nativeConnectors.length);
      expect(guide.limitations.length).toBeGreaterThanOrEqual(4);
      expect(guide.faqs.length).toBeGreaterThanOrEqual(3);
      expect(guide.relatedRoutes.length).toBeGreaterThan(0);
      expect(guide.cta.href).toBe('/sign-up');
    }
  });

  it('keeps every claimed guide connector inside the native capability set', () => {
    expect(NATIVE_EDITORIAL_PROVIDERS).toEqual([
      'GitHub',
      'Linear',
      'Google Drive',
      'Monday.com',
      'Slack',
      'Sentry',
    ]);
    const nativeProviders = new Set<string>(NATIVE_EDITORIAL_PROVIDERS);
    const captureSurfaces = new Set<string>(EDITORIAL_CAPTURE_SURFACES);
    const claimedSources = new Set([...nativeProviders, ...captureSurfaces]);

    for (const guide of EDITORIAL_GUIDES) {
      for (const connector of guide.nativeConnectors) {
        expect(claimedSources.has(connector)).toBe(true);
      }
      expect(
        guide.boundaries
          .filter((boundary) => claimedSources.has(boundary.provider))
          .map((boundary) => boundary.provider),
      ).toEqual(guide.nativeConnectors);
    }
  });

  it('states Telegram capture and command boundaries in the Telegram guides', () => {
    const summaryBot = findEditorialGuide('telegram-summary-bot-for-work-groups');
    const vsSlack = findEditorialGuide('telegram-vs-slack-for-work');
    expect(summaryBot).toBeDefined();
    expect(vsSlack).toBeDefined();
    const summaryText = JSON.stringify(summaryBot);
    const vsText = JSON.stringify(vsSlack);

    expect(summaryBot?.title).toBe('How to set up a Telegram summary bot for work groups');
    expect(summaryBot?.shortTitle).toBe('Telegram work-group capture');
    expect(summaryText).toContain('no /summary command');
    expect(summaryText).toContain(
      'After /link, send a new message and confirm it appears on the timeline.',
    );
    expect(summaryText).toContain('after the bot joins and the group is linked');
    expect(summaryText).toContain(
      'Telegram channels cannot be bound. Telegram’s AI summaries of channel posts stay in Telegram.',
    );
    expect(summaryText).toContain('cannot revise or approve them, or change canonical records');
    expect(summaryText).toContain('Illustrative recap: Acme launch group');
    expect(summaryText).not.toContain('Illustrative recap — Acme launch group');
    expect(summaryText).toContain('channel posts and Instant View');
    expect(summaryText).toContain('workspace daily update');
    expect(summaryText).not.toContain('the group summary');
    expect(summaryText).not.toContain('WhatsApp');
    expect(summaryText).not.toMatch(/works today/i);
    expect(vsText).toContain('/integrations/telegram');
    expect(vsText).toContain('does not replace either app');
    expect(vsText).toContain('workspace daily update');
    expect(vsText).toContain('Telegram’s mobile and voice-message features');
    expect(vsText).toContain('Illustrative brief: Acme launch');
    expect(vsText).not.toContain('Illustrative brief — Acme launch');
    expect(vsText).not.toContain('WhatsApp');
    expect(vsText).not.toMatch(/works today/i);
    expect(vsText).not.toMatch(/\bCRM\b/);
    const guidesIndex = EDITORIAL_MACHINE_SUMMARIES.find((entry) => entry.route === GUIDES_ROUTE);
    expect(guidesIndex?.summary).toBe(
      'Practical guides and templates for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, engineering reports and incident reviews.',
    );
  });

  it('uses a plain-language name for the public explanation', () => {
    expect(EDITORIAL_PUBLICATION_NAME).toBe('How Timeline works');
  });

  it('keeps Drive guidance within captured-change coverage', () => {
    const guide = findEditorialGuide('search-slack-and-google-drive-together');
    const text = JSON.stringify(guide);
    expect(text).toContain('historical files are not enumerated');
    expect(text).toContain('baseline without writing an event');
    expect(text).toContain('CRM-relevant');
    expect(text).toContain('20 MB');
    expect(text).not.toContain('Supported file snapshots');
  });

  it('states native timing and branch boundaries in the affected guides', () => {
    const weeklyGuide = findEditorialGuide(
      'weekly-engineering-updates-from-slack-linear-and-github',
    );
    const incidentGuide = findEditorialGuide(
      'connect-sentry-incidents-to-releases-discussions-and-fixes',
    );

    expect(JSON.stringify(weeklyGuide)).toContain('default branch');
    expect(JSON.stringify(incidentGuide)).toContain('last-seen');
    expect(JSON.stringify(incidentGuide)).toContain('default branch');
  });
});
