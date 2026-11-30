import { listCatalog } from '@timeline/shared/integrations/registry';
import { expect, vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';

const route = { pathname: '/integrations' };
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({ ...(await import('next/navigation')), usePathname: () => route.pathname }),
  () => import('next/navigation'),
);
// Test environment: happy-dom

function visibleText(html: string): string {
  return html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gu, '').replace(/<[^>]+>/gu, '');
}

const { cleanup, render, screen } = await import('@testing-library/react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { CONNECTOR_SLUGS, findConnector } =
  await import('@/components/marketing/integrations/connector-content');
const { ConnectorPage } = await import('@/components/marketing/integrations/connector-page');
const { WORKS_WITH_PAGE_TOOLS, findWorksWithTool } =
  await import('@/components/marketing/integrations/works-with-content');
const { resetPublicSessionCache, setPublicSessionCache } = await import('@/lib/public-session');
const { buildLlmsFullTxt, buildLlmsTxt } = await import('@/lib/llms-text');

const { default: IntegrationsPage, metadata } = await import('@/app/integrations/page');
const connectorRoute = await import('@/app/integrations/[slug]/page');

describe('public integration routes', () => {
  afterEach(() => {
    cleanup();
    resetPublicSessionCache();
  });

  it('groups connection modes separately from their limits and keeps both LLM files aligned', () => {
    const html = renderToStaticMarkup(<IntegrationsPage />);
    const document = new DOMParser().parseFromString(html, 'text/html');
    const section = document.querySelector('section[aria-labelledby="capabilities"]');
    if (!section) throw new Error('Missing integration capabilities');
    const modes = [...section.querySelectorAll('h3')];
    const details = [...section.querySelectorAll('dl dt')];
    expect(modes.map((heading) => heading.textContent)).toEqual([
      'Native sync',
      'Activity capture',
    ]);
    expect(details.map((heading) => heading.textContent)).toEqual([
      'Historical coverage',
      'Permissions',
    ]);
    expect(section.querySelector('a[href="/integrations/github#limitations"]')).not.toBeNull();
    expect(section.querySelector('a[href="/integrations/linear#limitations"]')).not.toBeNull();

    const compact = buildLlmsTxt();
    const full = buildLlmsFullTxt();
    for (const heading of [...modes, ...details]) {
      const title = heading.textContent;
      const body = heading.parentElement?.querySelector('p')?.textContent ?? '';
      expect(body.length).toBeGreaterThan(30);
      expect(compact).toContain(`- ${title}: ${body}`);
      expect(full).toContain(`#### ${title}\n${body}`);
    }
  });

  it('renders the directory with one heading and an accurate capability tier boundary', () => {
    const html = renderToStaticMarkup(<IntegrationsPage />);
    const text = visibleText(html);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(text).toContain('Your tools. One work record.');
    expect(html).toContain('Capture work from conversations and files.');
    expect(text).toContain('Bring selected tool history into Timeline');
    expect(text).toContain('Send work in');
    expect(text).toContain('Connect your tools');
    expect(text).not.toContain('Look up live tools');
    expect(text).toContain('In validation');
    expect(text).not.toContain('Coming later');
    expect(text).not.toMatch(
      /Last reviewed|capability directory|Capability tiers|Implemented|First-party capture|Provider record sync|MCP access|Planned native support/u,
    );
    expect(html).not.toContain('<time');
    expect(html).not.toContain('Indexable');
    expect(html).not.toContain('Noindex');
    expect(html).not.toContain('Shared structure keeps the experience coherent');
    expect(text).not.toContain('Current information through MCP, without importing history');
    expect(html).not.toContain('Fictional Acme example, not customer data.');
    expect(html).toContain('href="/integrations/slack"');
    expect(html).toContain('href="/integrations/telegram"');
    expect(text).toContain('Telegram');
    expect(text).toContain('Plain text in a direct chat asks the agent');
    expect(text).toContain('does not silently become team evidence');
    expect(text).toContain('Telegram is not a passive account-history sync');
    expect(text).toContain('Slack conversations');
    expect(text).toContain('Forward, CC, or BCC');
    expect(text).toContain('Google Meet · Microsoft Teams calls · Zoom');
    expect(text).toContain('Ingest webhooks');
    expect(text).toContain('cannot update or control records in the sending tool');
    expect(text).toContain('separate from the Slack history connector below');
    expect(text).toContain('Start with Telegram');
    expect(text).toContain('Start with Meeting transcripts');
    expect(html).toMatch(/<a(?=[^>]*aria-current="page")(?=[^>]*href="\/integrations")[^>]*>/u);
    expect(html).toContain('href="/how-it-works"');
    expect(html).not.toContain('href="/integrations/mcp"');
    expect(html).not.toContain('Connect MCP tools');
    expect(html).toContain('href="/integrations/notion"');
    expect(html).not.toContain('href="/integrations/jira"');
    expect(html).toContain('href="/integrations/hubspot"');
    expect(html).not.toContain('href="/integrations/attio"');
    expect(html).not.toContain('href="/integrations/pipedrive"');
    expect(html).not.toMatch(/href="(?:\/(?:app\/)?demo|\/workspace\/demo|https?:\/\/t\.me\/)/u);
    expect(text).not.toMatch(/captures? (?:all|every) (?:chat|conversation|message)/iu);
    expect(html).toContain('bg-white');
    expect(html).not.toContain('7.5vw');
    expect(text).toContain('Send work in');
    expect(html).toContain('href="/help/contact"');
    expect(text).toContain('Do we have to invite a bot to meetings?');
    expect(text).toContain('upload existing notes or a text transcript as a document');
    for (const id of ['capture-surfaces', 'native']) {
      expect(html).toContain(`href="#${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    expect(html.indexOf('<h3>Telegram')).toBeLessThan(html.indexOf('<h3>Websites'));
    expect(html.match(/<h3>Linear<\/h3>/g)).toHaveLength(1);
    expect(text).toContain(
      'These integrations are implemented and undergoing live validation before general availability.',
    );
    expect(html).not.toMatch(/font-mono[^>]*>Integrations \/ capability directory/u);
    expect(html).not.toContain('Available now');
    expect(html).toContain('max-w-6xl');
    expect(html).toContain('data-marketing-container');
    expect(html).not.toContain('01 / Native');
    expect(html).not.toContain('03 / Tiers');
    expect(html.match(/bg-white/g)?.length).toBeGreaterThanOrEqual(6);
  });

  it('excludes every unimplemented provider from the public directory', () => {
    const html = renderToStaticMarkup(<IntegrationsPage />);
    const text = visibleText(html);
    for (const provider of listCatalog().filter((entry) => entry.kind === 'planned')) {
      expect(text).not.toContain(provider.label);
      expect(html).not.toContain(`href="/integrations/${provider.id}"`);
    }
    expect(text).toContain('Request an integration');
    expect(text).not.toContain('All planned native integrations');
  });

  it.each(['jira', 'attio', 'pipedrive', 'stripe'])(
    'does not publish a speculative %s integration page',
    async (slug) => {
      expect(connectorRoute.generateStaticParams()).not.toContainEqual({ slug });
      expect(await connectorRoute.generateMetadata({ params: Promise.resolve({ slug }) })).toEqual(
        {},
      );
      await expect(connectorRoute.default({ params: Promise.resolve({ slug }) })).rejects.toThrow(
        'NEXT_HTTP_ERROR_FALLBACK;404',
      );
    },
  );

  it('routes signed-in visitors to each implemented capture setup', () => {
    setPublicSessionCache({ status: 'signed-in' });
    render(<IntegrationsPage />);

    expect(screen.getByRole('link', { name: 'Link Telegram' }).getAttribute('href')).toBe(
      '/app/connections/sources#telegram',
    );
    expect(screen.getByRole('link', { name: 'Install Slack' }).getAttribute('href')).toBe(
      '/app/team/slack',
    );
    expect(screen.getByRole('link', { name: 'Set up email' }).getAttribute('href')).toBe(
      '/app/connections/sources#email',
    );
    expect(screen.getByRole('link', { name: 'Open meetings' }).getAttribute('href')).toBe(
      '/app/meetings',
    );
    expect(screen.getByRole('link', { name: 'Create a webhook' }).getAttribute('href')).toBe(
      '/app/connections/developer#webhooks',
    );
    expect(screen.getByRole('link', { name: 'Open connections' }).getAttribute('href')).toBe(
      '/app/connections',
    );
  });

  it('routes signed-in visitors from a connector page to Connections', () => {
    const connector = findConnector('github');
    if (!connector) throw new Error('GitHub connector content is required');

    setPublicSessionCache({ status: 'signed-in' });
    render(<ConnectorPage connector={connector} />);

    for (const link of screen.getAllByRole('link', { name: 'Connect GitHub' })) {
      expect(link.getAttribute('href')).toBe('/app/connections');
    }
  });

  it('shows the Slack chronology capture without claiming a silent account sync', async () => {
    const html = renderToStaticMarkup(
      await connectorRoute.default({ params: Promise.resolve({ slug: 'slack' }) }),
    );

    expect(html).toContain('data-screenshot-file="12-timeline-slack-dark.png"');
    expect(html).toContain('data-screenshot-present="true"');
    expect(html).not.toContain('Screenshot placeholder');
  });

  it.each(['slack', 'sentry'])('renders a light dark-mode logo tile for %s', async (slug) => {
    const html = renderToStaticMarkup(
      await connectorRoute.default({ params: Promise.resolve({ slug }) }),
    );

    expect(html).toContain('bg-white');
    expect(html).not.toContain('Fictional Acme example, not customer data.');
    expect(html).toContain('scroll-mt-24');
    expect(html).toContain('Illustrative example');
    expect(html).not.toContain('7.5vw');
    expect(html).not.toContain('--record-index');
    expect(html).not.toContain('--marker-index');
  });

  it.each(CONNECTOR_SLUGS)(
    'keeps the example coherent without repeated disclaimers on %s',
    async (slug) => {
      const html = renderToStaticMarkup(
        await connectorRoute.default({ params: Promise.resolve({ slug }) }),
      );

      expect(html.match(/<h1\b/g)).toHaveLength(1);
      expect(html).not.toContain('Fictional Acme example, not customer data.');
      expect(html).toContain('Acme');
      expect(html).not.toMatch(/Northline|Project Atlas|API-91|WEB-913/u);
    },
  );

  it('renders provider-specific truth, evidence, limitations, FAQs, and a single h1', async () => {
    const html = renderToStaticMarkup(
      await connectorRoute.default({ params: Promise.resolve({ slug: 'github' }) }),
    );
    const text = visibleText(html);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(text).toContain('All integrations');
    expect(text).toContain('You choose the sources.');
    expect(text).toContain('What Timeline keeps, and what stays in GitHub');
    expect(text).not.toMatch(/Last reviewed|Capability truth/u);
    expect(text).toContain('Native integration');
    expect(html).not.toMatch(/font-mono[^>]*>06 native integrations/u);
    expect(html).not.toMatch(/font-mono[^>]*>Last reviewed/u);
    expect(html).toContain('Timeline captures');
    expect(html).toContain('GitHub remains');
    expect(html).toContain('See supported records');
    expect(html).toContain('Detailed history and recovery limits');
    expect(html).toContain('Questions, answered');
    expect(html).not.toContain('02 / Questions');
    expect(html).not.toContain('09 / Related');
    for (const id of ['truth-boundary', 'how-it-works', 'setup']) {
      expect(html).toContain(`href="#${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    expect(html.indexOf('id="how-it-works"')).toBeLessThan(html.indexOf('id="setup"'));
    expect(text).toContain('Have a team admin activate the shared sources.');
    expect(html).toContain('bg-white');
    expect(html).toContain('PR #482');
    expect(html).toContain('application/ld+json');
  });

  it('generates static parameters and provider metadata from the manifest', async () => {
    expect(connectorRoute.generateStaticParams()).toHaveLength(9);
    expect(connectorRoute.dynamicParams).toBe(false);

    const github = await connectorRoute.generateMetadata({
      params: Promise.resolve({ slug: 'github' }),
    });
    expect(github.title).toBe('GitHub integration for cited release history');
    expect(github.alternates).toEqual({
      canonical: '/integrations/github',
      types: { 'text/markdown': '/integrations/github.md' },
    });
    expect(github.robots).toMatchObject({ googleBot: { 'max-image-preview': 'large' } });

    expect(metadata.alternates).toEqual({
      canonical: '/integrations',
      types: { 'text/markdown': '/integrations.md' },
    });
    expect(metadata.title).toBe('Integrations and capture surfaces');

    const hubspot = await connectorRoute.generateMetadata({
      params: Promise.resolve({ slug: 'hubspot' }),
    });
    expect(hubspot.title).toBe('HubSpot integration for one-way deal pipeline sync');
    expect(hubspot.alternates).toEqual({
      canonical: '/integrations/hubspot',
      types: { 'text/markdown': '/integrations/hubspot.md' },
    });
    expect(hubspot.robots).toMatchObject({ googleBot: { 'max-image-preview': 'large' } });
  });

  it('renders Granola setup with sharing boundaries and a gated call to action', async () => {
    const html = renderToStaticMarkup(
      await connectorRoute.default({ params: Promise.resolve({ slug: 'granola' }) }),
    );
    const text = visibleText(html);
    expect(text).toContain('Not generally available yet');
    expect(text).toContain('Settings → Connectors → Workspace API keys');
    expect(text).toContain('Notes by ID');
    expect(text).toContain('A Timeline workspace admin');
    expect(text).toContain('team-visible evidence');
    expect(text).toContain('summaries can include information from your private notes');
    expect(text).toContain('note’s creation date');
    expect(text).toContain('You do not paste a callback URL or signing secret');
    expect(text).toContain('it does not erase captured history');
    expect(html).not.toContain('href="/app/connections/sources#granola"');
    for (const id of ['setup', 'sharing', 'history', 'webhooks', 'manage']) {
      expect(html).toContain(`href="#${id}"`);
      expect(html).toContain(`id="${id}"`);
    }
    expect(html).toContain('href="/help/support"');
    expect(html).toContain('application/ld+json');
    const meta = await connectorRoute.generateMetadata({
      params: Promise.resolve({ slug: 'granola' }),
    });
    expect(meta.alternates).toEqual({ canonical: '/integrations/granola' });
    expect(meta.robots).toEqual({ index: false, follow: false });
    expect(meta.openGraph?.images).toBeDefined();
    expect(meta.twitter).toBeDefined();
  });

  it.each(WORKS_WITH_PAGE_TOOLS)('renders $route with honest status and guidance', async (tool) => {
    const html = renderToStaticMarkup(
      await connectorRoute.default({ params: Promise.resolve({ slug: tool.slug }) }),
    );
    const text = visibleText(html);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(html).toContain(`data-works-with-route="${tool.route}"`);
    expect(text).toContain(tool.name);
    expect(text).toContain(tool.statusLabel);
    if (tool.status === 'native-sync') {
      expect(text).toContain('Start with the work you need to keep.');
      expect(text).toContain(`When ${tool.name} is enough.`);
      expect(text).toContain('What Timeline captures');
      expect(text).toContain(`What stays in ${tool.name}`);
      expect(text).not.toContain('What works today');
    } else {
      expect(tool.availabilityNote).toBeDefined();
      expect(text).toContain(tool.availabilityNote ?? 'Missing availability notice');
      expect(text).toContain('Where ' + tool.name + ' fits.');
      expect(text).not.toContain('Request this integration');
      expect(html).not.toContain('href="/app/connections/sources#' + tool.slug + '"');
    }
    expect(html).toContain('Start free');
    if (tool.status === 'native-sync')
      expect(html).toContain('href="/app/connections/sources#' + tool.slug + '"');
  });

  it('keeps Google Drive on the native connector route without a works-with overlay', async () => {
    const html = renderToStaticMarkup(
      await connectorRoute.default({ params: Promise.resolve({ slug: 'google-drive' }) }),
    );
    const text = visibleText(html);
    const metadata = await connectorRoute.generateMetadata({
      params: Promise.resolve({ slug: 'google-drive' }),
    });

    expect(metadata.alternates).toEqual({
      canonical: '/integrations/google-drive',
      types: { 'text/markdown': '/integrations/google-drive.md' },
    });
    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(text).toContain('Stay in Drive alone');
    expect(text).toContain('changes.watch');
    expect(text).toContain('remaining selections no longer cover it');
    expect(html).toContain('href="/help/capture-limits#google-drive"');
    expect(text).not.toContain('When Google Drive alone is the better pick');
    expect(html).not.toContain('data-works-with-route');
  });

  it('extends the native Linear page with works-with guidance', async () => {
    const linear = findWorksWithTool('linear');
    if (!linear) throw new Error('Linear works-with content is required');

    const html = renderToStaticMarkup(
      await connectorRoute.default({ params: Promise.resolve({ slug: 'linear' }) }),
    );
    const text = visibleText(html);

    expect(html.match(/<h1\b/g)).toHaveLength(1);
    expect(text).toContain('Start with the work you need to keep.');
    expect(text).toContain('When Linear is enough.');
    expect(text).toContain(linear.gettingStarted);
  });
});
