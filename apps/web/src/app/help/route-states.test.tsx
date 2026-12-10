import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  pathname: '/help/documents',
  reportCaughtError: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    usePathname: () => fakes.pathname,
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/lib/sentry-report'),
  () => ({ reportCaughtError: fakes.reportCaughtError }),
  () => import('@/lib/sentry-report'),
);

const { cleanup, fireEvent, render, screen, waitFor, within } =
  await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { default: HelpTopicError } = await import('@/app/help/[slug]/error');
const { default: HelpTopicPage } = await import('@/app/help/[slug]/page');
const { default: ContactError } = await import('@/app/help/contact/error');
const { default: HelpError } = await import('@/app/help/error');
const { default: HelpIndexPage } = await import('@/app/help/page');
const { default: SupportError } = await import('@/app/help/support/error');
const { HelpShell } = await import('@/components/help/help-shell');
const { resetPublicSessionCache, setPublicSessionCache } = await import('@/lib/public-session');
const {
  TIMELINE_CLAUDE_PLUGIN_INSTALL_COMMAND,
  TIMELINE_PLUGIN_INSTALL_PROMPT,
  TIMELINE_SKILL_INSTALL_PROMPT,
} = await import('@/lib/agent-install-content');

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  resetPublicSessionCache();
  fakes.pathname = '/help/documents';
  window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}`);
});

describe('Help route states', () => {
  it('keeps Help context and lets keyboard users retry a failed load', async () => {
    const user = userEvent.setup();
    const reset = vi.fn();

    render(<HelpError error={new Error('route failed')} reset={reset} />);

    expect(screen.getByRole('heading', { level: 1, name: 'Help' })).toBeTruthy();
    expect(screen.getByText('Guides for using Timeline and getting support.')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 2, name: 'Unable to load help' })).toBeTruthy();
    expect(
      screen.getByText(
        'The guide and support links are unchanged. Check your connection, then try again.',
      ),
    ).toBeTruthy();

    const retry = screen.getByRole('button', { name: 'Retry' });
    retry.focus();
    await user.keyboard('{Enter}');

    expect(reset).toHaveBeenCalledOnce();
  });

  it('identifies the guide navigation and exposes the current page', () => {
    render(
      <HelpShell>
        <article>Guide content</article>
      </HelpShell>,
    );

    expect(screen.getByRole('navigation', { name: 'Help guides' })).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Upload and manage documents' })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(screen.getByRole('link', { name: 'Overview' }).hasAttribute('aria-current')).toBe(false);
  });

  it('centers the current guide horizontally without moving the document', () => {
    window.history.replaceState(null, '', '#restored-section');
    const restoredScrollY = window.scrollY;
    const { rerender } = render(
      <HelpShell>
        <article>Guide content</article>
      </HelpShell>,
    );

    const guideNav = screen.getByRole('navigation', { name: 'Help guides' });
    const agentGuide = screen.getByRole('link', {
      name: 'Connect your agent to shared work memory',
    });
    Object.defineProperties(guideNav, {
      clientWidth: { configurable: true, value: 320 },
      scrollLeft: { configurable: true, value: 40, writable: true },
      scrollWidth: { configurable: true, value: 800 },
    });
    vi.spyOn(guideNav, 'getBoundingClientRect').mockReturnValue({
      bottom: 60,
      height: 40,
      left: 20,
      right: 340,
      toJSON: () => ({}),
      top: 20,
      width: 320,
      x: 20,
      y: 20,
    });
    vi.spyOn(agentGuide, 'getBoundingClientRect').mockReturnValue({
      bottom: 60,
      height: 40,
      left: 500,
      right: 620,
      toJSON: () => ({}),
      top: 20,
      width: 120,
      x: 500,
      y: 20,
    });

    fakes.pathname = '/help/agents';
    rerender(
      <HelpShell>
        <article>Guide content</article>
      </HelpShell>,
    );

    expect(
      screen
        .getByRole('link', { name: 'Connect your agent to shared work memory' })
        .getAttribute('aria-current'),
    ).toBe('page');
    expect(guideNav.scrollLeft).toBe(420);
    expect(window.location.hash).toBe('#restored-section');
    expect(window.scrollY).toBe(restoredScrollY);
  });

  it('centers the current guide after its initial mobile layout becomes measurable', () => {
    let notifyResize: (() => void) | undefined;

    class ResizeObserverMock {
      constructor(callback: ResizeObserverCallback) {
        notifyResize = () => {
          callback([], this);
        };
      }

      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      takeRecords = () => [];
    }

    vi.stubGlobal('ResizeObserver', ResizeObserverMock);
    fakes.pathname = '/help/agents';
    window.history.replaceState(null, '', '#restored-section');
    const restoredScrollY = window.scrollY;

    render(
      <HelpShell>
        <article>Guide content</article>
      </HelpShell>,
    );

    const guideNav = screen.getByRole('navigation', { name: 'Help guides' });
    const agentGuide = screen.getByRole('link', {
      name: 'Connect your agent to shared work memory',
    });
    Object.defineProperties(guideNav, {
      clientWidth: { configurable: true, value: 320 },
      scrollLeft: { configurable: true, value: 0, writable: true },
      scrollWidth: { configurable: true, value: 800 },
    });
    vi.spyOn(guideNav, 'getBoundingClientRect').mockReturnValue({
      bottom: 60,
      height: 40,
      left: 20,
      right: 340,
      toJSON: () => ({}),
      top: 20,
      width: 320,
      x: 20,
      y: 20,
    });
    vi.spyOn(agentGuide, 'getBoundingClientRect').mockReturnValue({
      bottom: 60,
      height: 40,
      left: 500,
      right: 620,
      toJSON: () => ({}),
      top: 20,
      width: 120,
      x: 500,
      y: 20,
    });

    expect(notifyResize).toBeTypeOf('function');
    notifyResize?.();

    expect(guideNav.scrollLeft).toBe(380);
    expect(window.location.hash).toBe('#restored-section');
    expect(window.scrollY).toBe(restoredScrollY);
  });

  it('gives Help discovery links a visible keyboard focus treatment', async () => {
    render(<HelpIndexPage />);
    expect(document.documentElement.innerHTML).toContain('"@type":"CollectionPage"');

    for (const name of ['Upload and manage documents', 'Get your first useful answer']) {
      const link = screen.getByRole('link', { name: new RegExp(name) });
      expect(link.className).toContain('focus-visible:ring-2');
      expect(link.className).toContain('focus-visible:ring-fg');
      expect(link.className).toContain('focus-visible:ring-offset-bg');
      expect(link.className).toContain('forced-colors:focus-visible:outline');
      expect(link.className).toContain('forced-colors:focus-visible:outline-2');
    }

    cleanup();
    render(await HelpTopicPage({ params: Promise.resolve({ slug: 'documents' }) }));

    for (const name of [
      'Get your first useful answer',
      'Find and follow the work',
      'Contact support',
    ]) {
      const link = screen.getByRole('link', { name });
      expect(link.className).toContain('focus-visible:ring-2');
      expect(link.className).toContain('focus-visible:ring-fg');
      expect(link.className).toContain('forced-colors:focus-visible:outline-2');
    }
  });

  it('explains Calendar at the destination linked from Features', async () => {
    fakes.pathname = '/help/work';
    setPublicSessionCache({ status: 'signed-in' });
    render(await HelpTopicPage({ params: Promise.resolve({ slug: 'work' }) }));

    expect(screen.getByRole('heading', { name: 'See scheduled work in Calendar' })).toBeTruthy();
    expect(
      screen.getByText(/planned work day.*does not put an event on the calendar/),
    ).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Open Calendar' }).getAttribute('href')).toBe(
      '/app/calendar',
    );
  });

  it('routes readers to private support, public bugs, security, and contributions', async () => {
    render(<HelpIndexPage />);

    expect(
      screen.getByRole('link', { name: 'Email contact@thetimeline.cc' }).getAttribute('href'),
    ).toBe('mailto:contact@thetimeline.cc');
    expect(screen.getByRole('link', { name: 'Report a bug' }).getAttribute('href')).toContain(
      'issues/new?template=bug_report.yml',
    );
    expect(screen.getByRole('link', { name: 'Security' }).getAttribute('href')).toContain(
      '/security/policy',
    );
    expect(screen.getByRole('link', { name: 'Contribute' }).getAttribute('href')).toContain(
      '/blob/main/CONTRIBUTING.md',
    );

    cleanup();
    render(await HelpTopicPage({ params: Promise.resolve({ slug: 'documents' }) }));

    expect(screen.getByText(/Public GitHub issues must not contain customer content/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Email support' }).getAttribute('href')).toBe(
      'mailto:contact@thetimeline.cc',
    );
  });

  it('provides a safe, copyable agent install prompt and public source links', async () => {
    const writeText = vi.fn<(value: string) => Promise<void>>().mockResolvedValue();
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    setPublicSessionCache({ status: 'signed-out' });
    render(await HelpTopicPage({ params: Promise.resolve({ slug: 'agents' }) }));

    expect(
      screen.getByRole('heading', {
        level: 1,
        name: 'Connect your agent',
      }),
    ).toBeTruthy();
    expect(document.documentElement.innerHTML).toContain('"@type":"TechArticle"');
    expect(document.documentElement.innerHTML).toContain('/connectors/gemini.svg');
    expect(document.documentElement.innerHTML).toContain('/connectors/vscode.svg');
    expect(screen.queryByText(TIMELINE_PLUGIN_INSTALL_PROMPT)).toBeNull();
    for (const label of [
      'Client-specific setup',
      'Advanced setup',
      'What happens after setup',
      'Access and permissions',
    ]) {
      const summary = screen.getByText(label);
      expect(summary.closest('details')?.open).toBe(false);
      fireEvent.click(summary);
    }
    fireEvent.click(screen.getByRole('button', { name: 'Copy setup command' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(
        'Set up The Timeline - https://thetimeline.cc/llms.txt',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Copy Codex install prompt' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(TIMELINE_PLUGIN_INSTALL_PROMPT);
    });
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).toContain(
      'codex plugin marketplace add timborovkov/the-timeline-ai',
    );
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).toContain('codex plugin add timeline@timeline');
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).toContain(
      'The bundled MCP connection uses Timeline OAuth',
    );
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).toContain(
      'sign in to Timeline, choose the team to share',
    );
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).toContain(
      'The default grant is read plus capture (the capture checkbox is on by default)',
    );
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).toContain(
      'Never request agent:ask unless I explicitly ask',
    );
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).not.toContain('TIMELINE_MCP_KEY');
    expect(TIMELINE_PLUGIN_INSTALL_PROMPT).toContain('the timeline skill is installed');

    fireEvent.click(screen.getByRole('button', { name: 'Copy Claude Code install commands' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(TIMELINE_CLAUDE_PLUGIN_INSTALL_COMMAND);
    });
    expect(TIMELINE_CLAUDE_PLUGIN_INSTALL_COMMAND).toContain(
      'claude plugin marketplace add timborovkov/the-timeline-ai',
    );
    expect(TIMELINE_CLAUDE_PLUGIN_INSTALL_COMMAND).toContain(
      'claude plugin install timeline@timeline',
    );
    expect(screen.getByText('Start a Timeline-backed task')).toBeTruthy();
    expect(screen.queryByText(/third-party tools may have external side effects/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Copy skill prompt' }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith(TIMELINE_SKILL_INSTALL_PROMPT);
    });
    expect(TIMELINE_SKILL_INSTALL_PROMPT).toContain('/plugins/timeline/skills/timeline');
    expect(TIMELINE_SKILL_INSTALL_PROMPT).not.toContain('timeline-weekly-update');

    const skillLink = screen.getByRole('link', { name: 'View skill' });
    expect(skillLink.getAttribute('href')).toBe('https://thetimeline.cc/agents/SKILL.md');

    const codexInstallLink = screen.getByRole('link', { name: 'Read the Codex install guide' });
    expect(codexInstallLink.getAttribute('href')).toBe(
      'https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-codex',
    );
    expect(codexInstallLink.getAttribute('target')).toBe('_blank');
    expect(codexInstallLink.getAttribute('rel')).toBe('noreferrer');

    const claudeInstallLink = screen.getByRole('link', {
      name: 'Read the Claude Code install guide',
    });
    expect(claudeInstallLink.getAttribute('href')).toBe(
      'https://github.com/timborovkov/the-timeline-ai/tree/main/plugins/timeline/skills#install-in-claude-code',
    );
    expect(claudeInstallLink.getAttribute('target')).toBe('_blank');
    expect(claudeInstallLink.getAttribute('rel')).toBe('noreferrer');
    expect(screen.getByRole('link', { name: 'Sign in to open' })).toBeTruthy();
  });

  it('searches full guide content and provides a clear empty state', async () => {
    const user = userEvent.setup();
    render(<HelpIndexPage />);

    const search = screen.getByRole('searchbox', { name: 'Search guides' });
    expect(search.className).toContain('[&::-webkit-search-cancel-button]:appearance-none');
    await user.type(search, 'kanban');

    expect(screen.getByRole('link', { name: /Boards/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Upload and manage documents/ })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('1 guide found');

    await user.clear(search);
    await user.type(search, 'restart Codex');

    expect(
      screen.getByRole('link', { name: /Connect your agent to shared work memory/ }),
    ).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Boards/ })).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('1 guide found');

    await user.clear(search);
    await user.type(search, 'not a timeline feature');

    expect(screen.getByText('No guide matches “not a timeline feature”')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(screen.getByRole('link', { name: /Upload and manage documents/ })).toBeTruthy();
    expect((search as HTMLInputElement).value).toBe('');
  });
});

const helpChildRoutes = [
  {
    errorDescription:
      'This error did not change the guide content. Check your connection, then try again.',
    errorPageDescription: 'This Timeline guide could not be loaded.',
    ErrorComponent: HelpTopicError,
    pathname: '/help/documents',
    title: 'Guide',
  },
  {
    errorDescription:
      'This error did not send or change any support request. Check your connection, then try again.',
    errorPageDescription: 'The support request form could not be opened.',
    ErrorComponent: ContactError,
    pathname: '/help/contact',
    title: 'Contact support',
  },
  {
    errorDescription:
      'This error did not send or change any support request. Check your connection, then try again.',
    errorPageDescription: 'The support request form could not be loaded.',
    ErrorComponent: SupportError,
    pathname: '/help/support',
    title: 'Support',
  },
] as const;

describe('Help child route states', () => {
  it.each(helpChildRoutes)(
    'keeps Help context and lets keyboard users retry the $title error',
    async ({ errorDescription, errorPageDescription, ErrorComponent, pathname, title }) => {
      const user = userEvent.setup();
      const reset = vi.fn();
      fakes.pathname = pathname;

      render(
        <HelpShell>
          <ErrorComponent error={new Error('route failed')} reset={reset} />
        </HelpShell>,
      );

      expect(screen.getAllByRole('heading', { level: 1, name: title })).toHaveLength(1);
      expect(screen.getByRole('heading', { level: 1, name: title }).className).toContain(
        'text-2xl',
      );
      expect(screen.getByRole('heading', { level: 1, name: title }).className).not.toContain(
        'sm:text-4xl',
      );
      expect(screen.getByRole('navigation', { name: 'Help guides' })).toBeTruthy();
      expect(
        screen.getByRole('heading', { level: 2, name: `Unable to load ${title}` }),
      ).toBeTruthy();
      expect(screen.getByText(errorDescription)).toBeTruthy();
      expect(screen.getByText(errorPageDescription)).toBeTruthy();
      expect(
        within(screen.getByRole('navigation', { name: 'Help guides' }))
          .getByRole('link', {
            name: 'Support',
          })
          .getAttribute('aria-current'),
      ).toBe(pathname === '/help/contact' || pathname === '/help/support' ? 'page' : null);

      const retry = screen.getByRole('button', { name: 'Retry' });
      retry.focus();
      await user.keyboard('{Enter}');
      await user.keyboard('[Space]');

      expect(reset).toHaveBeenCalledTimes(2);
    },
  );

  it('offers direct email instead of looping back to a failed support route', () => {
    fakes.pathname = '/help/support';

    render(<SupportError error={new Error('route failed')} reset={vi.fn()} />);

    const supportLink = screen.getByRole('link', { name: 'Get support' });
    expect(supportLink.getAttribute('href')).toBe('mailto:contact@thetimeline.cc');
    expect(supportLink.getAttribute('target')).toBeNull();
  });
});
