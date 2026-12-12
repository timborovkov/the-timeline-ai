import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';

import { WorkspaceTimezoneProvider } from '@/components/workspace-timezone-context';
// Test environment: happy-dom

interface ObjectSectionQueryData {
  pages: { items: Record<string, unknown>[] }[];
}

const fakes = vi.hoisted(() => {
  const data: ObjectSectionQueryData = {
    pages: [
      {
        items: [
          {
            id: 'fact-1',
            statement: 'Atlas rollout depends on Northwind approval.',
            confidence: 0.91,
            occurredAt: '2026-06-14T12:45:00.000Z',
            source: 'telegram',
            sharedObjects: [
              {
                id: 'object-2',
                canonicalName: 'Northwind',
                type: 'company',
                role: 'object',
              },
              {
                id: 'object-3',
                canonicalName: 'Mia Chen',
                type: 'person',
                role: 'topic',
              },
            ],
          },
        ],
      },
    ],
  };
  return {
    query: {
      data,
      isPending: false,
      hasNextPage: false,
      isFetchingNextPage: false,
      fetchNextPage: vi.fn(),
    },
  };
});

function factData(): ObjectSectionQueryData {
  return {
    pages: [
      {
        items: [
          {
            id: 'fact-1',
            statement: 'Atlas rollout depends on Northwind approval.',
            confidence: 0.91,
            occurredAt: '2026-06-14T12:45:00.000Z',
            source: 'telegram',
            sharedObjects: [
              {
                id: 'object-2',
                canonicalName: 'Northwind',
                type: 'company',
                role: 'object',
              },
              {
                id: 'object-3',
                canonicalName: 'Mia Chen',
                type: 'person',
                role: 'topic',
              },
            ],
          },
        ],
      },
    ],
  };
}

function emptyEventData(): ObjectSectionQueryData {
  return {
    pages: [
      {
        items: [
          {
            id: 'event-1',
            contentText: null,
            occurredAt: '2026-06-14T12:00:00.000Z',
            source: 'telegram',
          },
        ],
      },
    ],
  };
}

function changeData(): ObjectSectionQueryData {
  return {
    pages: [
      {
        items: [
          {
            id: 'change-1',
            field: '__merge__',
            previousValue: null,
            newValue: {
              aliases: ['ProCounter'],
              survivor_id: 'object-1',
              merged_entity_ids: ['object-2'],
            },
            actorKind: 'user',
            status: 'applied',
          },
        ],
      },
    ],
  };
}

function taskCategoryChangeData(): ObjectSectionQueryData {
  return {
    pages: [
      {
        items: [
          {
            id: 'category-change-1',
            field: 'taskCategory',
            previousValue: {
              category: 'customer_success',
              mode: 'automatic',
              source: 'llm',
              status: 'ready',
            },
            newValue: {
              category: 'sales',
              mode: 'manual',
              source: 'user',
              status: 'ready',
            },
            actorKind: 'user',
            status: 'applied',
          },
        ],
      },
    ],
  };
}

function emptyEventResponse() {
  return new Response(
    JSON.stringify({
      items: [
        {
          id: 'event-1',
          source: 'telegram',
          contentText: null,
          contentAudioUrl: null,
          occurredAt: '2026-06-14T12:00:00.000Z',
        },
      ],
      audioUrls: {},
    }),
    { headers: { 'content-type': 'application/json' } },
  );
}

await vi.mock(
  import.meta.resolve('@/hooks/use-paginated-queries'),
  () => ({
    useObjectSectionQuery: () => fakes.query,
  }),
  () => import('@/hooks/use-paginated-queries'),
);

const { cleanup, render, screen } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

const { ObjectSectionFeed } = await import('./object-section-feed.js');

beforeEach(() => {
  vi.clearAllMocks();
  fakes.query.data = factData();
  fakes.query.hasNextPage = false;
  fakes.query.isFetchingNextPage = false;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ObjectSectionFeed', () => {
  it('renders navigable shared-object links on fact rows', () => {
    const html = renderToStaticMarkup(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'facts',
        title: 'Facts',
      }),
    );

    expect(html).toContain('Atlas rollout depends on Northwind approval.');
    expect(html).toContain('text-[13px] font-semibold');
    expect(html).toContain('text-sm font-medium leading-[1.35]');
    expect(html).toContain('Observed ');
    expect(html).toContain(
      new Date('2026-06-14T12:45:00.000Z').toLocaleString(undefined, {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'Europe/Helsinki',
      }),
    );
    expect(html).toContain(' · telegram · confidence 0.91');
    expect(html).toContain('font-mono text-[11px]');
    expect(html).not.toContain('text-fg-faint');
    expect(html).toContain('Fact (2)');
    expect(html).toContain('Objects sharing this fact');
    expect(html).toContain('/app/objects/object-2');
    expect(html).toContain('Northwind');
    expect(html).toContain('/app/objects/object-3');
    expect(html).toContain('Mia Chen');
  });

  it('uses a native disclosure for shared objects', async () => {
    const user = userEvent.setup();
    const { container } = render(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'facts',
        title: 'Facts',
      }),
    );

    const details = container.querySelector('details');
    expect(details?.open).toBe(false);
    expect(container.querySelector('details > div')?.className).toContain('group-open:block');
    expect(container.querySelector('details > div')?.className).not.toContain('group-hover:block');
    expect(screen.getByText('Fact (2)').closest('summary')).toBeTruthy();
    expect(screen.getByText('Fact (2)').closest('summary')?.textContent).toContain(
      'Show 2 other objects sharing this fact',
    );

    await user.click(screen.getByText('Fact (2)'));

    expect(details?.open).toBe(true);
    expect(screen.getByRole('link', { name: /Northwind/i })).toHaveProperty(
      'href',
      'http://localhost:3000/app/objects/object-2',
    );
  });

  it('does not render a fake end control when a section has no next page', () => {
    render(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'facts',
        title: 'Facts',
      }),
    );

    expect(screen.queryByRole('button', { name: 'End' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Load more' })).toBeNull();
  });

  it('renders object changes as readable summaries instead of raw JSON', () => {
    fakes.query.data = changeData();

    const html = renderToStaticMarkup(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'changes',
        title: 'Changes',
      }),
    );

    expect(html).toContain('Merge');
    expect(html).toContain('empty');
    expect(html).toContain('aliases: ProCounter');
    expect(html).toContain('1 merged object');
    expect(html).not.toContain('merged_entity_ids');
    expect(html).not.toContain('{&quot;');
  });

  it('localizes a due-date change without using the viewer time zone to pick its day', () => {
    fakes.query.data = {
      pages: [
        {
          items: [
            {
              id: 'change-1',
              field: 'dueAt',
              previousValue: null,
              newValue: '2026-12-01T00:15:00.000Z',
              actorKind: 'user',
              status: 'applied',
            },
          ],
        },
      ],
    };
    const html = renderToStaticMarkup(
      <WorkspaceTimezoneProvider
        timezone="Europe/Helsinki"
        region={{ locale: 'de-DE', timezone: 'America/Los_Angeles' }}
      >
        <ObjectSectionFeed objectId="object-1" section="changes" title="Changes" />
      </WorkspaceTimezoneProvider>,
    );
    expect(html).toContain('01.12.2026');
    expect(html).not.toContain('30.11.2026');
  });

  it('renders task category snapshots as readable change labels', () => {
    fakes.query.data = taskCategoryChangeData();

    const html = renderToStaticMarkup(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'changes',
        title: 'Changes',
      }),
    );

    expect(html).toContain('Category');
    expect(html).toContain('Customer Success');
    expect(html).toContain('Sales');
    expect(html).not.toContain('updated details');
  });

  it('renders a load-more control only when a next page exists', () => {
    fakes.query.hasNextPage = true;

    render(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'facts',
        title: 'Facts',
      }),
    );

    expect(screen.getByRole('button', { name: 'Load more' })).toBeTruthy();
  });

  it('folds long evidence lists behind Show more', () => {
    fakes.query.data = {
      pages: [
        {
          items: Array.from({ length: 5 }, (_, index) => ({
            id: `event-${index + 1}`,
            contentText: `Evidence snippet ${index + 1}`,
            occurredAt: '2026-06-14T12:00:00.000Z',
            source: 'slack',
          })),
        },
      ],
    };

    const { container } = render(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'events',
        title: 'Evidence',
      }),
    );

    expect(screen.getByRole('heading', { name: /Evidence/ })).toBeTruthy();
    expect(screen.getByText('Evidence snippet 1')).toBeTruthy();
    expect(screen.getByText('Evidence snippet 3')).toBeTruthy();
    const fold = screen.getByText('Show 2 more').closest('details');
    expect(fold?.open).toBe(false);
    expect(
      container.querySelectorAll('section > div > ul')[0]?.querySelectorAll('li'),
    ).toHaveLength(3);
  });

  it('keeps empty-event placeholder out of the evidence quick-view body', async () => {
    fakes.query.data = emptyEventData();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(emptyEventResponse())),
    );

    render(
      createElement(ObjectSectionFeed, {
        objectId: 'object-1',
        section: 'events',
        title: 'Events',
      }),
    );

    expect(screen.getByText('[empty event]')).toBeTruthy();
    expect(screen.getByText('[empty event]').className).toContain('line-clamp-2');
    await userEvent.click(screen.getByRole('button', { name: 'View' }));

    expect(await screen.findByText('This reference has no text preview.')).toBeTruthy();
  });
});
