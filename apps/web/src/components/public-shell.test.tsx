import { expect, vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
import { renderToStaticMarkup } from 'react-dom/server';

import { resetPublicSessionCache, setPublicSessionCache } from '@/lib/public-session';
const route = { pathname: '/' };
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({ ...(await import('next/navigation')), usePathname: () => route.pathname }),
  () => import('next/navigation'),
);
const { PublicShell } = await import('@/components/public-shell');

// Test environment: happy-dom

const { cleanup, fireEvent, render, screen } = await import('@testing-library/react');

afterEach(() => {
  cleanup();
  route.pathname = '/';
  resetPublicSessionCache();
});

// Public pages must let keyboard users bypass shared navigation before any other action.
describe('PublicShell', () => {
  it('renders the skip link first and targets the page main landmark', () => {
    const html = renderToStaticMarkup(
      <PublicShell>
        <main id="main">Public content</main>
      </PublicShell>,
    );

    expect(html.indexOf('href="#main"')).toBeGreaterThan(-1);
    expect(html.indexOf('href="#main"')).toBeLessThan(html.indexOf('href="/"'));
    expect(html).toContain('<main id="main">Public content</main>');
    expect(html).toContain('min-h-dvh');
    expect(html).toContain('data-public-header="true"');
    expect(html).toContain('href="https://github.com/timborovkov/the-timeline-ai"');
    expect(html).toContain('aria-label="The Timeline source code on GitHub"');
    expect(html).not.toContain('>Source on GitHub<');
    expect(html).toContain('href="/sign-in"');
    expect(html.match(/href="\/sign-in"/g)).toHaveLength(3);
    expect(html.match(/aria-label="Toggle theme"/g)).toHaveLength(2);
    expect(html).toContain('href="/sign-up"');
    expect(html).toContain('>Start free</a>');
    expect(html).toContain('href="/cookies"');
    expect(html).toContain('data-public-analytics-cta="try_project"');
    expect(html).toContain('data-public-analytics-cta="sign_in"');
    expect(html).toContain('data-public-session="unknown"');
    expect(html).not.toMatch(/href="(?:\/(?:app\/)?demo|\/workspace\/demo|https?:\/\/t\.me\/)/u);
  });

  it('keeps every public destination available in desktop, mobile, and footer navigation', () => {
    route.pathname = '/agents';
    const html = renderToStaticMarkup(
      <PublicShell currentSection="agents">
        <main id="main">Public content</main>
      </PublicShell>,
    );

    for (const href of ['/how-it-works', '/integrations', '/agents', '/pricing', '/product-tour']) {
      expect(
        html.match(new RegExp(`href="${href.replace('/', '\\/')}"`, 'gu'))?.length,
      ).toBeGreaterThanOrEqual(3);
    }
    for (const href of [
      '/compare',
      '/how-it-works',
      '/help',
      '/use-cases',
      '/contact/enterprise',
    ]) {
      expect(html).toContain(`href="${href}"`);
    }
    expect(html).toContain('aria-label="Public navigation"');
    expect(html).toContain('aria-label="Public navigation menu"');
    expect(html).toContain('aria-label="Explore The Timeline"');
    expect(html).toContain('aria-label="Product"');
    expect(html).toContain('aria-label="Use cases"');
    expect(html).toContain('aria-label="Integrations"');
    expect(html).toContain('aria-label="Resources"');
    expect(html).toContain('aria-label="Legal and privacy"');
    expect(
      html.match(/<a(?=[^>]*aria-current="page")(?=[^>]*href="\/agents")[^>]*>/g),
    ).toHaveLength(3);
    expect(html).toContain('<summary');
    expect(html).toContain('aria-label="Menu"');
    expect(html).toMatch(/<summary[^>]*aria-label="Menu"[^>]*>/);
    expect(html).not.toMatch(/<summary[^>]*aria-label="Menu"[^>]*aria-expanded/);
    expect(html).not.toContain('>Menu</span>');
    expect(html).toContain('Slack · Native sync');
    expect(html).toContain('Telegram · Capture');
    expect(html).toContain('Google Drive');
    expect(html).toContain('Notion');
    expect(html).toContain('GitHub');
    expect(html).toContain('>Linear<');
    expect(html).toContain('Monday.com');
    expect(html).toContain('Sentry');
    expect(html).not.toContain('Connect MCP tools');
    expect(html).not.toContain('href="/integrations/mcp"');
    expect(html).toContain('href="/integrations/sentry"');
    expect(html.indexOf('Slack · Native sync')).toBeLessThan(html.indexOf('Telegram · Capture'));
    expect(html.indexOf('Telegram · Capture')).toBeLessThan(
      html.indexOf('href="/integrations/google-drive"'),
    );
    expect(html).not.toContain('Linear · Native sync');
    expect(html).not.toContain('MCP lookup');
    expect(html).not.toContain('href="/integrations/jira"');
    expect(html).toContain('href="/integrations/notion"');
    expect(html).toContain('href="/faq"');
    expect(html).not.toContain('href="/use-cases/work-history"');
    expect(html).not.toContain('href="/features"');
    expect(html).not.toContain('href="/docs"');
    expect(html).toContain('Help &amp; setup');
    expect(html).toContain('Consultancies and agencies');
    expect(html).toContain('Customer context');
    expect(html).not.toContain('Notion · Native sync');
    expect(html).not.toContain('vs Day AI');
    expect(html).not.toContain('vs Folk');
    expect(html).not.toContain('vs Glean');
    expect(html).toContain('vs Suda');
    expect(html).toContain('vs MemoryCrow');
    expect(html).toContain('vs Achiral');
    expect(html).toContain('vs GBrain');
    expect(html).toContain('vs Granola');
    expect(html).not.toContain('HubSpot · Coming soon');
    expect(html).not.toContain('Attio · Coming soon');
    expect(html).not.toContain('Pipedrive · Coming soon');
    expect(html).not.toContain('Works with HubSpot');
  });

  it('marks the Trust legal link as the current page', () => {
    route.pathname = '/trust';
    const html = renderToStaticMarkup(
      <PublicShell currentSection="trust">
        <main id="main">Trust</main>
      </PublicShell>,
    );

    expect(html).toMatch(/<a(?=[^>]*href="\/trust")(?=[^>]*aria-current="page")[^>]*>/);
  });

  it('uses the landing CTA state for signed-in public routes', () => {
    setPublicSessionCache({ status: 'signed-in' });
    render(
      <PublicShell>
        <main id="main">Public content</main>
      </PublicShell>,
    );

    for (const link of screen.getAllByRole('link', { name: 'Dashboard' })) {
      expect(link.getAttribute('href')).toBe('/app');
    }
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Start free' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Open app' })).toBeNull();
  });

  it('can omit account actions from auth-neutral loading and error chrome', () => {
    const html = renderToStaticMarkup(
      <PublicShell showAccountActions={false}>
        <main id="main">Public content</main>
      </PublicShell>,
    );

    expect(html).not.toContain('href="/sign-in"');
    expect(html).not.toContain('href="/sign-up"');
    expect(html).not.toContain('>Start free</a>');
    expect(html).not.toContain('>Dashboard</a>');
    expect(html).toContain('data-public-header="true"');
    expect(html).toContain('aria-label="The Timeline source code on GitHub"');
    expect(html.match(/aria-label="Toggle theme"/g)).toHaveLength(2);
  });
});

describe('public dropdown keyboard dismissal', () => {
  it('returns desktop focus to the dropdown summary', () => {
    const { container } = render(
      <PublicShell>
        <main id="main">Content</main>
      </PublicShell>,
    );
    const summary = Array.from(container.querySelectorAll('summary')).find(
      (node) => node.textContent === 'Resources',
    );
    const details = summary?.closest('details');
    if (!details) throw new Error('Missing desktop dropdown');
    details.open = true;
    const link = details.querySelector('a');
    if (!link) throw new Error('Missing dropdown link');
    link.focus();
    fireEvent.keyDown(link, { key: 'Escape' });
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it('dismisses a nested dropdown before closing the mobile menu', () => {
    const { container } = render(
      <PublicShell>
        <main id="main">Content</main>
      </PublicShell>,
    );
    const menu = container
      .querySelector('nav[aria-label="Public navigation menu"]')
      ?.closest('details');
    const nested = menu?.querySelector('details');
    if (!menu || !nested) throw new Error('Missing mobile menu');
    menu.open = true;
    nested.open = true;
    const link = nested.querySelector('a');
    if (!link) throw new Error('Missing nested link');
    link.focus();
    fireEvent.keyDown(link, { key: 'Escape' });
    expect(nested.open).toBe(false);
    expect(menu.open).toBe(true);
    expect(document.activeElement).toBe(nested.querySelector('summary'));
    const focused = document.activeElement;
    if (!focused) throw new Error('Missing focus');
    fireEvent.keyDown(focused, { key: 'Escape' });
    expect(menu.open).toBe(false);
    expect(document.activeElement).toBe(menu.querySelector('summary'));
  });
});
