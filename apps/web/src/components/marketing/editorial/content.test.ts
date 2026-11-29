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
  guideHasSourceCards,
} from '@/components/marketing/editorial/content';
import { moreList } from '@/components/marketing/editorial-more';

describe('editorial content model', () => {
  it('exports stable canonical routes and machine-readable summaries', () => {
    expect(EDITORIAL_PUBLICATION_NAME).toBe('How Timeline works');
    expect(EDITORIAL_CANONICAL_ROUTES).toEqual([
      HOW_IT_WORKS_ROUTE,
      GUIDES_ROUTE,
      ...EDITORIAL_GUIDES.map((guide) => guide.route),
    ]);
    expect(EDITORIAL_CANONICAL_ROUTES).toEqual(
      expect.arrayContaining([
        GUIDE_ROUTES.telegramSummaryBot,
        GUIDE_ROUTES.telegramVsSlack,
        GUIDE_ROUTES.decisionLog,
        GUIDE_ROUTES.companyBrain,
        GUIDE_ROUTES.claudeCodeMemory,
      ]),
    );
    expect(new Set(EDITORIAL_CANONICAL_ROUTES).size).toBe(EDITORIAL_CANONICAL_ROUTES.length);
    expect(EDITORIAL_MACHINE_SUMMARIES).toHaveLength(EDITORIAL_CANONICAL_ROUTES.length);
    expect(EDITORIAL_MACHINE_SUMMARIES.every((entry) => entry.summary.length > 80)).toBe(true);
  });

  it('publishes substantial walkthroughs', () => {
    expect(EDITORIAL_GUIDES.length).toBeGreaterThanOrEqual(12);
    expect(EDITORIAL_GUIDES.map((guide) => guide.route)).toEqual(
      expect.arrayContaining([
        GUIDE_ROUTES.telegramSummaryBot,
        GUIDE_ROUTES.telegramVsSlack,
        GUIDE_ROUTES.decisionLog,
        GUIDE_ROUTES.companyBrain,
        GUIDE_ROUTES.claudeCodeMemory,
      ]),
    );

    for (const guide of EDITORIAL_GUIDES) {
      expect(findEditorialGuide(guide.slug)).toBe(guide);
      expect(guide.answer.checklist.length).toBeGreaterThanOrEqual(4);
      expect(guide.comparison.columns.length).toBeGreaterThanOrEqual(2);
      expect(guide.comparison.rows.length).toBeGreaterThanOrEqual(3);
      for (const row of guide.comparison.rows) {
        expect(row.cells).toHaveLength(guide.comparison.columns.length);
      }
      expect(guide.workflowHeading.length).toBeGreaterThan(0);
      expect(guide.contextHeading.length).toBeGreaterThan(0);
      if (guide.exampleTable) {
        expect(guide.exampleTable.columns.length).toBeGreaterThanOrEqual(5);
        expect(guide.exampleTable.rows.length).toBeGreaterThanOrEqual(3);
        for (const row of guide.exampleTable.rows) {
          expect(row).toHaveLength(guide.exampleTable.columns.length);
        }
      }
      expect(guide.screenshots?.length).toBeGreaterThan(0);
      expect(guide.workflow.length).toBeGreaterThanOrEqual(5);
      expect(guide.diagram.sources.length).toBeGreaterThanOrEqual(3);
      expect(guide.boundaries.length).toBeGreaterThanOrEqual(guide.nativeConnectors.length);
      expect(guide.limitations.length).toBeLessThanOrEqual(2);
      expect(guide.faqs.length).toBeGreaterThanOrEqual(2);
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
    expect(summaryText).toContain('Telegram channels cannot be bound');
    expect(summaryText).toContain(
      'Anyone in the group can /ask, even before linking a Timeline account',
    );
    expect(summaryText).toContain('Sources to the answer');
    expect(summaryText).toContain('channel posts and Instant View');
    expect(summaryText).toContain(
      'The Timeline bot answers /ask in the bound group from captured messages and voice notes.',
    );
    expect(summaryText).not.toMatch(/illustrative|not a live|example only|fictional team/i);
    expect(summaryText).toContain('workspace daily update');
    expect(summaryBot?.ctaSourceIntent).toBe('telegram');
    expect(summaryBot?.contextHeading).toBe('Work is lost in busy Telegram groups.');
    expect(summaryBot?.comparison.columns).toEqual(['Channel recap', 'The Timeline']);
    expect(summaryBot?.illustration?.kind).toBe('telegram-group');
    expect(summaryBot?.limitations).toEqual([]);
    expect(summaryText).not.toContain('the group summary');
    expect(summaryText).not.toContain('WhatsApp');
    expect(summaryText).not.toMatch(/works today/i);
    expect(vsSlack?.nativeConnectors).toEqual(['Telegram', 'Slack']);
    expect(vsSlack?.title).toBe(
      'Telegram or Slack for work? Keep both, with one record of the work',
    );
    expect(vsSlack?.seoTitle).toBe('Telegram vs Slack for work');
    expect(vsSlack?.summary).toBe(
      "Most teams don't have to choose. Keep people in the app they already use, and let The Timeline keep one record across both.",
    );
    expect(vsText).not.toMatch(/does not replace/iu);
    expect(vsSlack?.summary).not.toContain(vsSlack?.answer.title);
    expect(vsSlack?.summary).not.toContain('Neither app is better');
    expect(vsText).toContain('workspace daily update');
    expect(vsText).toContain('mobile and desktop messenger');
    expect(vsText).toContain('Sources to the answer');
    expect(vsText).not.toMatch(/illustrative|not a live|example only|fictional team/i);
    expect(vsSlack?.ctaSourceIntent).toBe('telegram');
    expect(vsText).not.toContain('WhatsApp');
    expect(vsText).not.toMatch(/works today/i);
    expect(vsText).not.toMatch(/\bCRM\b/);
    const guidesIndex = EDITORIAL_MACHINE_SUMMARIES.find((entry) => entry.route === GUIDES_ROUTE);
    expect(guidesIndex?.summary).toBe(
      'Practical guides for daily updates, action items, project handovers, Slack recaps, Telegram work-group capture, decision logs, company brain, shared agent memory, engineering reports and incident reviews.',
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
    expect(text).toContain('selected relevant changes');
    expect(text).toContain('Selected edits');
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

  it('keeps new SEO guides and Slack refreshes inside product truth', () => {
    const decisionLog = findEditorialGuide('decision-log-template');
    const companyBrain = findEditorialGuide('what-is-a-company-brain');
    const claudeCode = findEditorialGuide('shared-team-memory-for-claude-code');
    const dailyUpdates = findEditorialGuide('automate-daily-team-updates-in-slack');
    const slackSummaries = findEditorialGuide('summarize-slack-channels');
    const copy = JSON.stringify({ decisionLog, companyBrain, claudeCode });

    expect(copy).not.toContain('—');
    expect(copy).not.toMatch(/seamless|unlock|supercharge|works today/iu);
    expect(copy).not.toMatch(/\bCRM\b/);
    expect(copy).not.toMatch(/small team|team size|for teams of/iu);

    expect(decisionLog?.seoTitle).toBe(
      'Decision log template: why keep one and how to keep it current',
    );
    expect(decisionLog?.title).toBe('Why keep a decision log, and how to keep it current');
    expect(decisionLog?.summary).toContain('Keep a decision log so the next person can see');
    expect(JSON.stringify(decisionLog)).toContain('nobody updates them');
    expect(JSON.stringify(decisionLog)).toContain('Log a row when a choice is settled');
    expect(JSON.stringify(decisionLog)).toContain('draft, proposed, accepted, and rejected');
    expect(JSON.stringify(decisionLog)).toContain('what did we decide about X and why');
    expect(JSON.stringify(decisionLog)).toContain('Notion');
    expect(JSON.stringify(decisionLog)).toContain('HubSpot');
    expect(JSON.stringify(decisionLog)).toContain('Approvals');
    expect(JSON.stringify(decisionLog)).toContain('Sources to the answer');
    expect(JSON.stringify(decisionLog)).toContain('Decision log versus ADR');
    expect(JSON.stringify(decisionLog)).not.toContain('who may decide');
    expect(JSON.stringify(decisionLog)).not.toMatch(
      /illustrative|not a live|example only|fictional team|not customer data/i,
    );
    expect(decisionLog?.exampleTable?.columns).toEqual([
      'Decision',
      'Date',
      'Owner',
      'Rationale',
      'Alternatives',
      'Source',
      'Status',
    ]);
    expect(decisionLog?.fields?.items.map((item) => item.label)).toEqual([
      'Decision',
      'Date',
      'Owner',
      'Rationale',
      'Alternatives',
      'Source',
      'Status',
    ]);
    expect(JSON.stringify(decisionLog)).not.toMatch(
      /Reusable template|Copy the template|one-sentence choice|\[date\]|\[name\]/u,
    );
    expect(JSON.stringify(decisionLog)).not.toMatch(/\bCRM\b/);
    expect(JSON.stringify(companyBrain)).toContain('not a wiki and not a search layer');
    expect(JSON.stringify(companyBrain)).toContain('every company should have a brain');
    expect(JSON.stringify(companyBrain)).toContain('/compare/the-timeline-vs-gbrain');
    expect(JSON.stringify(companyBrain)).toContain('/compare/the-timeline-vs-granola');
    expect(JSON.stringify(companyBrain)).not.toContain('facts.md');
    expect(JSON.stringify(companyBrain)).not.toContain('gbrain sync');
    expect(JSON.stringify(companyBrain)).toContain(
      'instead of relying on people writing those docs',
    );
    expect(JSON.stringify(claudeCode)).toContain('Uncheck it for a read-only grant');
    expect(JSON.stringify(claudeCode)).toContain('consenting member');
    expect(JSON.stringify(dailyUpdates)).toContain('Team → General → Digest destinations');
    expect(JSON.stringify(dailyUpdates)).toContain('async standup');
    expect(JSON.stringify(dailyUpdates)).toContain('Slack channel');
    expect(JSON.stringify(dailyUpdates)).toContain('Slack DM');
    expect(JSON.stringify(dailyUpdates)).toContain('Telegram group');
    expect(JSON.stringify(dailyUpdates)).toContain('Telegram DM');
    expect(JSON.stringify(dailyUpdates)).toContain('email');
    expect(JSON.stringify(dailyUpdates)).toContain('conversation summaries');
    expect(JSON.stringify(dailyUpdates)).toContain('Recaps');
    expect(JSON.stringify(dailyUpdates)).not.toContain('Slack AI summary');
    expect(JSON.stringify(slackSummaries)).toContain('Summarize channel');
    expect(JSON.stringify(slackSummaries)).toContain('Summarize conversation');
    expect(JSON.stringify(slackSummaries)).toContain('conversation summaries');
    expect(JSON.stringify(slackSummaries)).toContain('Business+');
    expect(JSON.stringify(slackSummaries)).toContain('sidebar');
    expect(JSON.stringify(slackSummaries)).not.toContain('Slack AI summary');
    expect(JSON.stringify(slackSummaries)).not.toContain(
      'conversation menu and choose the Slack recap',
    );
  });

  it('gives each overlapping question one owner', () => {
    const telegramBindOwner = 'telegram-summary-bot-for-work-groups';
    const slackRecapOwner = 'summarize-slack-channels';
    const telegramBind = findEditorialGuide(telegramBindOwner);
    const slackRecap = findEditorialGuide(slackRecapOwner);

    expect(JSON.stringify(telegramBind)).toContain('/link <token>');
    expect(JSON.stringify(telegramBind)).toContain('Tokens expire in 15 minutes');
    expect(JSON.stringify(slackRecap)).toContain('Summarize channel');

    for (const guide of EDITORIAL_GUIDES) {
      const text = JSON.stringify(guide);
      if (guide.slug !== telegramBindOwner) {
        expect(text).not.toContain('/link <token>');
        expect(text).not.toContain('Tokens expire in 15 minutes');
      }
      if (guide.slug !== slackRecapOwner) {
        expect(text).not.toContain('Summarize channel');
      }
    }

    const dailyUpdates = findEditorialGuide('automate-daily-team-updates-in-slack');
    const vsSlack = findEditorialGuide('telegram-vs-slack-for-work');
    const decisionLog = findEditorialGuide('decision-log-template');
    const companyBrain = findEditorialGuide('what-is-a-company-brain');
    expect(JSON.stringify(dailyUpdates?.workflow)).toContain('/guides/summarize-slack-channels');
    expect(JSON.stringify(vsSlack?.workflow)).toContain(
      '/guides/telegram-summary-bot-for-work-groups',
    );
    expect(JSON.stringify(decisionLog?.workflow)).toContain('/how-it-works');
    expect(JSON.stringify(companyBrain?.workflow)).toContain('/how-it-works');
  });

  it('folds single-source capture facts into a setup step instead of a one-card grid', () => {
    const singleSourceGuides = EDITORIAL_GUIDES.filter((guide) => !guideHasSourceCards(guide));
    expect(singleSourceGuides.map((guide) => guide.slug)).toEqual([
      'telegram-summary-bot-for-work-groups',
    ]);

    for (const guide of singleSourceGuides) {
      const workflowText = JSON.stringify(guide.workflow);
      expect(workflowText).toContain('bound work group only');
      expect(workflowText).toContain('Files, images, audio, and voice notes');
      for (const boundary of guide.boundaries) {
        for (const item of moreList(boundary.more)) {
          expect(workflowText).toContain(item.href);
          expect(workflowText).toContain(item.label);
        }
      }
    }

    for (const slug of [
      'telegram-vs-slack-for-work',
      'decision-log-template',
      'what-is-a-company-brain',
    ] as const) {
      const guide = findEditorialGuide(slug);
      expect(guide).toBeDefined();
      if (!guide) continue;
      expect(guideHasSourceCards(guide)).toBe(true);
      expect(guide.cta.title.length).toBeGreaterThan(0);
      expect(guide.cta.body.length).toBeGreaterThan(0);
    }
  });

  it('keeps every remaining guide inside the public copy rules', () => {
    for (const guide of EDITORIAL_GUIDES) {
      const text = JSON.stringify(guide);
      expect(text).not.toMatch(/works today/i);
      expect(text).not.toMatch(/seamless|unlock|supercharge/iu);
      expect(text).not.toMatch(/small team|team size|for teams of/iu);
      expect(text).not.toMatch(/illustrative|not a live|example only|fictional team/i);
      if (guide.slug !== 'search-slack-and-google-drive-together') {
        expect(text).not.toMatch(/\bCRM\b/);
      }
    }
  });
});
