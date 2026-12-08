import { expect } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

// Test environment: happy-dom

const { cleanup, render, screen } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { renderToStaticMarkup } = await import('react-dom/server');

const { resetPublicSessionCache, setPublicSessionCache } = await import('@/lib/public-session');
const { getSiteUrl } = await import('@/lib/site-url');
const { PUBLIC_DEMO_STORY } = await import('@/components/marketing/public-demo-story');
const { default: LandingPage, metadata } = await import('@/app/(landing)/page');

describe('LandingPage', () => {
  afterEach(() => {
    cleanup();
    resetPublicSessionCache();
  });

  it('server-renders the seven-section homepage in order', () => {
    const html = renderToStaticMarkup(<LandingPage />);

    expect(html.match(/<footer\b/g)).toHaveLength(1);
    expect(html).toContain('aria-label="The Timeline home"');
    expect(html).toContain('https://github.com/timborovkov/the-timeline-ai');
    expect(html).toContain('aria-label="The Timeline source code on GitHub"');
    // The source link is shared by both session variants.
    expect(html.match(/>Source on GitHub</g)).toHaveLength(1);
    expect(html).toContain('href="/cookies"');
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain('Context shouldn’t be a research project.');
    expect(html).toContain(
      'Timeline turns your team’s internal work into shared memory—keeping decisions, progress and their sources connected for people and AI agents.',
    );

    const scenes = [
      '01-claim',
      '02-intake',
      '03-timeline',
      '04-ask',
      '05-organised',
      '06-audience',
      '07-start',
    ];
    let previousIndex = -1;
    for (const scene of scenes) {
      const sceneIndex = html.indexOf(`data-scene="${scene}"`);
      expect(sceneIndex).toBeGreaterThan(previousIndex);
      previousIndex = sceneIndex;
    }

    expect(html).toContain('Acme rollout · Illustrative example / Last 7 days');
    expect(html).toContain(
      'aria-label="Work events stream from nine sources into The Timeline, where shared work memory keeps decisions, progress and history connected to their sources."',
    );
    expect(html).toContain('shared memory');
    expect(html).not.toContain('Fictional Acme example, not customer data.');
    expect(html).toContain('<details');
    expect(html).toContain('The Timeline');
    expect(html).toContain('Shared work memory');
    expect(html).toContain('Decisions, progress');
    expect(html).toContain('Sources attached');
    expect(html).not.toContain('How scattered work becomes useful context.');
    expect(html).not.toContain('Connected, not used in this answer');
    expect(html).not.toContain('Sentry is connected, but unused in this answer.');
    expect(html).toContain('Each numbered reference matches a source shown here.');
    expect(html).not.toContain('5 of 6 sources used');
    expect(html).toContain('Telegram');
    expect(html).toContain('Linear');
    expect(html).toContain('Sentry');
    expect(html).toContain('/connectors/telegram.svg');
    expect(html).toContain('/connectors/google-meet.svg');
    expect(html.match(/data-hero-flow-path="ingest"/g)).toHaveLength(9);
    expect(html.match(/data-hero-flow-path="outcome"/g)).toHaveLength(1);
    expect(html.match(/data-hero-flow-packet="ingest"/g)).toHaveLength(9);
    expect(html.match(/data-hero-flow-packet="outcome"/g)).toHaveLength(1);
    expect(html).not.toContain('data-hero-flow-path="write"');
    expect(html).not.toContain('data-hero-flow-path="read"');
    expect(html).not.toContain('>Person<');
    expect(html).toContain('data-flow-motion');
    expect(html.match(/<animateMotion/g)).toHaveLength(10);
    expect(html).toContain('aria-label="Public navigation"');
    expect(html).toContain('href="/integrations"');
    expect(html).toContain('href="/how-it-works"');
    expect(html).toContain('href="/compare"');
    expect(html).toContain('href="/agents"');
    expect(html).toContain('data-agent-setup');
    expect(html).toContain('llms.txt');
    expect(html).not.toContain('>AI assistants<');
    expect(html).toContain('Why are we keeping the old importer?');
    expect(html).toContain('One memory for people and agents.');
    expect(html).toContain('aria-label="Chat conversation"');
    expect(html).toContain('aria-label="Agent conversation"');
    expect(html).not.toContain('timeline.retrieve_workspace_context');
    expect(html).not.toContain('timeline.get_event');
    const overviewIndex = html.indexOf('data-use-case-overview');
    expect(overviewIndex).toBeGreaterThan(html.indexOf('data-scene="02-intake"'));
    expect(overviewIndex).toBeLessThan(html.indexOf('data-scene="03-timeline"'));
    expect(html.match(/data-use-case-overview/g)).toHaveLength(1);
    expect(html).toContain('data-chat-to-answer');
    expect(html).toContain('aria-label="Public navigation menu"');
    expect(html).toContain('The new importer merged. Backfill validation is still open.');
    expect(html).toContain('Sources behind this answer');
    expect(html).not.toContain('Evidence behind this answer');
    expect(html).not.toContain('href="#acme-source-01"');
    expect(html).toContain('Source 01: Telegram group message');
    expect(html).toContain('Built for small remote teams working with agents.');
    expect(html).toContain('href="/use-cases/work-record"');
    expect(html).toContain('href="/use-cases/team-daily-log"');
    expect(html).toContain('href="/use-cases/crm"');
    expect(html).toContain('<a href="/use-cases/work-record"><h3>Shared work memory</h3>');
    expect(html).toContain('<a href="/use-cases/team-daily-log"><h3>Catching up</h3>');
    expect(html).toContain('<a href="/use-cases/crm"><h3>Customer context</h3>');
    expect(html).toContain(
      'Keep internal decisions, progress and their history ready for the next task.',
    );
    expect(html).toContain('Every answer carries its evidence chain.');
    expect(html).toContain('Suggested changes wait');
    expect(html).toContain('A person approves each one.');
    expect(html).not.toContain('Suggested changes wait — human approval required.');
    expect(html).not.toContain('Northline');
    expect(html.match(/data-home-diagram/g)).toHaveLength(1);
    expect(html.match(/data-home-panel-motion/g)).toHaveLength(3);
    expect(html.match(/data-home-proof=/g)).toHaveLength(5);
    expect(html).toContain('data-home-proof="11-timeline-dark.png"');
    expect(html).toContain('data-home-proof="17-timeline-voice-dark.png"');
    expect(html).toContain('data-home-proof="22-client-northstar-dark.png"');
    expect(html).toContain('data-home-proof="32-ask-handoff-dark.png"');
    expect(html).toContain('data-home-proof="33-digest-dark.png"');
    expect(html).toContain('data-screenshot-present="true"');
    expect(html).toContain('data-screenshot-pending');
    expect(html).toContain('Loading screenshot');
    expect(html).not.toContain('data-screenshot-callouts');
    expect(html).not.toContain('Who owns the next step');
    expect(html).not.toContain('Link to the source');
    expect(html).not.toContain('data-first-run="full"');
    expect(html).not.toContain('direct chat');
    expect(html).not.toContain('Screenshot placeholder');
    expect(html).not.toContain('data-home-ambient');
    expect(html).not.toContain('↘');
    expect(html).not.toContain('02-sources');
    expect(html).not.toContain('05-audience');
    expect(html).not.toContain('aria-hidden="true" data-home-root');

    const jsonLd = /<script type="application\/ld\+json">(.*?)<\/script>/.exec(html)?.[1];
    expect(jsonLd).toBeDefined();
    expect(jsonLd).toContain(`"url":"${getSiteUrl()}"`);
    const graph = JSON.parse(jsonLd ?? '{"@graph":[]}') as {
      '@graph': Record<string, unknown>[];
    };
    const webPage = graph['@graph'].find((node) => node['@type'] === 'WebPage');
    const application = graph['@graph'].find((node) => node['@type'] === 'SoftwareApplication');
    expect(webPage).toMatchObject({
      dateModified: '2026-12-08',
      lastReviewed: '2026-12-08',
    });
    expect(application?.featureList).toContain(
      'Native ingestion for GitHub, Linear, Google Drive, Monday.com, Slack, and Sentry',
    );
    expect(application?.featureList).toContain(
      'Human approval before inferred durable workspace changes',
    );
    expect(metadata).toMatchObject({
      title: 'Shared work memory for teams and AI agents',
      description:
        'Turn selected internal conversations, documents and tool activity into shared work memory. Recover decisions, understand changes and continue the work.',
      alternates: { canonical: '/' },
      openGraph: {
        description:
          'Turn selected internal conversations, documents and tool activity into shared work memory. Recover decisions, understand changes and continue the work.',
      },
    });
  });

  it('introduces the product and use cases before the illustrative walkthrough', () => {
    const { container } = render(<LandingPage />);
    const hero = container.querySelector('[data-scene="01-claim"]');
    expect(hero?.querySelectorAll('[data-hero-flow-path="ingest"]')).toHaveLength(9);
    expect(container.querySelector('[data-hero-evidence]')).toBeNull();
    const overview = container.querySelector('[data-use-case-overview]');
    expect(overview?.textContent).toContain('One memory. Across people, tools and agent sessions.');
    expect(overview?.textContent).toContain(
      'selected internal discussions, documents and tool activity',
    );
    expect(overview?.querySelectorAll('a')).toHaveLength(6);
    const html = container.innerHTML;
    expect(html.indexOf('data-use-case-overview')).toBeGreaterThan(
      html.indexOf('data-scene="02-intake"'),
    );
    expect(html.indexOf('data-scene="02-intake"')).toBeLessThan(
      html.indexOf('Acme rollout · Illustrative example'),
    );
    expect(container.querySelector('#answer')).not.toBeNull();
  });

  it('keeps compact agent setup visible in the hero without a disclosure', () => {
    const { container } = render(<LandingPage />);
    const setup = container.querySelector('[data-scene="01-claim"] [data-agent-setup]');
    expect(setup).not.toBeNull();
    expect(setup?.closest('details')).toBeNull();
    expect(setup?.textContent).toContain('Get started with your agent');
    expect(setup?.textContent).toContain('Set up The Timeline - https://thetimeline.cc/llms.txt');
    expect(setup?.querySelector('button')?.getAttribute('aria-label')).toBe('Copy setup command');
  });

  it('pairs ingest and answers with the right headings and removes screenshot interactions', () => {
    const { container } = render(<LandingPage />);
    const intake = container.querySelector('[data-scene="02-intake"]');
    const answer = container.querySelector('[data-scene="04-ask"]');
    expect(intake?.querySelector('h2')?.textContent).toBe(
      'Build memory from the work already happening.',
    );
    expect(answer?.querySelector('h2')?.textContent).toBe(
      'Pick up the decision, progress and next step.',
    );
    expect(
      intake?.querySelectorAll('ul[aria-label="Ways to send work to Timeline"] > li'),
    ).toHaveLength(12);
    for (const name of [
      'Websites',
      'Documents',
      'GitHub',
      'Google Drive',
      'Linear',
      'Monday.com',
      'Sentry',
      'Ingest webhooks',
    ]) {
      expect(intake?.textContent).toContain(name);
    }
    expect(container.querySelector('[data-home-proof] ol')).toBeNull();
    expect(container.querySelector('[data-screenshot-file] a')).toBeNull();
    expect(container.textContent).not.toContain('Select the screenshot');
    expect(container.textContent).not.toContain('Fictional example');
  });

  it('states connector capabilities without inventing a connector destination', () => {
    const html = renderToStaticMarkup(<LandingPage />);

    for (const connector of ['GitHub', 'Linear', 'Google Drive', 'Monday.com', 'Slack', 'Sentry']) {
      expect(html).toContain(connector);
    }

    expect(html).toContain('Pick up the decision, progress and next step.');
    expect(html).toContain('forward email, upload documents, or scan a public website');
    expect(html).toContain('Keep the history behind the current plan.');
    expect(html).toContain('Keep their sources and chronology together.');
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

    expect(html).toContain(
      'Timeline turns your team’s internal work into shared memory—keeping decisions, progress and their sources connected for people and AI agents.',
    );
    expect(html).toContain('Start with a decision your team keeps explaining.');
    expect(html).toContain('Review proposed updates with their sources.');
    expect(html).toContain(
      'Connectors give your agent sources to investigate. Timeline maintains the decisions, progress and history it can reuse.',
    );
    expect(html).toContain('Keep the history behind the current plan.');
    expect(html).toContain(
      'Use the connected records and their history, then inspect the sources behind the answer.',
    );
    expect(html).toContain(
      'A teammate or connected agent can retrieve the captured decision and later progress.',
    );
    expect(html).toContain('Why are we keeping the old importer?');
    expect(html).toContain('source-available GitHub repo');
    expect(html).toContain('managed on-premise deployment');
    expect(html).toContain('href="/trust#deployment"');
    expect(html).toContain(
      'Projects, tasks and decisions keep their context connected. Open a record to see its history, related work and supporting sources.',
    );
    expect(html).toContain('The work has state, relationships and history.');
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
    expect(html).toContain('See it first');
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

  it('shows every source detail inline without dialogs, disclosures or navigation', () => {
    const { container } = render(<LandingPage />);
    const block = container.querySelector('[data-scene="04-ask"]');
    const ledger = screen.getByRole('region', { name: 'Sources behind this answer' });
    expect(screen.getByRole('main').querySelector('aside')).toBeNull();
    expect(block?.querySelector('dialog')).toBeNull();
    expect(ledger.querySelector('button, a, details')).toBeNull();
    expect(block?.querySelector('a[href^="#acme-source-"]')).toBeNull();
    for (const event of PUBLIC_DEMO_STORY.landing.events) {
      expect(ledger.textContent).toContain(event.detail);
    }
  });
});
