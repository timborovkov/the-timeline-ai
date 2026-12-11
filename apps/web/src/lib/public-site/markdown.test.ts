import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { FAQ_HUB } from '@/components/marketing/faq/content';
import { USE_CASE_HUB, findUseCase } from '@/components/marketing/use-cases/content';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { documentHasMarkdownTwin, renderPublicDocumentMarkdown } from '@/lib/public-site/markdown';
import { markdownAlternateForPath } from '@/lib/public-site/markdown-alternate';
import {
  htmlMarkdownAlternatePath,
  htmlPathFromMarkdownPath,
  markdownTwinPath,
  publicDiscoveryRewritePath,
} from '@/lib/public-site/markdown-path';

describe('public markdown twins', () => {
  it('maps HTML public pages to .md twins and rewrites them onto /md', () => {
    expect(markdownTwinPath('/pricing')).toBe('/pricing.md');
    expect(markdownTwinPath('/use-cases/work-history')).toBe('/use-cases/work-history.md');
    expect(markdownTwinPath('/faq')).toBe('/faq.md');
    expect(markdownTwinPath('/')).toBeNull();
    expect(markdownTwinPath('/agents/setup.md')).toBeNull();
    expect(htmlPathFromMarkdownPath('/pricing.md')).toBe('/pricing');
    expect(htmlPathFromMarkdownPath('/use-cases/work-history.md')).toBe('/use-cases/work-history');
    expect(publicDiscoveryRewritePath('/pricing.md')).toBe('/md/pricing');
    expect(publicDiscoveryRewritePath('/use-cases/work-history.md')).toBe(
      '/md/use-cases/work-history',
    );
    expect(publicDiscoveryRewritePath('/.well-known/llms.txt')).toBe('/llms.txt');
    expect(publicDiscoveryRewritePath('/agents/setup.md')).toBeNull();
    expect(htmlMarkdownAlternatePath('/pricing')).toBe('/pricing.md');
    expect(htmlMarkdownAlternatePath('/')).toBeNull();
    expect(markdownAlternateForPath('/pricing')).toBe('/pricing.md');
    expect(markdownAlternateForPath('/use-cases/work-history')).toBeNull();
    expect(markdownTwinPath('/guides/telegram-summary-bot-for-work-groups')).toBe(
      '/guides/telegram-summary-bot-for-work-groups.md',
    );
    expect(markdownTwinPath('/guides/what-is-a-company-brain')).toBe(
      '/guides/what-is-a-company-brain.md',
    );
    expect(markdownTwinPath('/guides/shared-team-memory-for-claude-code')).toBe(
      '/guides/shared-team-memory-for-claude-code.md',
    );
    expect(markdownTwinPath('/guides/decision-log-template')).toBe(
      '/guides/decision-log-template.md',
    );
    expect(markdownAlternateForPath('/guides/decision-log-template')).toBe(
      '/guides/decision-log-template.md',
    );
    expect(markdownAlternateForPath('/guides/telegram-summary-bot-for-work-groups')).toBe(
      '/guides/telegram-summary-bot-for-work-groups.md',
    );
    expect(markdownAlternateForPath('/integrations/notion')).toBe('/integrations/notion.md');
    expect(markdownAlternateForPath('/integrations/jira')).toBeNull();
    expect(markdownAlternateForPath('/integrations/attio')).toBeNull();
    expect(markdownAlternateForPath('/integrations/pipedrive')).toBeNull();
    expect(markdownAlternateForPath('/')).toBeNull();
  });

  it('renders registry copy for HTML pages and skips machine documents', () => {
    const pricing = PUBLIC_DOCUMENT_REGISTRY.get('/pricing');
    if (!pricing) throw new Error('pricing document missing');
    expect(documentHasMarkdownTwin(pricing)).toBe(true);
    const markdown = renderPublicDocumentMarkdown(pricing, 'https://thetimeline.cc');
    expect(markdown).toContain('# Pricing');
    expect(markdown).toContain(pricing.description);
    expect(markdown).toContain('HTML: https://thetimeline.cc/pricing');
    expect(markdown).toContain('What counts as a paid member?');
    expect(markdown).not.toContain('seamless');
    expect(markdown).not.toContain('Answers from the Pricing page');

    const setup = PUBLIC_DOCUMENT_REGISTRY.get('/agents/setup.md');
    if (!setup) throw new Error('setup document missing');
    expect(documentHasMarkdownTwin(setup)).toBe(false);
  });

  it('rebases first-party URLs onto the configured origin and keeps external citations', () => {
    const agents = PUBLIC_DOCUMENT_REGISTRY.get('/help/agents');
    if (!agents) throw new Error('help/agents document missing');
    const siteUrl = 'https://preview.example.test';
    const markdown = renderPublicDocumentMarkdown(agents, siteUrl);
    expect(markdown).toContain(`HTML: ${siteUrl}/help/agents`);
    expect(markdown).toContain(`${siteUrl}/agents/setup.md`);
    expect(markdown).toContain(
      'https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-codex',
    );
    expect(markdown).not.toContain('https://thetimeline.cc/');
  });

  it('mirrors visible page headings for use-case and FAQ twins', () => {
    const workHistory = PUBLIC_DOCUMENT_REGISTRY.get('/use-cases/team-daily-log');
    if (!workHistory) throw new Error('work-history document missing');
    const workHistoryMarkdown = renderPublicDocumentMarkdown(workHistory, 'https://thetimeline.cc');
    const workHistoryCopy = findUseCase('team-daily-log');
    if (!workHistoryCopy) throw new Error('work-history copy missing');

    expect(workHistoryMarkdown).toContain('# Catch up on what changed while you were away.');
    expect(workHistoryMarkdown).toContain(workHistoryCopy.summary);
    expect(workHistoryMarkdown).toContain('## Keep the team in the loop.');
    expect(workHistoryMarkdown).toContain('## What to know');
    expect(workHistoryMarkdown).toContain('## Common questions.');
    expect(workHistoryMarkdown).not.toContain('# See what you worked on this week');
    expect(workHistoryMarkdown).not.toContain('## Direct answer');
    expect(workHistoryMarkdown).not.toContain('## How it works');
    expect(workHistoryMarkdown).not.toContain('## Boundary');
    expect(workHistoryMarkdown).not.toContain(workHistoryCopy.seoDescription);
    const questions = workHistoryMarkdown.split('## Common questions.')[1] ?? '';
    for (const faq of workHistoryCopy.faqs) {
      const line = `- ${faq.question} ${faq.answer}`;
      expect(questions).toContain(line);
      expect(questions.split(line).length - 1).toBe(1);
    }

    const hub = PUBLIC_DOCUMENT_REGISTRY.get('/use-cases');
    if (!hub) throw new Error('use-cases hub document missing');
    const hubMarkdown = renderPublicDocumentMarkdown(hub, 'https://thetimeline.cc');
    expect(hubMarkdown).toContain(`# ${USE_CASE_HUB.title}`);
    expect(hubMarkdown).toContain(`## ${USE_CASE_HUB.directoryHeading}`);
    expect(hubMarkdown).not.toContain('## Ways to keep up with work');

    const faq = PUBLIC_DOCUMENT_REGISTRY.get('/faq');
    if (!faq) throw new Error('faq document missing');
    const faqMarkdown = renderPublicDocumentMarkdown(faq, 'https://thetimeline.cc');
    expect(faqMarkdown).toContain(`# ${FAQ_HUB.title}`);
    expect(faqMarkdown).toContain(FAQ_HUB.summary);
    expect(faqMarkdown).not.toContain(FAQ_HUB.seoDescription);
  });
});
