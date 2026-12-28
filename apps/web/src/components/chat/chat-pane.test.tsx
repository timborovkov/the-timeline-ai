import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  useChat: vi.fn(),
  transports: [] as {
    options: {
      body?: () => unknown;
      fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    };
  }[],
}));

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
      options: {
        body?: () => unknown;
        fetch?: (url: string, init?: RequestInit) => Promise<Response>;
      };
      constructor(options: {
        body?: () => unknown;
        fetch?: (url: string, init?: RequestInit) => Promise<Response>;
      }) {
        this.options = options;
        fakes.transports.push({ options });
      }
    },
    lastAssistantMessageIsCompleteWithApprovalResponses: vi.fn(() => true),
  }),
  () => import('ai'),
);
await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/chat'),
  () => ({ unpinChatSessionAction: vi.fn() }),
  () => import('@/app/actions/chat'),
);
await vi.mock(
  import.meta.resolve('@/components/chat/tool-step'),
  () => ({
    ToolStep: ({ name }: { name: string }) => createElement('span', null, name),
  }),
  () => import('@/components/chat/tool-step'),
);

const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement, StrictMode, useEffect } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { chatHandoffKey } = await import('@/lib/chat-handoff');

const { ChatPane, ChatSurface } = await import('./chat-pane.js');

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  fakes.transports.length = 0;
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe('ChatPane', () => {
  it('renders empty-state suggestions for a team', () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(html).toContain('Ask anything about Acme');
    expect(html).toContain('What did the team work on yesterday?');
    expect(html).toContain('What&#x27;s outstanding right now?');
  });

  it('renders persisted messages and pinned object context', () => {
    fakes.useChat.mockReturnValue({
      messages: [
        { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'What is due?' }] },
        { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Send proposal [ev:abc]' }] },
      ],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: 'session-1',
        initialMessages: [],
        pinnedEntityId: 'object-1',
        pinnedEntityName: 'Proposal',
      }),
    );

    expect(html).toContain('About');
    expect(html).toContain('Proposal');
    expect(html).toContain('What is due?');
    expect(html).toContain('Send proposal');
    expect(html).toContain('Agent');
    expect(html).not.toContain('>Acme</span>');
  });

  it('never renders a raw pinned object id as its fallback label', () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });
    const uuid = '8e5b28ae-4ba1-4a52-9d8f-7e9fb57be7a4';
    const { container } = render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: 'session-1',
        initialMessages: [],
        pinnedEntityId: uuid,
        pinnedEntityName: null,
      }),
    );
    expect(container.textContent).toContain('Unavailable object');
    expect(container.textContent).not.toContain(uuid);
  });

  it('renders linked context badges for the conversation trail', () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });
    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: 'session-1',
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
        contextTrail: [
          {
            kind: 'document',
            href: '/app/documents/55555555-5555-4555-8555-555555555555',
            label: 'Q3 contract',
            documentId: '55555555-5555-4555-8555-555555555555',
          },
          {
            kind: 'object',
            href: '/app/objects/44444444-4444-4444-8444-444444444444',
            label: 'Launch plan',
            objectId: '44444444-4444-4444-8444-444444444444',
          },
        ],
      }),
    );
    expect(html).toContain('Conversation context');
    expect(html).toContain('Q3 contract');
    expect(html).toContain('Launch plan');
    expect(html).toContain('/app/documents/55555555-5555-4555-8555-555555555555');
  });

  it('inserts line breaks, ignores composing Enter, and sends the full prompt with Enter', async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn();
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage,
      status: 'ready',
      error: null,
    });

    render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    const composer = screen.getByRole('textbox', { name: /Ask the timeline/ });
    await user.type(composer, 'What changed?{Shift>}{Enter}{/Shift}Which blockers remain?');

    fireEvent.keyDown(composer, { key: 'Enter', isComposing: true });
    fireEvent.keyDown(composer, { key: 'Enter', keyCode: 229 });
    expect(sendMessage).not.toHaveBeenCalled();

    await user.keyboard('{Enter}');

    expect(sendMessage).toHaveBeenCalledOnce();
    expect(sendMessage).toHaveBeenCalledWith({
      text: 'What changed?\nWhich blockers remain?',
    });
  });

  it('keeps a draft while an answer streams and stops the answer on request', async () => {
    const user = userEvent.setup();
    const sendMessage = vi.fn();
    const stop = vi.fn();
    const chat = {
      messages: [{ id: 'u1', role: 'user', parts: [{ type: 'text', text: 'What is due?' }] }],
      sendMessage,
      stop,
      status: 'streaming',
      error: null,
    };
    fakes.useChat.mockReturnValue(chat);
    const pane = createElement(ChatPane, {
      teamId: 'team-1',
      teamName: 'Acme',
      sessionId: 'session-1',
      initialMessages: [],
      pinnedEntityId: null,
      pinnedEntityName: null,
    });
    const { rerender } = render(pane);

    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: /Ask the timeline/,
    });
    await user.type(composer, 'And next week?{Enter}');
    expect(sendMessage).not.toHaveBeenCalled();
    expect(composer.value).toBe('And next week?');

    await user.click(screen.getByRole('button', { name: 'Stop' }));
    expect(stop).toHaveBeenCalledOnce();

    fakes.useChat.mockReturnValue({ ...chat, status: 'ready' });
    rerender(createElement(ChatPane, { ...pane.props }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(sendMessage).toHaveBeenCalledWith({ text: 'And next week?' });
    expect(composer.value).toBe('');
  });

  it('asks a failed question again without touching the draft or replaying approvals', async () => {
    const user = userEvent.setup();
    const regenerate = vi.fn();
    const question = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'What is due?' }] };
    const chat = {
      messages: [question],
      sendMessage: vi.fn(),
      regenerate,
      status: 'error',
      error: new Error('Connection lost'),
    };
    fakes.useChat.mockReturnValue(chat);
    const pane = createElement(ChatPane, {
      teamId: 'team-1',
      teamName: 'Acme',
      sessionId: 'session-1',
      initialMessages: [],
      pinnedEntityId: null,
      pinnedEntityName: null,
    });
    const { rerender } = render(pane);
    const composer = screen.getByRole<HTMLTextAreaElement>('textbox', {
      name: /Ask the timeline/,
    });
    await user.type(composer, 'Another thought');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(regenerate).toHaveBeenCalledOnce();
    expect(composer.value).toBe('Another thought');
    expect(screen.getByText('What is due?')).toBeTruthy();

    fakes.useChat.mockReturnValue({
      ...chat,
      messages: [
        question,
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'tool-execute_board_create',
              toolCallId: 'call-1',
              state: 'approval-responded',
              input: {},
              approval: { id: 'approval-1', approved: true },
            },
          ],
        },
      ],
    });
    rerender(createElement(ChatPane, { ...pane.props }));
    expect(screen.getByText('Connection lost')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('does not render finished messages again while typing or streaming', async () => {
    const user = userEvent.setup();
    let reads = 0;
    const finished = {
      id: 'a1',
      role: 'assistant',
      parts: [
        {
          type: 'text',
          get text() {
            reads += 1;
            return 'Finished answer';
          },
        },
      ],
    };
    const ask = { id: 'u2', role: 'user', parts: [{ type: 'text', text: 'More?' }] };
    const streaming = (text: string) => ({
      messages: [finished, ask, { id: 'a2', role: 'assistant', parts: [{ type: 'text', text }] }],
      sendMessage: vi.fn(),
      addToolApprovalResponse,
      status: 'streaming',
      error: null,
    });
    const addToolApprovalResponse = vi.fn();
    fakes.useChat.mockReturnValue(streaming('One'));
    const pane = createElement(ChatPane, {
      teamId: 'team-1',
      teamName: 'Acme',
      sessionId: 'session-1',
      initialMessages: [],
      pinnedEntityId: null,
      pinnedEntityName: null,
    });
    const { rerender } = render(pane);
    const initialReads = reads;
    expect(initialReads).toBeGreaterThan(0);

    fakes.useChat.mockReturnValue(streaming('One two'));
    rerender(createElement(ChatPane, { ...pane.props }));
    expect(screen.getByText('One two')).toBeTruthy();
    await user.type(screen.getByRole('textbox', { name: /Ask the timeline/ }), 'draft');
    expect(reads).toBe(initialReads);
  });

  it('consumes a Home handoff and sends it exactly once after SDK effect cleanup', async () => {
    const lifecycle: string[] = [];
    const sendMessage = vi.fn(() => {
      lifecycle.push('send');
    });
    fakes.useChat.mockImplementation(function useChatWithLifecycle() {
      useEffect(
        () => () => {
          lifecycle.push('stop');
        },
        [],
      );
      return { messages: [], sendMessage, status: 'ready', error: null };
    });
    window.sessionStorage.setItem(
      chatHandoffKey('team-1'),
      JSON.stringify({ prompt: 'What changed?', createdAt: Date.now() }),
    );

    render(
      createElement(
        StrictMode,
        null,
        createElement(ChatPane, {
          teamId: 'team-1',
          teamName: 'Acme',
          sessionId: null,
          initialMessages: [],
          pinnedEntityId: null,
          pinnedEntityName: null,
        }),
      ),
    );

    await waitFor(() => {
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
    expect(lifecycle.slice(0, 2)).toEqual(['stop', 'send']);
    expect(sendMessage).toHaveBeenCalledWith({ text: 'What changed?' });
    expect(window.sessionStorage.getItem(chatHandoffKey('team-1'))).toBeNull();
  });

  it('applies contextual Ask handoff to the first persisted session', async () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });
    window.sessionStorage.setItem(
      chatHandoffKey('team-1'),
      JSON.stringify({
        createdAt: Date.now(),
        context: {
          pathname: '/app/objects/018f22e2-7a9b-7cc3-98c4-3a2b1c0d9e8f',
          routeKind: 'object-detail',
          objectId: '018f22e2-7a9b-7cc3-98c4-3a2b1c0d9e8f',
        },
        pinnedEntityId: '018f22e2-7a9b-7cc3-98c4-3a2b1c0d9e8f',
        pinnedEntityName: 'Launch plan',
      }),
    );

    render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    await waitFor(() => {
      expect(window.sessionStorage.getItem(chatHandoffKey('team-1'))).toBeNull();
      expect(fakes.transports.at(-1)?.options.body?.()).toMatchObject({
        startNewSession: true,
        pinnedEntityId: '018f22e2-7a9b-7cc3-98c4-3a2b1c0d9e8f',
        dashboardContext: {
          routeKind: 'object-detail',
          objectId: '018f22e2-7a9b-7cc3-98c4-3a2b1c0d9e8f',
        },
      });
    });
    expect(screen.getByRole('link', { name: 'About Launch plan' })).toBeTruthy();
    expect(window.sessionStorage.getItem(chatHandoffKey('team-1'))).toBeNull();
  });

  it('retries session creation with its handoff after the first request fails', async () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });
    window.sessionStorage.setItem(
      chatHandoffKey('team-1'),
      JSON.stringify({
        createdAt: Date.now(),
        context: {
          pathname: '/app/objects/44444444-4444-4444-8444-444444444444',
          routeKind: 'object-detail',
        },
        pinnedEntityId: '44444444-4444-4444-8444-444444444444',
      }),
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'rate_limited' }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        }),
      ),
    );

    render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    await waitFor(() => {
      expect(window.sessionStorage.getItem(chatHandoffKey('team-1'))).toBeNull();
      expect(fakes.transports.at(-1)?.options.body?.()).toMatchObject({
        startNewSession: true,
        pinnedEntityId: '44444444-4444-4444-8444-444444444444',
      });
    });
    await expect(fakes.transports.at(-1)?.options.fetch?.('/api/chat')).rejects.toThrow();
    expect(fakes.transports.at(-1)?.options.body?.()).toMatchObject({
      startNewSession: true,
      pinnedEntityId: '44444444-4444-4444-8444-444444444444',
      dashboardContext: { routeKind: 'object-detail' },
    });
  });

  it('retries session creation when a successful stream has no persisted session id', async () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });
    window.sessionStorage.setItem(
      chatHandoffKey('team-1'),
      JSON.stringify({
        createdAt: Date.now(),
        context: {
          pathname: '/app/boards/66666666-6666-4666-8666-666666666666',
          routeKind: 'board-detail',
        },
        pinnedEntityId: '66666666-6666-4666-8666-666666666666',
      }),
    );
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('streamed answer')));

    render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    await waitFor(() => {
      expect(window.sessionStorage.getItem(chatHandoffKey('team-1'))).toBeNull();
      expect(fakes.transports.at(-1)?.options.body?.()).toMatchObject({
        startNewSession: true,
        pinnedEntityId: '66666666-6666-4666-8666-666666666666',
      });
    });
    await expect(fakes.transports.at(-1)?.options.fetch?.('/api/chat')).resolves.toBeInstanceOf(
      Response,
    );
    expect(fakes.transports.at(-1)?.options.body?.()).toMatchObject({
      startNewSession: true,
      pinnedEntityId: '66666666-6666-4666-8666-666666666666',
      dashboardContext: { routeKind: 'board-detail' },
    });
  });

  it('renders assistant markdown text parts with numbered citation markers', () => {
    const eventId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    fakes.useChat.mockReturnValue({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: `**Sales & outreach:**\n- Follow-up scheduled [ev:${eventId}].`,
            },
          ],
        },
      ],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(html).toContain('<strong');
    expect(html).toContain('Sales &amp; outreach:');
    expect(html).toContain('<ul');
    expect(html).toContain('list-disc');
    expect(html).toContain('<li');
    expect(html).toContain('Citation 1');
    expect(html).not.toContain('[ev:aaaaaaaa]');
    expect(html).not.toContain('Open reference [ev:aaaaaaaa]');
    expect(html).not.toContain('**Sales');
    expect(html).not.toContain('- Follow-up');
  });

  it('numbers citations across every text part of one assistant message', () => {
    const eventId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    const objectId = '11111111-2222-4333-8444-555555555555';
    fakes.useChat.mockReturnValue({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            { type: 'text', text: `First source [ev:${eventId}].` },
            {
              type: 'text',
              text: `Then another [ent:${objectId}] and the first again [ev:${eventId}].`,
            },
          ],
        },
      ],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(html.match(/aria-label="Citation 1"/g)?.length).toBe(2);
    expect(html).toContain('aria-label="Citation 2"');
    expect(html).not.toContain('aria-label="Citation 3"');
  });

  it('preserves numeric labels and paragraph newlines in assistant text parts', () => {
    fakes.useChat.mockReturnValue({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: '2024. Signed pilot\n2026. Expansion pending\n\nCall notes:\n  - indented note',
            },
          ],
        },
      ],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(html).not.toContain('list-decimal');
    expect(html).not.toContain('start="2024"');
    expect(html).toContain('2024. Signed pilot\n2026. Expansion pending');
    expect(html).toContain('Call notes:\n  - indented note');
  });

  it('renders ordered markdown lists that start at one', () => {
    fakes.useChat.mockReturnValue({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [{ type: 'text', text: '1. First step\n2. Second step' }],
        },
      ],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(html).toContain('<ol');
    expect(html).toContain('list-decimal');
    expect(html).toContain('Second step');
  });

  it('renders markdown tables with inline formatting and citations', () => {
    const eventId = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
    fakes.useChat.mockReturnValue({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: [
                'Action Points',
                '',
                '| # | Action | Owner | When |',
                '|---|--------|-------|------|',
                `| 1 | **Register domains** [ev:${eventId}] | Remy | ASAP |`,
              ].join('\n'),
            },
          ],
        },
      ],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(html).toContain('<table');
    expect(html).toContain('<thead');
    expect(html).toContain('<tbody');
    expect(html).toContain('<th');
    expect(html).toContain('<td');
    expect(html).toContain('<strong');
    expect(html).toContain('Register domains');
    expect(html).toContain('Citation 1');
    expect(html).not.toContain('[ev:aaaaaaaa]');
    expect(html).not.toContain('|---|--------|-------|------|');
  });

  it('renders markdown tables without optional outer pipes', () => {
    fakes.useChat.mockReturnValue({
      messages: [
        {
          id: 'a1',
          role: 'assistant',
          parts: [
            {
              type: 'text',
              text: ['Action | Owner', '--- | ---', 'Register domains | Remy'].join('\n'),
            },
          ],
        },
      ],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const html = renderToStaticMarkup(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(html).toContain('<table');
    expect(html).toContain('Register domains');
    expect(html).not.toContain('--- | ---');
  });

  it('resets chat transport state when initialSessionId becomes null', () => {
    const transportRequests: { sessionId: string | null; startNewSession: boolean }[] = [];
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });

    const { rerender } = render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: 'stale-session',
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );
    const firstTransportOptions = fakes.transports.at(-1)?.options;
    transportRequests.push(
      firstTransportOptions?.body?.() as { sessionId: string | null; startNewSession: boolean },
    );

    rerender(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    const secondTransportOptions = fakes.transports.at(-1)?.options;
    transportRequests.push(
      secondTransportOptions?.body?.() as { sessionId: string | null; startNewSession: boolean },
    );

    expect(transportRequests).toHaveLength(2);
    expect(transportRequests[0]).toMatchObject({
      sessionId: 'stale-session',
      startNewSession: false,
    });
    expect(transportRequests[1]).toMatchObject({
      sessionId: undefined,
      startNewSession: true,
    });
  });

  it('shows context badges from a floating-Ask handoff on a new full Ask', async () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });
    window.sessionStorage.setItem(
      chatHandoffKey('team-1'),
      JSON.stringify({
        createdAt: Date.now(),
        context: { pathname: '/app/connections', routeKind: 'sources' },
        contextTrail: [
          { kind: 'page', href: '/app/connections', label: 'Connections' },
          {
            kind: 'object',
            href: '/app/objects/44444444-4444-4444-8444-444444444444',
            label: 'Project Atlas',
            objectId: '44444444-4444-4444-8444-444444444444',
          },
        ],
      }),
    );

    render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    expect(await screen.findByLabelText('Conversation context')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Connections' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Project Atlas' })).toBeTruthy();
  });

  it('applies handoff dashboard context to an existing session without sending a prompt', async () => {
    const sendMessage = vi.fn();
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage,
      status: 'ready',
      error: null,
    });
    window.sessionStorage.setItem(
      chatHandoffKey('team-1'),
      JSON.stringify({
        createdAt: Date.now(),
        prompt: 'What changed?',
        context: {
          pathname: '/app/calendar',
          routeKind: 'calendar',
          calendarDate: '2026-08-17',
          calendarView: 'week',
          search: { date: '2026-08-17' },
        },
        contextTrail: [{ kind: 'page', href: '/app/calendar', label: 'Calendar' }],
      }),
    );

    render(
      createElement(ChatPane, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
      }),
    );

    await waitFor(() => {
      expect(window.sessionStorage.getItem(chatHandoffKey('team-1'))).toBeNull();
      expect(fakes.transports.at(-1)?.options.body?.()).toMatchObject({
        sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
        startNewSession: false,
        dashboardContext: {
          routeKind: 'calendar',
          calendarDate: '2026-08-17',
          search: { date: '2026-08-17' },
        },
      });
    });
    expect(sendMessage).not.toHaveBeenCalled();
    expect(await screen.findByRole('link', { name: 'Calendar' })).toBeTruthy();
  });

  it('can skip consuming a pending handoff', () => {
    fakes.useChat.mockReturnValue({
      messages: [],
      sendMessage: vi.fn(),
      status: 'ready',
      error: null,
    });
    window.sessionStorage.setItem(
      chatHandoffKey('team-1'),
      JSON.stringify({
        createdAt: Date.now(),
        contextTrail: [{ kind: 'page', href: '/app/connections', label: 'Connections' }],
      }),
    );

    render(
      createElement(ChatSurface, {
        teamId: 'team-1',
        teamName: 'Acme',
        sessionId: null,
        initialMessages: [],
        pinnedEntityId: null,
        pinnedEntityName: null,
        consumeHandoff: false,
      }),
    );

    expect(window.sessionStorage.getItem(chatHandoffKey('team-1'))).not.toBeNull();
    expect(screen.queryByLabelText('Conversation context')).toBeNull();
  });
});
