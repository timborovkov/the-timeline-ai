import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import type { ReactNode } from 'react';

import type { CalendarEvent } from '@/components/calendar/calendar-overlay';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  createCalendarEventAction: vi.fn(),
  updateCalendarEventAction: vi.fn(),
  deleteCalendarEventAction: vi.fn(),
  loadCalendarEventListPageAction: vi.fn(),
  push: vi.fn(),
  refresh: vi.fn(),
  searchParams: 'view=month&date=2026-06-03',
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ push: fakes.push, refresh: fakes.refresh }),
    useSearchParams: () => new URLSearchParams(fakes.searchParams),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async ({ run }: { run: () => Promise<{ error?: string; ok?: boolean }> }) => {
      try {
        return await run();
      } catch {
        return { error: 'failed' };
      }
    },
  }),
  () => import('@/lib/notify'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/calendar'),
  () => ({
    createCalendarEventAction: fakes.createCalendarEventAction,
    updateCalendarEventAction: fakes.updateCalendarEventAction,
    deleteCalendarEventAction: fakes.deleteCalendarEventAction,
  }),
  () => import('@/app/actions/calendar'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/pins'),
  () => ({
    pinTargetAction: vi.fn(),
    unpinTargetAction: vi.fn(),
  }),
  () => import('@/app/actions/pins'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/collection-pages'),
  () => ({
    loadCalendarEventListPageAction: fakes.loadCalendarEventListPageAction,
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

const { cleanup, fireEvent, render, screen, waitFor, within } =
  await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { act, createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');
const { applyCalendarPageOverlay, calendarOverlayReducer } =
  await import('@/components/calendar/calendar-overlay');

const { CalendarView } = await import('@/components/calendar/calendar-view');

function event(id: string, title = id): CalendarEvent {
  return {
    id,
    title,
    description: null,
    startAt: '2026-06-03T09:00:00Z',
    endAt: '2026-06-03T10:00:00Z',
    timezone: 'UTC',
    allDay: false,
    location: null,
    showAs: 'busy',
    rrule: null,
    recurringParentId: null,
    originalStartAt: null,
    isException: false,
    metadata: {},
    redacted: false,
    visibility: 'team',
    visibilityUserIds: null,
    pinned: false,
    linkedObjects: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.loadCalendarEventListPageAction.mockResolvedValue({ events: [], nextOffset: null });
  fakes.searchParams = 'view=month&date=2026-06-03';
  fakes.createCalendarEventAction.mockResolvedValue({ ok: true, id: 'new-event' });
  fakes.updateCalendarEventAction.mockResolvedValue({ ok: true, id: 'event-1' });
  fakes.deleteCalendarEventAction.mockResolvedValue({ ok: true, id: 'event-1' });
});

afterEach(() => {
  cleanup();
  document.body.style.pointerEvents = '';
});

describe('calendarOverlayReducer', () => {
  it('discards optimistic upserts once fresh server rows include the event id', () => {
    const state = {
      upserts: { 'event-1': event('event-1', 'Optimistic title') },
      removedIds: [],
    };

    expect(
      calendarOverlayReducer(state, {
        type: 'reconcile-server-events',
        previousIds: ['event-1'],
        currentIds: ['event-1'],
      }),
    ).toEqual({ upserts: {}, removedIds: [] });
  });

  it('discards optimistic upserts when a fresh server payload deleted the event id', () => {
    const state = {
      upserts: { 'event-1': event('event-1', 'Stale optimistic title') },
      removedIds: ['event-1'],
    };

    expect(
      calendarOverlayReducer(state, {
        type: 'reconcile-server-events',
        previousIds: ['event-1'],
        currentIds: [],
      }),
    ).toEqual({ upserts: {}, removedIds: [] });
  });

  it('reconciles optimistic edits for refreshed list-only events', () => {
    const state = {
      upserts: { 'event-1': event('event-1', 'Stale optimistic list title') },
      removedIds: [],
    };
    const refreshedState = calendarOverlayReducer(state, {
      type: 'reconcile-server-events',
      previousIds: ['event-1'],
      currentIds: ['event-1'],
    });

    expect(
      applyCalendarPageOverlay([event('event-1', 'Server list title')], refreshedState),
    ).toEqual([event('event-1', 'Server list title')]);
  });

  it('keeps an optimistic delete hidden when a stale refresh still includes the id', () => {
    const state = {
      upserts: {},
      removedIds: ['event-1'],
    };
    const refreshedState = calendarOverlayReducer(state, {
      type: 'reconcile-server-events',
      currentIds: ['event-1'],
      deletedIds: [],
    });

    expect(
      applyCalendarPageOverlay([event('event-1', 'Server stale title')], refreshedState),
    ).toEqual([]);
  });

  it('keeps optimistic state when a paginated list snapshot is not authoritative for deletion', () => {
    const state = {
      upserts: { 'event-2': event('event-2', 'Optimistic off-page title') },
      removedIds: ['event-3'],
    };

    expect(
      calendarOverlayReducer(state, {
        type: 'reconcile-server-events',
        currentIds: ['event-1'],
        deletedIds: [],
      }),
    ).toEqual(state);
  });

  it('clears optimistic state when refreshed server rows include the same list event', () => {
    const state = {
      upserts: { 'event-2': event('event-2', 'Optimistic list title') },
      removedIds: ['event-3'],
    };

    expect(
      calendarOverlayReducer(state, {
        type: 'reconcile-server-events',
        currentIds: ['event-2', 'event-3'],
        deletedIds: [],
      }),
    ).toEqual({ upserts: {}, removedIds: ['event-3'] });
  });
});

describe('CalendarView recurrence and tentative UI', () => {
  it('labels tentative recurring events in the calendar grid', () => {
    const html = renderToStaticMarkup(
      createElement(CalendarView, {
        events: [
          {
            ...event('event-1', 'Apple slot'),
            showAs: 'tentative',
            rrule: 'FREQ=WEEKLY;BYDAY=WE',
          },
        ],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    expect(html).toContain('Tentative');
    expect(html).toContain('aria-label="Tentative recurring"');
    expect(html).toContain('Apple slot');
  });

  it('saves rrule, show-as, and recurrence edit scope from the edit dialog', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [
          {
            ...event('event-1', 'Daily call'),
            recurringParentId: 'parent-1',
            showAs: 'tentative',
            rrule: 'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR,SU',
          },
        ],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    await user.click(screen.getByRole('button', { name: /Daily call/ }));

    await user.click(screen.getByText('Event settings', { exact: true }));
    expect(screen.getByLabelText('Show as')).toHaveProperty('value', 'tentative');
    expect(screen.getByLabelText('Recurrence rule (RRULE)')).toHaveProperty(
      'value',
      'FREQ=DAILY;BYDAY=MO,TU,WE,TH,FR,SU',
    );
    expect(screen.getByLabelText('Edit scope')).toHaveProperty('value', 'single');

    await user.selectOptions(screen.getByLabelText('Show as'), 'free');
    await user.clear(screen.getByLabelText('Recurrence rule (RRULE)'));
    await user.type(screen.getByLabelText('Recurrence rule (RRULE)'), 'FREQ=WEEKLY;BYDAY=MO');
    await user.selectOptions(screen.getByLabelText('Edit scope'), 'this_and_future');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));

    await waitFor(() => {
      expect(fakes.updateCalendarEventAction).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'event-1',
          showAs: 'free',
          rrule: 'FREQ=WEEKLY;BYDAY=MO',
          recurrenceEditMode: 'this_and_future',
        }),
      );
    });
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('keeps normalized stored rrules mapped to their recurrence preset', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [
          {
            ...event('event-1', 'Weekly sync'),
            rrule: 'RRULE:FREQ=WEEKLY',
          },
        ],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    await user.click(screen.getByRole('button', { name: /Weekly sync/ }));

    expect(screen.getByLabelText('Repeats')).toHaveProperty('value', 'weekly');
    expect(screen.queryByLabelText('Recurrence rule (RRULE)')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Repeats'), 'custom');
    expect(screen.getByLabelText('Recurrence rule (RRULE)')).toHaveProperty(
      'value',
      'RRULE:FREQ=WEEKLY',
    );
  });

  it('forwards the selected recurrence scope when deleting from the edit dialog', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [
          {
            ...event('event-1', 'Daily call'),
            recurringParentId: 'parent-1',
            originalStartAt: '2026-06-03T09:00:00Z',
          },
        ],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    await user.click(screen.getByRole('button', { name: /Daily call/ }));

    expect(screen.getByLabelText('Edit scope')).toHaveProperty('value', 'single');
    await user.selectOptions(screen.getByLabelText('Edit scope'), 'series');
    await user.click(screen.getByRole('button', { name: /^Delete$/ }));
    expect(fakes.deleteCalendarEventAction).not.toHaveBeenCalled();
    expect(screen.getByText(/The entire series will be permanently deleted/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete event' }));

    await waitFor(() => {
      expect(fakes.deleteCalendarEventAction).toHaveBeenCalledWith('event-1', {
        recurrenceEditMode: 'series',
      });
    });
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('drives the event list filters through URL params', async () => {
    const user = userEvent.setup();
    fakes.searchParams = 'view=month&date=2026-06-03';

    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [event('event-1', 'Roadmap review')],
        eventListTotal: 13,
        eventListNextOffset: 12,
        eventListQuery: '',
        eventListScope: 'future',
        timezone: 'UTC',
      }),
    );

    expect(screen.getByRole('status', { name: '13' })).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Past' }));
    expect(screen.getByRole('button', { name: 'Past' }).getAttribute('aria-pressed')).toBe('true');
    expect(fakes.push).toHaveBeenLastCalledWith(
      '/app/calendar?view=month&date=2026-06-03&eventScope=past',
    );

    await user.type(screen.getByPlaceholderText('Search events'), 'budget');
    await waitFor(
      () => {
        expect(fakes.push).toHaveBeenLastCalledWith(
          '/app/calendar?view=month&date=2026-06-03&eventQ=budget&eventScope=past',
        );
      },
      { timeout: 1000 },
    );
  });

  it('renders server-filtered event list results and empty states for search/scope params', () => {
    fakes.searchParams = 'view=month&date=2026-06-03&eventQ=budget&eventScope=all';
    const budget = { ...event('event-1', 'Budget review'), location: 'Finance room' };
    const roadmap = event('event-2', 'Roadmap review');
    const { rerender } = render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [budget],
        eventListTotal: 1,
        eventListNextOffset: null,
        eventListQuery: 'budget',
        eventListScope: 'all',
        timezone: 'UTC',
      }),
    );

    const eventList = screen.getByText('Calendar events').closest('section');
    if (!eventList) throw new Error('Calendar events section not found');

    expect(screen.getByPlaceholderText('Search events')).toHaveProperty('value', 'budget');
    expect(within(eventList).getByRole('status', { name: '1' })).toBeTruthy();
    expect(within(eventList).getByRole('button', { name: 'Budget review' })).toBeTruthy();
    expect(within(eventList).getAllByText('Finance room')).toHaveLength(1);
    expect(within(eventList).queryByRole('button', { name: /Roadmap review/ })).toBeNull();

    rerender(
      createElement(CalendarView, {
        events: [roadmap],
        eventListEvents: [],
        eventListTotal: 0,
        eventListNextOffset: null,
        eventListQuery: 'budget',
        eventListScope: 'all',
        timezone: 'UTC',
      }),
    );

    expect(within(eventList).getByText('0')).toBeTruthy();
    expect(within(eventList).getByText('No events match these filters')).toBeTruthy();
    expect(within(eventList).getByRole('button', { name: 'Clear filters' })).toBeTruthy();
    expect(within(eventList).queryByRole('button', { name: /Roadmap review/ })).toBeNull();
  });

  it('keeps search text typed while committed query props catch up', () => {
    vi.useFakeTimers();
    try {
      const props = {
        events: [],
        eventListEvents: [event('event-1', 'Roadmap review')],
        eventListTotal: 1,
        eventListNextOffset: null,
        eventListQuery: '',
        eventListScope: 'future' as const,
        timezone: 'UTC',
      };
      const { rerender } = render(createElement(CalendarView, props));
      const input = screen.getByPlaceholderText('Search events');

      fireEvent.change(input, { target: { value: 'bud' } });
      act(() => {
        vi.advanceTimersByTime(350);
      });
      expect(fakes.push).toHaveBeenLastCalledWith(
        '/app/calendar?view=month&date=2026-06-03&eventQ=bud',
      );

      fireEvent.change(input, { target: { value: 'budget' } });
      rerender(createElement(CalendarView, { ...props, eventListQuery: 'bud' }));

      expect(screen.getByPlaceholderText('Search events')).toHaveProperty('value', 'budget');
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores stale eventPage URL params after infinite scroll replaced numbered pages', () => {
    fakes.searchParams = 'view=month&date=2026-06-03&eventPage=999';

    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [event('event-1', 'Roadmap review')],
        eventListTotal: 36,
        eventListNextOffset: 12,
        eventListQuery: '',
        eventListScope: 'future',
        timezone: 'UTC',
      }),
    );

    expect(screen.getByRole('button', { name: 'Roadmap review' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Previous events' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Next events' })).toBeNull();
  });

  it('discards loaded pages after a server refresh removes calendar events', async () => {
    fakes.loadCalendarEventListPageAction.mockResolvedValue({
      events: [event('deleted-occurrence', 'Deleted recurring occurrence')],
      nextOffset: null,
    });
    const props = {
      events: [],
      eventListEvents: [event('event-1', 'Roadmap review')],
      eventListTotal: 2,
      eventListNextOffset: 1,
      eventListQuery: '',
      eventListScope: 'future' as const,
      timezone: 'UTC',
    };
    const view = render(createElement(CalendarView, props));
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
      await Promise.resolve();
    });
    expect(
      await screen.findByRole('button', { name: 'Deleted recurring occurrence' }),
    ).toBeTruthy();

    view.rerender(
      createElement(CalendarView, {
        ...props,
        eventListTotal: 1,
        eventListNextOffset: null,
      }),
    );
    expect(screen.queryByRole('button', { name: 'Deleted recurring occurrence' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Roadmap review' })).toBeTruthy();
  });

  it('does not append optimistic creates to the server-paginated event list', async () => {
    const user = userEvent.setup();
    fakes.createCalendarEventAction.mockResolvedValue({ ok: true, id: 'created-event' });

    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [event('event-1', 'Roadmap review')],
        eventListTotal: 1,
        eventListNextOffset: null,
        eventListQuery: '',
        eventListScope: 'future',
        timezone: 'UTC',
      }),
    );

    await user.click(screen.getByRole('button', { name: /New/ }));
    await user.type(screen.getByLabelText('Title'), 'New sales sync');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));

    expect(await screen.findByRole('button', { name: /New sales sync/ })).toBeTruthy();
    expect(screen.getByRole('status', { name: '1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Roadmap review' })).toBeTruthy();
    const eventList = screen.getByText('Calendar events').closest('section');
    if (!eventList) throw new Error('Calendar events section not found');
    expect(within(eventList).queryByRole('button', { name: 'New sales sync' })).toBeNull();
  });

  it('validates create title and sends specific-user visibility selections', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [],
        timezone: 'UTC',
        defaultVisibility: 'specific_users',
        defaultVisibilityUserIds: ['member-1'],
        members: [
          { id: 'member-1', label: 'Ada Lovelace' },
          { id: 'member-2', label: 'Grace Hopper' },
        ],
      }),
    );

    await user.click(screen.getByRole('button', { name: /New/ }));
    await user.click(screen.getByText('Event settings', { exact: true }));
    expect(screen.getByLabelText<HTMLSelectElement>('Visibility').value).toBe('specific_users');
    expect(screen.getByLabelText<HTMLInputElement>('Ada Lovelace').checked).toBe(true);
    expect(screen.getByLabelText<HTMLInputElement>('Grace Hopper').checked).toBe(false);

    await user.click(screen.getByRole('button', { name: /^Save$/ }));
    expect(screen.getByText('Enter a title for this event.')).toBeTruthy();
    expect(screen.getByLabelText('Title').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(screen.getByLabelText('Title'));
    expect(fakes.createCalendarEventAction).not.toHaveBeenCalled();

    fireEvent.change(screen.getByLabelText('Title'), {
      target: { value: 'Private launch review' },
    });
    await user.click(screen.getByLabelText('Ada Lovelace'));
    await user.click(screen.getByLabelText('Grace Hopper'));
    await user.selectOptions(screen.getByLabelText('Show as'), 'tentative');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));

    await waitFor(() => {
      expect(fakes.createCalendarEventAction).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Private launch review',
          visibility: 'specific_users',
          visibilityUserIds: ['member-2'],
          showAs: 'tentative',
          allDay: true,
        }),
      );
    });
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('reopens the create dialog and discards optimistic UI when save fails', async () => {
    const user = userEvent.setup();
    fakes.createCalendarEventAction.mockResolvedValueOnce({
      ok: false,
      error: 'Calendar write denied',
    });

    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    await user.click(screen.getByRole('button', { name: /New/ }));
    await user.type(screen.getByLabelText('Title'), 'Denied customer sync');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));

    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: 'New event' })).toBeTruthy();
    });
    expect(screen.getByLabelText<HTMLInputElement>('Title').value).toBe('Denied customer sync');
    expect(screen.queryByRole('button', { name: /Denied customer sync/ })).toBeNull();
    expect(fakes.refresh).toHaveBeenCalled();
  });

  it('renders redacted events as busy and does not open the edit dialog', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [{ ...event('event-1', 'Sensitive customer call'), redacted: true }],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    await user.click(screen.getByRole('button', { name: /09:00 AM Busy/ }));

    expect(screen.queryByRole('dialog', { name: 'Edit event' })).toBeNull();
    expect(screen.queryByText('Sensitive customer call')).toBeNull();
  });

  it('communicates view selection and keeps date creation keyboard-operable', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    const viewControls = screen.getByRole('group', { name: 'Calendar view' });
    expect(
      within(viewControls).getByRole('button', { name: 'Month' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      within(viewControls).getByRole('button', { name: 'Week' }).getAttribute('aria-pressed'),
    ).toBe('false');
    expect(screen.getByRole('button', { name: 'Previous month' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Next month' })).toBeTruthy();

    const dayControl = screen.getByRole('button', {
      name: /Create event on Wednesday, June 3, 2026/,
    });
    dayControl.focus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('dialog', { name: 'New event' })).toBeTruthy();
  });

  it('keeps long event labels inside the compact grid while announcing the filtered result count', () => {
    const title = 'Review the cross-functional customer migration readiness plan';
    render(
      createElement(CalendarView, {
        events: [event('event-1', title)],
        eventListEvents: [],
        eventListTotal: 1,
        timezone: 'UTC',
      }),
    );

    const grid = screen.getByRole('region', { name: /Calendar for June 2026/ });
    expect(grid.className).toContain('min-w-0');
    expect(grid.className).toContain('overflow-hidden');

    const eventControl = screen.getByRole('button', { name: new RegExp(title) });
    expect(eventControl.className).toContain('min-w-0');
    expect(within(eventControl).getByText(new RegExp(title)).className).toContain('line-clamp-2');
    expect(screen.getByRole('status', { name: '1' }).textContent).toBe('1');
  });

  it('offers a clear next action when there are no upcoming events', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [],
        eventListTotal: 0,
        timezone: 'UTC',
      }),
    );

    expect(screen.getByText('No upcoming events')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Create event' }));

    expect(screen.getByRole('dialog', { name: 'New event' })).toBeTruthy();
  });

  it('links inspectable workspace objects from the edit event dialog', async () => {
    const user = userEvent.setup();
    const objectId = 'a0000000-0000-4000-8000-000000000001';
    render(
      createElement(CalendarView, {
        events: [
          {
            ...event('event-1', 'Atlas kickoff'),
            linkedObjects: [
              {
                id: objectId,
                title: 'Project Atlas',
                type: 'project',
                relationshipType: 'related',
              },
            ],
          },
        ],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );

    await user.click(screen.getByRole('button', { name: /Atlas kickoff/ }));

    const dialog = screen.getByRole('dialog', { name: 'Edit event' });
    const objectLink = within(dialog).getByRole('link', { name: 'Project Atlas' });
    expect(objectLink.getAttribute('href')).toBe(`/app/objects/${objectId}`);
    expect(within(dialog).getByText('Project')).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Open object/i })).toBeNull();
  });
});

describe('calendar review regressions', () => {
  it('cancels deletion without invoking the mutation', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [event('event-1', 'Keep this event')],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );
    await user.click(screen.getByRole('button', { name: /Keep this event/ }));
    await user.click(screen.getByRole('button', { name: /^Delete$/ }));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(fakes.deleteCalendarEventAction).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Edit event' })).toBeTruthy();
  });

  it('warns that deleting a recurring parent deletes the entire series', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [{ ...event('parent-1', 'Weekly planning'), rrule: 'FREQ=WEEKLY' }],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );
    await user.click(screen.getByRole('button', { name: /Weekly planning/ }));
    expect(screen.queryByLabelText('Edit scope')).toBeNull();
    await user.click(screen.getByRole('button', { name: /^Delete$/ }));
    expect(
      screen.getByText('The entire series will be permanently deleted. This cannot be undone.'),
    ).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete event' }));
    await waitFor(() => {
      expect(fakes.deleteCalendarEventAction).toHaveBeenCalledWith('parent-1', {
        recurrenceEditMode: 'series',
      });
    });
  });

  it('saves a cleared description and location as cleared', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [{ ...event('event-1', 'Planning'), description: 'Agenda', location: 'Room 4' }],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );
    await user.click(screen.getByRole('button', { name: /Planning/ }));
    fireEvent.change(screen.getByLabelText('Location'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: '' } });
    await user.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => {
      expect(fakes.updateCalendarEventAction).toHaveBeenCalledWith(
        expect.objectContaining({ description: null, location: null }),
      );
    });
  });

  it('displays an inclusive last day and saves an exclusive boundary', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [
          {
            ...event('event-1', 'Two day workshop'),
            allDay: true,
            startAt: '2026-06-03T00:00:00Z',
            endAt: '2026-06-05T00:00:00Z',
          },
        ],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );
    const workshop = screen.getAllByRole('button', { name: /Two day workshop/ })[0];
    if (!workshop) throw new Error('Workshop event is missing');
    await user.click(workshop);
    expect(screen.getByLabelText('Last day (included)')).toHaveProperty('value', '2026-06-04');
    fireEvent.change(screen.getByLabelText('Last day (included)'), {
      target: { value: '2026-06-06' },
    });
    await user.click(screen.getByRole('button', { name: /^Save$/ }));
    await waitFor(() => {
      expect(fakes.updateCalendarEventAction).toHaveBeenCalledWith(
        expect.objectContaining({
          startAt: '2026-06-03T00:00:00.000Z',
          endAt: '2026-06-07T00:00:00.000Z',
        }),
      );
    });
  });

  it('opens custom recurrence and keeps it open while typing a preset prefix', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [event('event-1', 'Custom repeat')],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );
    await user.click(screen.getByRole('button', { name: /Custom repeat/ }));
    expect(screen.getByLabelText('Repeats')).toHaveProperty('value', '');
    expect(screen.queryByLabelText('Edit scope')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Repeats'), 'custom');
    const rule = screen.getByLabelText('Recurrence rule (RRULE)');
    await user.type(rule, 'FREQ=DAILY;COUNT=3');
    expect(screen.getByLabelText('Repeats')).toHaveProperty('value', 'custom');
    expect(rule).toHaveProperty('value', 'FREQ=DAILY;COUNT=3');
  });

  it('edits an event in its own timezone, not the workspace one', async () => {
    const user = userEvent.setup();
    render(
      createElement(CalendarView, {
        events: [{ ...event('event-1', 'Tokyo standup'), timezone: 'Asia/Tokyo' }],
        eventListEvents: [],
        timezone: 'America/New_York',
      }),
    );
    await user.click(screen.getByRole('button', { name: /Tokyo standup/ }));
    expect(screen.getByText('Asia/Tokyo')).toBeTruthy();
    await user.type(screen.getByLabelText('Title'), ' (moved)');
    await user.click(screen.getByRole('button', { name: /^Save$/ }));

    await waitFor(() => {
      expect(fakes.updateCalendarEventAction).toHaveBeenCalledWith(
        expect.objectContaining({
          title: 'Tokyo standup (moved)',
          timezone: 'Asia/Tokyo',
          startAt: '2026-06-03T09:00:00Z',
          endAt: '2026-06-03T10:00:00Z',
        }),
      );
    });
  });

  it('shows an edit before the server answers and restores the event when it fails', async () => {
    const user = userEvent.setup();
    let answer: (result: { ok: boolean; error?: string }) => void = () => undefined;
    fakes.updateCalendarEventAction.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    render(
      createElement(CalendarView, {
        events: [event('event-1', 'Budget call')],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );
    await user.click(screen.getByRole('button', { name: /Budget call/ }));
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Planning call' } });
    await user.click(screen.getByRole('button', { name: /^Save$/ }));

    expect(await screen.findByRole('button', { name: /Planning call/ })).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Edit event' })).toBeNull();

    await act(async () => {
      answer({ ok: false, error: 'Calendar write denied' });
      await Promise.resolve();
    });
    const dialog = await screen.findByRole('dialog', { name: 'Edit event' });
    expect(within(dialog).getByLabelText('Title')).toHaveProperty('value', 'Planning call');
    expect(screen.getByText('Budget call')).toBeTruthy();
    expect(screen.queryByText('Planning call')).toBeNull();
  });

  it('hides every deleted occurrence at once and brings them back when deletion fails', async () => {
    const user = userEvent.setup();
    let answer: (result: { ok: boolean; error?: string }) => void = () => undefined;
    fakes.deleteCalendarEventAction.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const occurrence = (day: number) => ({
      ...event(`event-${String(day)}`, `Standup ${String(day)}`),
      startAt: `2026-06-0${String(day)}T09:00:00Z`,
      endAt: `2026-06-0${String(day)}T10:00:00Z`,
      originalStartAt: `2026-06-0${String(day)}T09:00:00Z`,
      recurringParentId: 'parent-1',
    });
    render(
      createElement(CalendarView, {
        events: [occurrence(2), occurrence(3), occurrence(4)],
        eventListEvents: [],
        timezone: 'UTC',
      }),
    );
    await user.click(screen.getByRole('button', { name: /Standup 3/ }));
    await user.selectOptions(screen.getByLabelText('Edit scope'), 'this_and_future');
    await user.click(screen.getByRole('button', { name: /^Delete$/ }));
    await user.click(screen.getByRole('button', { name: 'Delete event' }));

    await waitFor(() => {
      expect(screen.queryByText('Standup 3')).toBeNull();
    });
    expect(screen.queryByText('Standup 4')).toBeNull();
    expect(screen.getByText('Standup 2')).toBeTruthy();

    await act(async () => {
      answer({ ok: false, error: 'Calendar write denied' });
      await Promise.resolve();
    });
    expect(await screen.findByText('Standup 3')).toBeTruthy();
    expect(screen.getByText('Standup 4')).toBeTruthy();
  });

  it('keeps loaded events and offers a retry when loading more loses the connection', async () => {
    const user = userEvent.setup();
    fakes.loadCalendarEventListPageAction.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    fakes.loadCalendarEventListPageAction.mockResolvedValueOnce({
      events: [event('event-2', 'Later review')],
      nextOffset: null,
    });
    render(
      createElement(CalendarView, {
        events: [],
        eventListEvents: [event('event-1', 'Roadmap review')],
        eventListTotal: 2,
        eventListNextOffset: 1,
        timezone: 'UTC',
      }),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
      await Promise.resolve();
    });
    const retry = await screen.findByRole('button', { name: /retry|try again/i });
    expect(screen.getByRole('button', { name: 'Roadmap review' })).toBeTruthy();

    await user.click(retry);
    expect(await screen.findByRole('button', { name: 'Later review' })).toBeTruthy();
  });
});
