import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

// Test environment: happy-dom

const { cleanup, render, screen } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { renderToStaticMarkup } = await import('react-dom/server');

const { resetPublicSessionCache, setPublicSessionCache } = await import('@/lib/public-session');
const { TIMELINE_AGENT_SETUP_COMMAND } = await import('@/components/marketing/copy');
const { PUBLIC_DEMO_STORY } = await import('@/components/marketing/public-demo-story');
const { default: LandingPage } = await import('@/app/(landing)/page');

describe('LandingPage', () => {
  afterEach(() => {
    cleanup();
    resetPublicSessionCache();
  });

  it('keeps the animated source graphic, agent setup prompt and tour together in the hero', () => {
    const { container } = render(<LandingPage />);
    const hero = container.querySelector('[data-scene="01-claim"]');
    const prompts = container.querySelectorAll('[data-agent-setup]');
    expect(prompts).toHaveLength(1);
    expect(hero?.querySelector('[data-agent-setup]')).toBe(prompts[0]);
    expect(prompts[0]?.querySelector('code')?.textContent).toBe(TIMELINE_AGENT_SETUP_COMMAND);
    expect(prompts[0]?.querySelector('button[aria-label="Copy setup command"]')).toBeTruthy();
    expect(prompts[0]?.querySelectorAll('li')).toHaveLength(3);
    expect(hero?.querySelector('a[href="/product-tour"]')?.textContent).toBe('Take the tour');
    expect(hero?.querySelectorAll('[data-hero-flow-path="ingest"]')).toHaveLength(9);
  });

  it('states connector capabilities without inventing a connector destination', () => {
    const html = renderToStaticMarkup(<LandingPage />);

    for (const connector of ['GitHub', 'Linear', 'Google Drive', 'Monday.com', 'Slack', 'Sentry']) {
      expect(html).toContain(connector);
    }

    expect(html).toContain('Built from work already happening.');
    expect(html).toContain('Choose the channels and tools to connect');
    expect(html).toContain('Timeline keeps the transcript beside the original audio.');
    expect(html).toContain('Telegram');
    expect(html).toContain('Email forwarding');
    expect(html).not.toContain('Connected tools');
    expect(html).not.toContain('Sync selected records.');
    expect(html).not.toContain('Two ways in');
    expect(html).toContain('Ingest webhooks');
    expect(html).not.toContain('Admin setup needed');
    expect(html).not.toContain('use enabled custom MCP tools when you ask a question');
    expect(html).not.toMatch(
      /Capture contract|Deliberate capture|Provider record sync|Available here|MCP is live approved access/u,
    );
    for (const surface of ['Telegram', 'Slack', 'Email forwarding', 'Meeting transcripts']) {
      expect(html).toContain(surface);
    }
    expect(html).not.toContain('Future connector pages remain unindexed');
    expect(html).toContain('href="/integrations"');
    for (const slug of ['github', 'linear', 'google-drive', 'monday', 'slack', 'sentry']) {
      expect(html).toContain(`href="/integrations/${slug}"`);
    }
  });

  it('renders the product, problem, workflow, and trust contract without implying passive capture', () => {
    const html = renderToStaticMarkup(<LandingPage />);

    expect(html).toContain('Start with a decision your team keeps explaining.');
    expect(html).toContain('Connect a source and ask about the work happening there.');
    expect(html).toContain('Connectors give your agent sources to investigate.');
    expect(html).toContain('Timeline maintains the decisions, progress and history it can reuse.');
    expect(html).toContain('Search by person, project or source.');
    expect(html).toContain('The agent starts from maintained memory.');
    expect(html).toContain('Where does the pilot stand, and what still needs to happen?');
    for (const action of [
      'Understand why the plan changed',
      'Check a decision’s sources',
      'Get background for the next task',
    ]) {
      expect(html).toContain(`${action}</h3>`);
    }
    expect(html).not.toMatch(/automatically (?:injects?|loads?|adds?) context/iu);
    expect(html).not.toMatch(/\d+% (?:less|faster|fewer)/u);
    expect(html).toContain('source-available GitHub repo');
    expect(html).toContain('managed on-premise deployment');
    expect(html).toContain('href="/trust#deployment"');
    expect(html).toContain('Projects, tasks, people and boards are ways to use the same memory.');
    expect(html).toContain('Organise the memory around your work.');
    for (const record of ['Tasks', 'People', 'Projects', 'Companies', 'Deals']) {
      expect(html).toContain(`${record}</h3>`);
    }
    expect(html).not.toContain('update themselves');
    expect(html).toContain('Ingest webhooks');
    expect(html).not.toContain('A direct chat asks the agent');
    expect(html).not.toContain('Connected, not used in this answer');
    expect(html).not.toContain('Sentry is connected, but unused in this answer.');
    expect(html).not.toContain('Timeline watches the tools');
    expect(html).not.toMatch(/captures? (?:all|every) (?:chat|conversation|message)/iu);
  });

  it('keeps signed-out calls to action on public pages or the real account conversion path', () => {
    const html = renderToStaticMarkup(<LandingPage />);

    expect(html.match(/href="\/sign-up"/g)).toHaveLength(3);
    expect(html).toContain('data-public-analytics-cta="try_project"');
    expect(html).toContain('data-public-analytics-cta="start_free"');
    expect(html).toContain('href="/product-tour"');
    expect(html).toContain('Take the tour');
    expect(html).toContain('data-public-analytics-cta="sign_in"');
    expect(html).toContain('data-public-analytics-cta="contact_support"');
    expect(html).toContain('href="/how-it-works"');
    expect(html).not.toContain('<video');
    expect(html).not.toMatch(/watch (?:the )?demo|interactive demo/iu);
    expect(html).not.toMatch(/href="(?:\/(?:app\/)?demo|\/workspace\/demo|https?:\/\/t\.me\/)/u);
    expect(html).not.toMatch(/href="\/(?:app\/)?(?:seed|acme)(?:\/|"|\?)/iu);
  });

  it('keeps the marketing page browsable for signed-in users with dashboard CTAs', () => {
    setPublicSessionCache({ status: 'signed-in' });
    render(<LandingPage />);

    expect(screen.getByRole('link', { name: 'Go to dashboard' }).getAttribute('href')).toBe('/app');
    expect(screen.getByRole('link', { name: 'Open your Timeline' }).getAttribute('href')).toBe(
      '/app',
    );
    expect(
      screen
        .getAllByRole('link', { name: 'Dashboard' })
        .every((link) => link.getAttribute('href') === '/app'),
    ).toBe(true);
    expect(
      screen
        .getAllByRole('link')
        .some((link) => link.getAttribute('data-public-analytics-cta') === 'open_dashboard'),
    ).toBe(true);
    expect(screen.queryByText('Create team')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Try one real project' })).toBeNull();
  });

  it('moves keyboard focus to main when the landing skip link is activated', async () => {
    const user = userEvent.setup();

    render(<LandingPage />);

    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    const main = screen.getByRole('main');
    skipLink.focus();

    await user.keyboard('{Enter}');

    expect(main.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(main);
    expect(skipLink.className).toContain('focus:z-[90]');
  });

  it('links each rollout outcome and answer citation to its corresponding inline evidence', () => {
    const { container } = render(<LandingPage />);
    const block = container.querySelector('#answer');
    const ledger = screen.getByRole('region', { name: 'Sources behind this answer' });
    expect(screen.getByRole('main').querySelector('aside')).toBeNull();
    expect(block?.querySelector('dialog')).toBeNull();
    expect(ledger.querySelector('button, a, details')).toBeNull();
    expect(block?.querySelector('a[href^="#login-source-"]')).toBeNull();
    const chart = screen.getByRole('figure', { name: 'The pilot by Friday' });
    for (const event of PUBLIC_DEMO_STORY.landing.events) {
      expect(chart.querySelector(`a[href="#login-source-${event.id}"]`)).toBeTruthy();
      expect(document.getElementById(`login-source-${event.id}`)?.tabIndex).toBe(-1);
      expect(block?.querySelector(`a[href="#answer-evidence-${event.id}"]`)).toBeTruthy();
      expect(document.getElementById(`answer-evidence-${event.id}`)?.textContent).toContain(
        event.detail,
      );
      expect(ledger.textContent).toContain(event.detail);
    }
  });
});
