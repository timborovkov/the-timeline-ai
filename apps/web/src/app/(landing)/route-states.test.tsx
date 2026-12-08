import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({ reportCaughtError: vi.fn() }));

await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({ reportCaughtError: fakes.reportCaughtError }),
  () => import('@/lib/sentry-report'),
);

const { cleanup, render, screen, within } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { renderToStaticMarkup } = await import('react-dom/server');
const { default: LandingError } = await import('@/app/(landing)/error');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('Landing route states', () => {
  it('keeps auth-neutral landing context and lets keyboard users retry safely after a failed load', async () => {
    const reset = vi.fn();
    const user = userEvent.setup();

    render(<LandingError error={new Error('offline')} reset={reset} />);

    expect(
      screen.getAllByRole('heading', { level: 1, name: 'The record did not resolve.' }),
    ).toHaveLength(1);
    expect(screen.getByText('Evidence interrupted')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'The Timeline home' }).getAttribute('href')).toBe('/');
    const navigation = screen.getByRole('navigation', { name: 'Public navigation' });
    const product = within(navigation).getByText('Product', { selector: 'summary' });
    product.focus();
    await user.keyboard('{Enter}');
    expect(within(navigation).getByRole('link', { name: 'AI agents' }).getAttribute('href')).toBe(
      '/agents',
    );
    expect(
      within(navigation).getByRole('link', { name: 'How it works' }).getAttribute('href'),
    ).toBe('/how-it-works');
    expect(
      within(navigation).getByRole('link', { name: 'Integrations' }).getAttribute('href'),
    ).toBe('/integrations');
    expect(within(navigation).getByRole('link', { name: 'Pricing' }).getAttribute('href')).toBe(
      '/pricing',
    );
    expect(within(navigation).queryByRole('link', { name: 'Help' })).toBeNull();
    const footer = screen.getByRole('navigation', { name: 'Landing footer' });
    expect(within(footer).getByRole('link', { name: 'Help' }).getAttribute('href')).toBe('/help');
    expect(screen.getByRole('link', { name: 'Contact' }).getAttribute('href')).toBe(
      '/help/support',
    );
    expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Try one project' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Start free' })).toBeNull();
    expect(
      screen.getByRole('heading', { level: 2, name: 'Unable to load The Timeline' }),
    ).toBeTruthy();
    expect(
      screen.getByText(
        'This failed load did not change any account or workspace data. Check your connection, then try again.',
      ),
    ).toBeTruthy();

    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    await user.keyboard('{Enter}');
    await user.keyboard('[Space]');

    expect(reset).toHaveBeenCalledTimes(2);
  });

  it('moves keyboard focus to the landing recovery content when its skip link is activated', async () => {
    const user = userEvent.setup();

    render(<LandingError error={new Error('offline')} reset={vi.fn()} />);

    const skipLink = screen.getByRole('link', { name: 'Skip to main content' });
    const main = screen.getByRole('main');
    skipLink.focus();

    await user.keyboard('{Enter}');

    expect(main.tabIndex).toBe(-1);
    expect(document.activeElement).toBe(main);
    expect(skipLink.className).toContain('focus:z-[90]');
  });

  it('ships responsive recovery navigation constraints and layers the skip link above the sticky header', () => {
    const html = renderToStaticMarkup(
      <LandingError error={new Error('offline')} reset={() => undefined} />,
    );

    expect(html).toContain('focus:z-[90]');
    expect(html).toMatch(/<summary[^>]*>Product/);
    expect(html).toMatch(/<summary[^>]*>Resources/);
    expect(html).toContain('>AI agents</a>');
    expect(html).not.toContain('href="/features"');
    expect(html).toMatch(/<summary[^>]*>Use cases/);
    expect(html).toContain('>Pricing</a>');
    expect(html).toContain('>Help</a>');
    expect(html).toContain('>Integrations</a>');
    expect(html).toContain('>How it works</a>');
    expect(html).toContain('href="/integrations"');
    expect(html).toContain('href="/compare"');
    expect(html).toContain('aria-label="The Timeline source code on GitHub"');
    expect(html).toContain('aria-label="Public navigation"');
    expect(html).toContain('aria-label="Public navigation menu"');
    expect(html).toContain('href="/help/support"');
    expect(html).not.toContain('href="/sign-in"');
    expect(html).not.toContain('href="/sign-up"');
    expect(html).not.toContain('>Start free</a>');
    expect(html).not.toContain('>Dashboard</a>');
  });
});
