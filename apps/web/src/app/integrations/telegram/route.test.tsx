import { expect } from '@timeline/test-support';
import { describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import TelegramIntegrationRoutePage from '@/app/integrations/telegram/page';
import { TELEGRAM_PAGE } from '@/components/marketing/integrations/telegram-content';

describe('Telegram integration route', () => {
  it('renders the drafted Telegram capture page without claiming a silent account sync', () => {
    const html = renderToStaticMarkup(<TelegramIntegrationRoutePage />);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(TELEGRAM_PAGE.title);
    expect(html).toContain('data-telegram-integration');
    expect(html).toContain('Start free');
    expect(html).toContain(TELEGRAM_PAGE.captured);
    expect(html).toContain(TELEGRAM_PAGE.boundary);
    expect(html).toContain(TELEGRAM_PAGE.dailyUpdate);
    expect(html).toContain('href="/guides/telegram-summary-bot-for-work-groups"');
    expect(html).toContain('How to bind a Telegram work group');
    expect(html).toContain('href="/guides/automate-daily-team-updates-in-slack"');
    expect(html).toContain('Automate daily team updates');
    expect(html).not.toMatch(/WhatsApp|Slack Connect|passive account-history sync is/iu);
    expect(html).toContain('Telegram is not a passive account-history sync');
    expect(html).toContain('Plain text in a direct chat asks the agent');
    expect(html).not.toContain('Plain-text questions in a direct chat ask the agent');
    expect(html).not.toContain('explicit notes and supported media can still be captured');
    expect(html).toContain('data-screenshot-file="17-timeline-voice-dark.png"');
    expect(html).toContain('data-screenshot-present="true"');
    expect(html).not.toContain('Screenshot placeholder');
  });
});
