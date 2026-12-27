import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
// Test environment: happy-dom

/**
 * The full search page is the durable fallback when palette preview is not
 * enough. These tests cover the request contract, visible warnings, and link
 * rendering that users rely on for deeper search sessions.
 */

const fakes = vi.hoisted(() => ({
  replace: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ replace: fakes.replace }),
  }),
  () => import('next/navigation'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { GlobalSearchPage } = await import('./global-search-page.js');

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json' },
  });
}

function inputValue(element: HTMLElement): string {
  if (element instanceof HTMLInputElement) {
    return element.value;
  }
  throw new Error('Expected an input element.');
}

async function openFilters(user: ReturnType<typeof userEvent.setup>): Promise<void> {
  const trigger = screen.getAllByRole('button', { name: /^Filters/ })[0];
  if (!trigger) throw new Error('Missing filter trigger');
  await user.click(trigger);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      jsonResponse({
        ok: true,
        query: 'launch',
        mode: 'full',
        warnings: [],
        results: [],
      }),
    ),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('GlobalSearchPage', () => {
  it('applies result type filters to the global search request', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);

    render(<GlobalSearchPage initialQuery="launch" />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Result types' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Documents' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Tasks' }));

    await waitFor(() => {
      const lastCall = fetchMock.mock.calls.at(-1);
      const init = lastCall?.[1];
      expect(init?.body).toContain('"kinds":["document_chunk","task"]');
    });
  });

  it('submits a new query and updates the URL', async () => {
    const user = userEvent.setup();

    render(<GlobalSearchPage initialQuery="launch" />);

    await user.clear(screen.getByRole('searchbox', { name: 'Search everything' }));
    await user.type(screen.getByRole('searchbox', { name: 'Search everything' }), 'github docs');
    await user.click(screen.getByRole('button', { name: 'Search' }));

    await waitFor(() => {
      expect(fakes.replace).toHaveBeenCalledWith('/app/search?q=github+docs');
    });
  });

  it('keeps applied filters in the shareable search URL', async () => {
    const user = userEvent.setup();

    render(<GlobalSearchPage initialQuery="launch" />);

    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Result types' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Documents' }));
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Timeline source' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Slack' }));
    await user.keyboard('{Escape}');
    await user.type(screen.getByLabelText('From'), '2026-06-01');
    await user.type(screen.getByLabelText('To'), '2026-06-30');

    await waitFor(() => {
      expect(fakes.replace).toHaveBeenCalledWith(
        '/app/search?q=launch&type=documents&source=slack&from=2026-06-01&to=2026-06-30',
      );
    });
  });

  it('sends source and date filters to global search', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);

    render(<GlobalSearchPage initialQuery="launch" />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Timeline source' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Slack' }));
    await user.keyboard('{Escape}');
    await user.type(screen.getByLabelText('From'), '2026-06-01');
    await user.type(screen.getByLabelText('To'), '2026-06-30');

    await waitFor(() => {
      const lastBody = fetchMock.mock.calls.at(-1)?.[1]?.body;
      expect(typeof lastBody).toBe('string');
      const parsed = JSON.parse(lastBody as string) as {
        source?: string[];
        from?: string;
        to?: string;
      };
      expect(parsed.source).toEqual(['slack']);
      expect(parsed.from).toBe('2026-06-01');
      expect(parsed.to).toBe('2026-06-30');
    });
  });

  it('keeps ingest webhook as a selectable source filter', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);

    render(<GlobalSearchPage initialQuery="launch" />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    await openFilters(user);
    await user.click(screen.getByRole('button', { name: 'Timeline source' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Agents and webhooks' }));

    await waitFor(() => {
      const lastBody = fetchMock.mock.calls.at(-1)?.[1]?.body;
      expect(typeof lastBody).toBe('string');
      const parsed = JSON.parse(lastBody as string) as { source?: string[] };
      expect(parsed.source).toEqual(['ingest_webhook']);
    });
  });

  it('initializes source and date filters from URL props', async () => {
    const user = userEvent.setup();
    const fetchMock = vi.mocked(fetch);

    render(
      <GlobalSearchPage
        initialQuery="launch"
        initialType="documents"
        initialSource="slack"
        initialFrom="2026-06-01"
        initialTo="2026-06-30"
      />,
    );

    await waitFor(() => {
      const lastBody = fetchMock.mock.calls.at(-1)?.[1]?.body;
      expect(typeof lastBody).toBe('string');
      const parsed = JSON.parse(lastBody as string) as {
        query?: string;
        source?: string[];
        from?: string;
        to?: string;
      };
      expect(parsed.query).toBe('launch');
      expect(parsed.source).toEqual(['slack']);
      expect(parsed.from).toBe('2026-06-01');
      expect(parsed.to).toBe('2026-06-30');
    });
    await openFilters(user);
    expect(screen.getByRole('button', { name: 'Timeline source' }).textContent).toContain('Slack');
    expect(inputValue(screen.getByLabelText('From'))).toBe('2026-06-01');
    expect(inputValue(screen.getByLabelText('To'))).toBe('2026-06-30');
    expect(screen.getByRole('button', { name: 'Result types' }).textContent).toContain('Documents');
  });

  it('clears an invalid URL date without losing the query or other filters', async () => {
    const user = userEvent.setup();
    render(
      <GlobalSearchPage
        initialQuery="launch"
        initialSource="slack"
        initialFrom="2026-02-30"
        initialTo="2026-06-30"
      />,
    );
    await openFilters(user);

    expect(screen.getByRole('alert').textContent).toContain('Enter a valid start date.');
    expect(screen.getByLabelText('From').getAttribute('aria-invalid')).toBe('true');
    expect(fetch).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Clear start date' }));

    await waitFor(() => {
      expect(fakes.replace).toHaveBeenCalledWith('/app/search?q=launch&source=slack&to=2026-06-30');
      expect(fetch).toHaveBeenCalled();
    });
    expect(inputValue(screen.getByRole('searchbox', { name: 'Search everything' }))).toBe('launch');
  });

  it('syncs the search query when URL props change', async () => {
    const fetchMock = vi.mocked(fetch);
    const { rerender } = render(<GlobalSearchPage initialQuery="launch" />);

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    fetchMock.mockClear();

    rerender(<GlobalSearchPage initialQuery="github docs" />);

    await waitFor(() => {
      const lastBody = fetchMock.mock.calls.at(-1)?.[1]?.body;
      expect(typeof lastBody).toBe('string');
      const parsed = JSON.parse(lastBody as string) as { query?: string };
      expect(parsed.query).toBe('github docs');
    });
    expect(inputValue(screen.getByRole('searchbox', { name: 'Search everything' }))).toBe(
      'github docs',
    );
  });

  it('renders warnings and internal/external result links', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          query: 'docs',
          mode: 'full',
          warnings: [{ source: 'semantic', message: 'Semantic search is not configured.' }],
          results: [
            {
              id: 'objects',
              kind: 'quick_link',
              title: 'Objects',
              snippet: 'Browse objects.',
              href: '/app/objects',
              score: 2,
              scoreParts: { navigation: 1 },
              metadata: {
                group: 'Go to',
                relatedEvidence: 'Acme renewal',
                relatedEvidenceSignals: 3,
                relatedEvidenceStatusSources: 1,
              },
            },
            {
              id: 'help-docs',
              kind: 'external_link',
              title: 'Public help docs',
              snippet: 'Open help.',
              href: '/help',
              externalHref: '/help',
              score: 2,
              scoreParts: { navigation: 1 },
              metadata: { group: 'Docs' },
            },
          ],
        }),
      ),
    );

    render(<GlobalSearchPage initialQuery="docs" />);

    expect(await screen.findByText('Semantic search is not configured.')).toBeTruthy();
    expect(screen.getByText(/Evidence · Acme renewal · 3 signals · 1 status source/i)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Objects/ }).getAttribute('href')).toBe('/app/objects');
    const external = screen.getByRole('link', { name: /Public help docs/ });
    expect(external.getAttribute('href')).toBe('/help');
    expect(external.getAttribute('target')).toBe('_blank');
    expect(screen.getAllByText('2 results').length).toBeGreaterThan(0);
  });

  it('keeps lexical results visible when semantic recovery is exhausted', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          query: 'github',
          mode: 'full',
          warnings: [
            { source: 'timeline_event', message: 'Timeline search is temporarily unavailable.' },
            { source: 'document_chunk', message: 'Document search is temporarily unavailable.' },
          ],
          results: [
            {
              id: 'github-integration',
              kind: 'object',
              title: 'GitHub integration',
              snippet: 'Migrate the GitHub connector.',
              href: '/app/objects/github-integration',
              score: 2,
              scoreParts: { lexical: 1 },
              metadata: { type: 'project' },
            },
          ],
        }),
      ),
    );

    render(<GlobalSearchPage initialQuery="github" />);

    expect(await screen.findByText('GitHub integration')).toBeTruthy();
    expect(screen.getByText(/Timeline search is temporarily unavailable/)).toBeTruthy();
    expect(screen.getByText(/Document search is temporarily unavailable/)).toBeTruthy();
    expect(screen.queryByText('No matches found')).toBeNull();
  });

  it('does not claim there are no matches when only semantic sources failed', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          query: 'launch',
          mode: 'full',
          warnings: [
            { source: 'timeline_event', message: 'Timeline search is temporarily unavailable.' },
          ],
          coverage: { timeline_event: 'unavailable', document_chunk: 'unavailable' },
          results: [],
        }),
      ),
    );

    render(<GlobalSearchPage initialQuery="launch" />);

    expect(await screen.findByText('Some sources are unavailable')).toBeTruthy();
    expect(screen.queryByText('No matches found')).toBeNull();
    expect(screen.getAllByText('0 results').length).toBeGreaterThan(0);
  });

  it('renders due metadata for schedulable results without adding it to snippets', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        jsonResponse({
          ok: true,
          query: 'review',
          mode: 'full',
          warnings: [],
          results: [
            {
              id: 'task:1',
              kind: 'task',
              title: 'Review launch',
              snippet: 'todo · launch',
              href: '/app/objects/1',
              score: 2,
              scoreParts: { lexical: 1 },
              metadata: { type: 'task', status: 'todo', dueAt: null },
            },
            {
              id: 'object:2',
              kind: 'object',
              title: 'Ada',
              snippet: 'person · active',
              href: '/app/objects/2',
              score: 1,
              scoreParts: { lexical: 1 },
              metadata: { type: 'person', status: 'active', dueAt: null },
            },
          ],
        }),
      ),
    );

    render(<GlobalSearchPage initialQuery="review" />);

    expect(await screen.findByText('No due date')).toBeTruthy();
    expect(screen.getAllByText('todo · launch')).toHaveLength(1);
    expect(screen.getAllByText('No due date')).toHaveLength(1);
  });

  it('renders API errors as user-visible empty states', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(jsonResponse({ ok: false, error: 'rate_limited' }, { status: 429 })),
    );

    render(<GlobalSearchPage initialQuery="launch" />);

    expect((await screen.findByRole('alert')).textContent).toMatch(/Search is cooling down/);
    expect(screen.getByRole('button', { name: 'Try search again' })).toBeTruthy();
  });

  it('retries an in-page search error without changing the filters or URL', async () => {
    const user = userEvent.setup();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new Error('network failed'))
      .mockResolvedValueOnce(
        jsonResponse({
          ok: true,
          query: 'launch',
          mode: 'full',
          warnings: [],
          results: [],
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    render(<GlobalSearchPage initialQuery="launch" />);

    await screen.findByRole('alert');
    await user.click(screen.getByRole('button', { name: 'Try search again' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });
    expect(fakes.replace).not.toHaveBeenCalled();
  });

  it('guides an empty search page toward a first query', async () => {
    render(<GlobalSearchPage initialQuery="" />);

    expect(await screen.findByText('Start with a search')).toBeTruthy();
    expect(
      screen.getByText('Enter words, then narrow results by type, source, or date.'),
    ).toBeTruthy();
  });
});
