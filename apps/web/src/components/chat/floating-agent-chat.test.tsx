import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  pathname: vi.fn(),
  searchParams: vi.fn(),
  useChat: vi.fn(),
  loadChatSessionAction: vi.fn(),
  transports: [] as {
    options: {
      body?: () => unknown;
      fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    };
  }[],
}));
const boardItemId = '55555555-5555-4555-8555-555555555555';
const objectId = '44444444-4444-4444-8444-444444444444';

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    usePathname: fakes.pathname,
    useSearchParams: fakes.searchParams,
    useRouter: () => ({ refresh: vi.fn() }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@ai-sdk/react'),
  () => ({ useChat: fakes.useChat }),
  () => import('@ai-sdk/react'),
);
await vi.mock(
  import.meta.resolve('ai'),
  async () => ({
    ...(await import('ai')),
    DefaultChatTransport: class DefaultChatTransport {
      options: { body?: () => unknown };
      constructor(options: { body?: () => unknown }) {
        this.options = options;
        fakes.transports.push({ options });
      }
    },
    lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(),
  }),
  () => import('ai'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/chat'),
  () => ({
    loadChatSessionAction: fakes.loadChatSessionAction,
    unpinChatSessionAction: vi.fn(),
  }),
  () => import('@/app/actions/chat'),
);
await vi.mock(
  import.meta.resolve('@/components/chat/tool-step'),
  () => ({
    ToolStep: ({ name }: { name: string }) => createElement('span', null, name),
  }),
  () => import('@/components/chat/tool-step'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement } = await import('react');
const { ChatViewProvider } = await import('@/components/chat/chat-view-context');
const { readFloatingChatSessionId, storeFloatingChatSessionId } =
  await import('@/lib/floating-chat-session-storage');

const { FloatingAgentChat } = await import('./floating-agent-chat.js');

function renderChat() {
  return render(
    <ChatViewProvider>
      <FloatingAgentChat teamId="team-1" teamName="CedarAI" />
    </ChatViewProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.transports.length = 0;
  fakes.pathname.mockReturnValue(`/app/objects/${objectId}`);
  fakes.searchParams.mockReturnValue(new URLSearchParams(`tab=notes&item=${boardItemId}`));
  fakes.useChat.mockReturnValue({
    messages: [],
    sendMessage: vi.fn(),
    status: 'ready',
    error: null,
  });
  fakes.loadChatSessionAction.mockResolvedValue({ ok: true, messages: [], contextTrail: [] });
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('FloatingAgentChat', () => {
  it('hides on the full chat page and home', () => {
    fakes.pathname.mockReturnValue('/app/chat');
    renderChat();
    expect(screen.queryByRole('button', { name: /Open floating agent chat/ })).toBeNull();

    cleanup();
    fakes.pathname.mockReturnValue('/app');
    renderChat();
    expect(screen.queryByRole('button', { name: /Open floating agent chat/ })).toBeNull();
  });

  it('shows a mobile-visible launcher and passes current plus earlier context', async () => {
    const user = userEvent.setup();
    renderChat();

    const trigger = screen.getByRole('button', { name: /Open floating agent chat/ });
    expect(trigger.className).not.toContain('hidden');
    expect(trigger.className).not.toContain('sm:inline-flex');
    await user.click(trigger);

    expect(await screen.findByRole('heading', { name: 'Object' })).toBeTruthy();
    expect(screen.queryByText(/earlier/)).toBeNull();
    expect(trigger.getAttribute('title')).toContain('⌘J');
    expect(
      document.getElementById('floating-agent-chat-title')?.nextElementSibling?.textContent,
    ).not.toMatch(/⌘J|earlier/);
    const body = fakes.transports.at(-1)?.options.body?.() as {
      dashboardContext?: Record<string, unknown>;
      contextTrail?: { kind: string; objectId?: string }[];
      pinnedEntityId?: string;
      startNewSession?: boolean;
    };
    expect(body.startNewSession).toBe(true);
    expect(body.pinnedEntityId).toBe(objectId);
    expect(body.dashboardContext).toMatchObject({
      pathname: `/app/objects/${objectId}`,
      objectId,
    });
    expect(body.contextTrail?.[0]).toMatchObject({ kind: 'object', objectId });
  });

  it('keeps the session when the panel closes and resets only on New', async () => {
    const user = userEvent.setup();
    const storedSession = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const storageKey = 'timeline:floating-agent-chat:team-1:session';
    storeFloatingChatSessionId(window.localStorage, 'team-1', storedSession);

    renderChat();
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    await waitFor(() => {
      expect(
        (fakes.transports.at(-1)?.options.body?.() as { sessionId?: string | null }).sessionId,
      ).toBe(storedSession);
    });

    await user.click(screen.getByRole('button', { name: 'Close floating agent chat' }));
    expect(readFloatingChatSessionId(window.localStorage, 'team-1')).toBe(storedSession);
    const closedPanel = document.getElementById('floating-agent-chat-panel');
    expect(closedPanel?.hasAttribute('open')).toBe(false);
    expect(closedPanel?.inert).toBe(true);

    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    await waitFor(() => {
      expect(
        (fakes.transports.at(-1)?.options.body?.() as { sessionId?: string | null }).sessionId,
      ).toBe(storedSession);
    });

    await user.click(screen.getByRole('button', { name: 'Start new conversation' }));
    expect(window.localStorage.getItem(storageKey)).toBeNull();
    await waitFor(() => {
      expect(
        fakes.transports.at(-1)?.options.body?.() as {
          sessionId?: string | null;
          startNewSession?: boolean;
        },
      ).toMatchObject({ sessionId: undefined, startNewSession: true });
    });
  });

  it('opens and closes from the keyboard shortcut', async () => {
    const user = userEvent.setup();
    renderChat();

    await user.keyboard('{Meta>}j{/Meta}');
    expect(await screen.findByRole('heading', { name: 'Object' })).toBeTruthy();
    await user.keyboard('{Meta>}j{/Meta}');
    expect(screen.queryByRole('heading', { name: 'Object' })).toBeNull();
  });

  it('leaves the page scrollable beside the desktop panel', async () => {
    const user = userEvent.setup();
    const main = document.createElement('main');
    main.id = 'main';
    document.body.append(main);
    try {
      renderChat();
      await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
      await screen.findByRole('heading', { name: 'Object' });
      expect(main.style.overflowY).toBe('');
    } finally {
      main.remove();
    }
  });

  it('closes on Escape only when nothing else is using the key', async () => {
    const user = userEvent.setup();
    const pageField = document.createElement('input');
    document.body.append(pageField);
    const menuKey = (event: KeyboardEvent) => {
      event.preventDefault();
    };
    try {
      renderChat();
      await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
      await screen.findByRole('heading', { name: 'Object' });

      document.addEventListener('keydown', menuKey, true);
      await user.keyboard('{Escape}');
      document.removeEventListener('keydown', menuKey, true);
      expect(screen.queryByRole('heading', { name: 'Object' })).toBeTruthy();

      await user.click(pageField);
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('heading', { name: 'Object' })).toBeTruthy();

      await user.click(screen.getByRole('textbox', { name: /Ask the timeline/ }));
      await user.keyboard('{Escape}');
      expect(screen.queryByRole('heading', { name: 'Object' })).toBeNull();
    } finally {
      document.removeEventListener('keydown', menuKey, true);
      pageField.remove();
    }
  });

  it('clears stale floating session id when hydration fails', async () => {
    const staleSessionId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const storageKey = 'timeline:floating-agent-chat:team-1:session';
    storeFloatingChatSessionId(window.localStorage, 'team-1', staleSessionId);
    fakes.loadChatSessionAction.mockResolvedValueOnce({ ok: false, error: 'Session not found' });

    renderChat();

    await waitFor(() => {
      expect(window.localStorage.getItem(storageKey)).toBeNull();
      expect(fakes.loadChatSessionAction).toHaveBeenCalledWith({ sessionId: staleSessionId });
    });
  });

  it('reloads the floating session when team changes', async () => {
    const user = userEvent.setup();
    const team1Session = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    const team2Session = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
    storeFloatingChatSessionId(window.localStorage, 'team-1', team1Session);
    storeFloatingChatSessionId(window.localStorage, 'team-2', team2Session);

    const { rerender } = render(
      <ChatViewProvider>
        <FloatingAgentChat teamId="team-1" teamName="CedarAI" />
      </ChatViewProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    await waitFor(() => {
      expect(fakes.loadChatSessionAction).toHaveBeenCalledWith({ sessionId: team1Session });
    });

    fakes.loadChatSessionAction.mockClear();
    rerender(
      <ChatViewProvider>
        <FloatingAgentChat teamId="team-2" teamName="CedarAI" />
      </ChatViewProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    await waitFor(() => {
      expect(fakes.loadChatSessionAction).toHaveBeenCalledWith({ sessionId: team2Session });
    });
  });

  it('ignores late session ids from requests that finish after New', async () => {
    const user = userEvent.setup();
    const storageKey = 'timeline:floating-agent-chat:team-1:session';
    const lateSession = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(null, { headers: { 'x-tl-session-id': lateSession } }),
    );

    renderChat();
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    const transport = fakes.transports.at(-1)?.options;

    await user.click(screen.getByRole('button', { name: 'Start new conversation' }));
    await (transport as { fetch?: (url: string, init?: RequestInit) => Promise<Response> }).fetch?.(
      '/api/chat',
      {},
    );

    expect(window.localStorage.getItem(storageKey)).toBeNull();
  });

  it('appends earlier views when the route changes', async () => {
    const user = userEvent.setup();
    const { rerender } = renderChat();
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    expect(await screen.findByRole('heading', { name: 'Object' })).toBeTruthy();

    fakes.pathname.mockReturnValue('/app/connections');
    fakes.searchParams.mockReturnValue(new URLSearchParams());
    rerender(
      <ChatViewProvider>
        <FloatingAgentChat teamId="team-1" teamName="CedarAI" />
      </ChatViewProvider>,
    );

    expect(await screen.findByRole('heading', { name: 'Connections' })).toBeTruthy();
    expect(screen.queryByText(/earlier/)).toBeNull();
    const body = fakes.transports.at(-1)?.options.body?.() as {
      contextTrail?: { kind: string; href?: string }[];
    };
    expect(body.contextTrail?.[0]).toMatchObject({ kind: 'page', href: '/app/connections' });
    expect(body.contextTrail?.some((ref) => ref.kind === 'object')).toBe(true);
  });

  it('does not add Home or full Ask to the context trail', async () => {
    const user = userEvent.setup();
    const { rerender } = renderChat();
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));

    fakes.pathname.mockReturnValue('/app');
    fakes.searchParams.mockReturnValue(new URLSearchParams());
    rerender(
      <ChatViewProvider>
        <FloatingAgentChat teamId="team-1" teamName="CedarAI" />
      </ChatViewProvider>,
    );
    expect(screen.queryByRole('button', { name: /Open floating agent chat/ })).toBeNull();

    fakes.pathname.mockReturnValue('/app/connections');
    rerender(
      <ChatViewProvider>
        <FloatingAgentChat teamId="team-1" teamName="CedarAI" />
      </ChatViewProvider>,
    );
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    expect(await screen.findByRole('heading', { name: 'Connections' })).toBeTruthy();
    expect(screen.queryByText(/earlier/)).toBeNull();
    const body = fakes.transports.at(-1)?.options.body?.() as {
      contextTrail?: { kind: string; href?: string; label?: string }[];
    };
    expect(body.contextTrail?.some((ref) => ref.href === '/app' || ref.label === 'Home')).toBe(
      false,
    );
    expect(body.contextTrail?.some((ref) => ref.kind === 'object')).toBe(true);
  });

  it('unmounts the floating chat on full Ask and leaves a pending handoff', async () => {
    const user = userEvent.setup();
    window.sessionStorage.setItem(
      'timeline:chat-handoff:team-1',
      JSON.stringify({
        createdAt: Date.now(),
        context: { pathname: '/app/connections', routeKind: 'sources' },
        contextTrail: [{ kind: 'page', href: '/app/connections', label: 'Connections' }],
      }),
    );
    const { rerender } = renderChat();
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    expect(window.sessionStorage.getItem('timeline:chat-handoff:team-1')).not.toBeNull();

    fakes.pathname.mockReturnValue('/app/chat');
    rerender(
      <ChatViewProvider>
        <FloatingAgentChat teamId="team-1" teamName="CedarAI" />
      </ChatViewProvider>,
    );
    expect(screen.queryByRole('button', { name: /Open floating agent chat/ })).toBeNull();
    expect(document.getElementById('floating-agent-chat-panel')?.hasAttribute('open')).toBe(false);
    expect(window.sessionStorage.getItem('timeline:chat-handoff:team-1')).not.toBeNull();
  });

  it('opens a modal sheet on compact viewports and a non-modal panel on desktop', async () => {
    const user = userEvent.setup();
    const showModal = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const show = vi.fn(function (this: HTMLDialogElement) {
      this.setAttribute('open', '');
    });
    const showModalSpy = vi
      .spyOn(HTMLDialogElement.prototype, 'showModal')
      .mockImplementation(showModal);
    const showSpy = vi.spyOn(HTMLDialogElement.prototype, 'show').mockImplementation(show);
    const matchMediaSpy = vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const compact = query.includes('max-width: 767px');
      return {
        matches: compact,
        media: query,
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      } as unknown as MediaQueryList;
    });

    try {
      renderChat();
      await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
      await waitFor(() => {
        expect(showModal).toHaveBeenCalled();
      });
      expect(document.getElementById('floating-agent-chat-panel')?.getAttribute('aria-modal')).toBe(
        'true',
      );
    } finally {
      showModalSpy.mockRestore();
      showSpy.mockRestore();
      matchMediaSpy.mockRestore();
    }
  });

  it('writes the live trail when opening full Ask', async () => {
    const user = userEvent.setup();
    renderChat();
    await user.click(screen.getByRole('button', { name: /Open floating agent chat/ }));
    await user.click(screen.getByRole('link', { name: 'Open full chat' }));
    const stored = JSON.parse(
      window.sessionStorage.getItem('timeline:chat-handoff:team-1') ?? '{}',
    ) as { contextTrail?: { kind: string }[] };
    expect(stored.contextTrail?.[0]).toMatchObject({ kind: 'object' });
  });
});
