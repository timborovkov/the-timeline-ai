import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

import { GET } from '@/app/md/[[...path]]/route';
import { PUBLIC_DOCUMENT_REGISTRY } from '@/lib/public-site/documents';
import { PUBLIC_MARKDOWN_HEADERS } from '@/lib/public-site/markdown';

const ENV_BACKUP = { ...process.env };

afterEach(() => {
  process.env = { ...ENV_BACKUP };
});

async function getTwin(path: string[]) {
  return GET(new Request('https://thetimeline.cc/md/' + path.join('/')), {
    params: Promise.resolve({ path }),
  });
}

describe('public markdown twin route', () => {
  it('serves registry markdown for public pages', async () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';
    const pricing = PUBLIC_DOCUMENT_REGISTRY.get('/pricing');
    if (!pricing) throw new Error('pricing document missing');
    const response = await getTwin(['pricing']);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe(PUBLIC_MARKDOWN_HEADERS['content-type']);
    const body = await response.text();
    expect(body).toContain('# Pricing');
    expect(body).toContain(pricing.description);
  });

  it('serves nested use-case and FAQ twins', async () => {
    process.env.AUTH_URL = 'https://thetimeline.cc';
    const history = await getTwin(['use-cases', 'team-daily-log']);
    expect(history.status).toBe(200);
    const historyBody = await history.text();
    expect(historyBody).toContain('# Catch up on what changed while you were away.');
    expect(historyBody).toContain('do not record hours');
    expect(historyBody).not.toContain('# See what you worked on this week');
    expect(historyBody).not.toContain('## Direct answer');

    const decisionLog = await getTwin(['guides', 'decision-log-template']);
    expect(decisionLog.status).toBe(200);
    expect(await decisionLog.text()).toContain('Choice: Hold the customer launch');

    const telegramSummary = await getTwin(['guides', 'telegram-summary-bot-for-work-groups']);
    expect(telegramSummary.status).toBe(200);
    expect(await telegramSummary.text()).toContain('no /summary command');

    const companyBrain = await getTwin(['guides', 'what-is-a-company-brain']);
    expect(companyBrain.status).toBe(200);
    expect(await companyBrain.text()).toContain(
      'A shared place for the context your team and its agents need',
    );

    const claudeMemory = await getTwin(['guides', 'shared-team-memory-for-claude-code']);
    expect(claudeMemory.status).toBe(200);
    expect(await claudeMemory.text()).toContain('disable capture if the agent should only read');

    const faq = await getTwin(['faq']);
    expect(faq.status).toBe(200);
    const faqBody = await faq.text();
    expect(faqBody).toContain('# Common questions.');
    expect(faqBody).toContain('How do I connect an AI agent to Slack?');
    expect(faqBody).toContain('https://thetimeline.cc/pricing');
    expect(faqBody).not.toContain('Answers from the Pricing page');
    expect(faqBody).not.toContain(
      'Answers about pricing, evidence, and use cases, taken from those pages.',
    );
  });

  it.each([
    [['features'], '/how-it-works.md'],
    [['use-cases', 'work-history'], '/use-cases/team-daily-log.md'],
    [['solutions', 'client-project-handoffs'], '/use-cases/onboarding-and-repeat-questions.md'],
  ])(
    'redirects retired Markdown pages without keeping duplicate content: %j',
    async (path, destination) => {
      const response = await getTwin(path);
      expect(response.status).toBe(308);
      expect(response.headers.get('location')).toBe(destination);
      const next = await getTwin(destination.slice(1, -3).split('/'));
      expect(next.status).toBe(200);
    },
  );

  it('returns 404 for unknown or machine documents', async () => {
    expect((await getTwin(['not-a-page'])).status).toBe(404);
    expect((await getTwin(['agents', 'setup.md'])).status).toBe(404);
  });
});
