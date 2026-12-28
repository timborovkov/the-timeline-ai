import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import type { ReactNode } from 'react';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  archive: vi.fn(),
  confirm: vi.fn(),
  loadPage: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('@/app/actions/chat'),
  () => ({ archiveChatSessionAction: fakes.archive }),
  () => import('@/app/actions/chat'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/collection-pages'),
  () => ({
    loadChatSessionsPageAction: fakes.loadPage,
  }),
  () => import('@/app/actions/collection-pages'),
);
await vi.mock(
  import.meta.resolve('@/components/collections/virtual-list'),
  async () => {
    const { createElement: h } = await import('react');
    return {
      VirtualList: ({
        items,
        renderItem,
        getItemKey,
      }: {
        items: { id: string }[];
        renderItem: (item: { id: string }, index: number) => ReactNode;
        getItemKey: (item: { id: string }, index: number) => string;
      }) =>
        h(
          'div',
          null,
          items.map((item, index) =>
            h('div', { key: getItemKey(item, index) }, renderItem(item, index)),
          ),
        ),
    };
  },
  () => import('@/components/collections/virtual-list'),
);
await vi.mock(
  import.meta.resolve('@/components/ui/app-dialog'),
  () => ({
    useAppDialog: () => ({ confirm: fakes.confirm, node: null }),
  }),
  () => import('@/components/ui/app-dialog'),
);
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    usePathname: () => '/app/chat',
    useRouter: () => ({ push: fakes.push, refresh: fakes.refresh }),
    useSearchParams: () => new URLSearchParams('session=session-1'),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async ({ run }: { run: () => Promise<{ error?: string }> }) => run(),
  }),
  () => import('@/lib/notify'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { renderToStaticMarkup } = await import('react-dom/server');

const { MobileSessionNav, SessionSidebar } = await import('./session-sidebar.js');

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function sessionFixture(
  overrides: Partial<{
    id: string;
    surface: string;
    title: string | null;
    pinnedEntityId: string | null;
    pinnedEntityName: string | null;
    updatedAt: string;
  }> = {},
) {
  return {
    id: 'session-1',
    surface: 'web',
    title: 'Launch review',
    pinnedEntityId: null,
    pinnedEntityName: null,
    updatedAt: new Date(Date.now() - WEEK_MS).toISOString(),
    ...overrides,
  };
}

function renderMobileNav({
  sessions,
  activeSessionId,
  activeTitle,
}: {
  sessions: ReturnType<typeof sessionFixture>[];
  activeSessionId: string | null;
  activeTitle?: string | null;
}) {
  const resolvedTitle =
    activeTitle !== undefined
      ? activeTitle
      : (sessions.find((session) => session.id === activeSessionId)?.title ?? null);
  return render(
    <MobileSessionNav
      activeSessionId={activeSessionId}
      activeTitle={resolvedTitle}
      sessions={sessions}
    />,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.confirm.mockResolvedValue(true);
  fakes.archive.mockResolvedValue({ ok: true });
  fakes.loadPage.mockResolvedValue({ sessions: [], nextCursor: null });
});

afterEach(() => {
  cleanup();
});

describe('MobileSessionNav', () => {
  it('archives the active chat and returns to a fresh session', async () => {
    const user = userEvent.setup();
    renderMobileNav({ activeSessionId: 'session-1', sessions: [sessionFixture()] });

    await user.click(screen.getByRole('button', { name: 'Archive chat: Launch review' }));

    await waitFor(() => {
      expect(fakes.archive).toHaveBeenCalledWith({ sessionId: 'session-1' });
      expect(fakes.push).toHaveBeenCalledWith('/app/chat');
    });
    // archiveChatSessionAction revalidates, so the push needs no separate refresh.
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('labels Telegram, Slack, and future-provider sessions on mobile and desktop', () => {
    const sessions = [
      sessionFixture({
        id: 'telegram-session',
        surface: 'telegram',
        title: 'Telegram answer',
      }),
      sessionFixture({
        id: 'slack-session',
        surface: 'slack',
        title: 'Slack answer',
      }),
      sessionFixture({
        id: 'future-session',
        surface: 'discord',
        title: 'Future answer',
      }),
    ];
    render(
      <>
        <SessionSidebar activeSessionId={null} sessions={sessions} />
        <MobileSessionNav activeSessionId={null} activeTitle={null} sessions={sessions} />
      </>,
    );

    expect(screen.getAllByLabelText('Telegram conversation')).toHaveLength(2);
    expect(screen.getAllByLabelText('Slack conversation')).toHaveLength(2);
    expect(screen.getAllByLabelText('External conversation')).toHaveLength(2);
  });

  it('marks the active desktop session and keeps its archive action keyboard reachable', () => {
    render(<SessionSidebar activeSessionId="session-1" sessions={[sessionFixture()]} />);

    expect(screen.getByRole('link', { name: /Launch review/ }).getAttribute('aria-current')).toBe(
      'page',
    );
    const archive = screen.getByRole('button', { name: 'Archive chat: Launch review' });
    expect(archive).toBeTruthy();
    expect(archive.closest('fieldset')?.className).toContain('opacity-0');
    expect(archive.closest('fieldset')?.className).toContain('group-hover:opacity-100');
    expect(archive.closest('fieldset')?.className).toContain('focus-within:opacity-100');
  });

  it('filters desktop and mobile session lists from the search field', async () => {
    const user = userEvent.setup();
    const sessions = [
      sessionFixture(),
      sessionFixture({
        id: 'session-2',
        title: 'Website requirements',
        updatedAt: new Date(Date.now() - 2 * WEEK_MS).toISOString(),
      }),
    ];
    render(
      <>
        <SessionSidebar activeSessionId={null} sessions={sessions} />
        <MobileSessionNav activeSessionId={null} activeTitle={null} sessions={sessions} />
      </>,
    );

    const searchFields = screen.getAllByRole('searchbox', { name: 'Search chats' });
    expect(searchFields).toHaveLength(2);
    for (const field of searchFields) {
      await user.type(field, 'website');
    }

    expect(screen.getAllByRole('link', { name: /Website requirements/ })).toHaveLength(2);
    expect(screen.queryByRole('link', { name: /Launch review/ })).toBeNull();
  });

  it('shows last-activity age, its instant, and short hairlines between rows', () => {
    const older = sessionFixture();
    const newer = sessionFixture({
      id: 'session-2',
      title: 'Website requirements',
      updatedAt: new Date(Date.now() - 2 * WEEK_MS).toISOString(),
    });
    const { container } = render(
      <>
        <SessionSidebar activeSessionId={null} sessions={[older, newer]} />
        <MobileSessionNav activeSessionId={null} activeTitle={null} sessions={[older, newer]} />
      </>,
    );

    expect(screen.getAllByText('7 days ago')).toHaveLength(2);
    expect(screen.getAllByText('14 days ago')).toHaveLength(2);
    const age = screen.getAllByText('7 days ago')[0];
    expect(age?.getAttribute('datetime')).toBe(older.updatedAt);
    expect(container.querySelectorAll('[data-session-rule="true"]')).toHaveLength(2);
    expect(container.querySelector('[data-session-rule="true"]')?.className).toContain('w-[60%]');
  });

  it('uses the resolved title when the active session is outside the listed window', () => {
    renderMobileNav({
      sessions: [sessionFixture()],
      activeSessionId: 'session-deep',
      activeTitle: 'Deep linked recap',
    });

    expect(screen.getByText('Deep linked recap')).toBeTruthy();
    expect(screen.queryByText('Current chat')).toBeNull();
  });

  it('keeps the loaded chats and retries in place when loading more loses the connection', async () => {
    const user = userEvent.setup();
    fakes.loadPage.mockRejectedValueOnce(new TypeError('Failed to fetch')).mockResolvedValueOnce({
      sessions: [sessionFixture({ id: 'session-2', title: 'Older chat' })],
      nextCursor: null,
    });
    render(
      <SessionSidebar activeSessionId={null} sessions={[sessionFixture()]} nextCursor="page-2" />,
    );

    await user.click(screen.getByRole('button', { name: 'Load more' }));
    const retry = await screen.findByRole('button', { name: /retry|try again/i });
    expect(screen.getByRole('link', { name: /Launch review/ })).toBeTruthy();

    await user.click(retry);
    expect(await screen.findByRole('link', { name: /Older chat/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Launch review/ })).toBeTruthy();
  });

  it('omits clock-relative age during SSR', () => {
    const session = sessionFixture();
    const html = renderToStaticMarkup(
      <SessionSidebar activeSessionId={null} sessions={[session]} />,
    );

    expect(html).not.toContain('days ago');
    expect(html).toContain(`dateTime="${session.updatedAt}"`);
    expect(html).not.toContain('title=');
  });
});
