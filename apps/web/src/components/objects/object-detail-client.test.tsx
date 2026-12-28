import type * as ReactQuery from '@tanstack/react-query';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';

// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  refresh: vi.fn(),
  loadTaskCategoryStatesAction: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => fakes,
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: vi.fn() }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('next-auth'),
  () => ({
    default: () => ({ handlers: {}, auth: vi.fn(), signIn: vi.fn(), signOut: vi.fn() }),
    CredentialsSignin: class CredentialsSignin extends Error {},
  }),
  () => import('next-auth'),
);
await vi.mock(
  import.meta.resolve('@tanstack/react-query'),
  async (importOriginal) => {
    const actual = await importOriginal<typeof ReactQuery>();
    return {
      ...actual,
      useQuery: () => ({ data: { query: '', results: [] } }),
    };
  },
  () => import('@tanstack/react-query'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({
    // Bun links all named exports, including actions this suite must never invoke.
    searchObjectsAction: vi.fn(() => {
      throw new Error('Unexpected searchObjectsAction call in this test');
    }),
    searchAddableObjectsAction: vi.fn(() => {
      throw new Error('Unexpected searchAddableObjectsAction call in this test');
    }),
    loadTaskRowsAction: vi.fn(() => {
      throw new Error('Unexpected loadTaskRowsAction call in this test');
    }),
    loadObjectRowsAction: vi.fn(() => {
      throw new Error('Unexpected loadObjectRowsAction call in this test');
    }),
    createObjectAction: vi.fn(() => {
      throw new Error('Unexpected createObjectAction call in this test');
    }),
    setTaskCategoryAction: vi.fn(() => {
      throw new Error('Unexpected setTaskCategoryAction call in this test');
    }),
    undoTaskCategoryChangeAction: vi.fn(() => {
      throw new Error('Unexpected undoTaskCategoryChangeAction call in this test');
    }),
    resetTaskCategoryAction: vi.fn(() => {
      throw new Error('Unexpected resetTaskCategoryAction call in this test');
    }),
    retryTaskCategoryAction: vi.fn(() => {
      throw new Error('Unexpected retryTaskCategoryAction call in this test');
    }),
    setTaskProjectAction: vi.fn(() => {
      throw new Error('Unexpected setTaskProjectAction call in this test');
    }),
    updateObjectMetadataAction: vi.fn(() => {
      throw new Error('Unexpected updateObjectMetadataAction call in this test');
    }),
    createIdentityFacetAction: vi.fn(() => {
      throw new Error('Unexpected createIdentityFacetAction call in this test');
    }),
    archiveIdentityFacetAction: vi.fn(() => {
      throw new Error('Unexpected archiveIdentityFacetAction call in this test');
    }),
    setPersonCompanyAction: vi.fn(() => {
      throw new Error('Unexpected setPersonCompanyAction call in this test');
    }),
    structureContactFromBoardNotesAction: vi.fn(() => {
      throw new Error('Unexpected structureContactFromBoardNotesAction call in this test');
    }),
    loadTaskCategoryFilterStateAction: vi.fn(() => {
      throw new Error('Unexpected loadTaskCategoryFilterStateAction call in this test');
    }),
    loadTaskPrimaryProjectsAction: vi.fn(() => {
      throw new Error('Unexpected loadTaskPrimaryProjectsAction call in this test');
    }),
    bulkArchiveObjectsAction: vi.fn(() => {
      throw new Error('Unexpected bulkArchiveObjectsAction call in this test');
    }),
    mergeObjectsAction: vi.fn(() => {
      throw new Error('Unexpected mergeObjectsAction call in this test');
    }),
    findObjectCleanupSuggestionsAction: vi.fn(() => {
      throw new Error('Unexpected findObjectCleanupSuggestionsAction call in this test');
    }),
    markNotificationReadAction: vi.fn(() => {
      throw new Error('Unexpected markNotificationReadAction call in this test');
    }),
    markAllNotificationsReadAction: vi.fn(() => {
      throw new Error('Unexpected markAllNotificationsReadAction call in this test');
    }),
    acceptObjectChangeAction: vi.fn(),
    addRelationshipAction: vi.fn(),
    archiveObjectAction: vi.fn(),
    createNoteAction: vi.fn(),
    deleteNoteAction: vi.fn(),
    generateObjectSummaryAction: vi.fn(),
    loadTaskCategoryStatesAction: fakes.loadTaskCategoryStatesAction,
    pinObjectAction: vi.fn(),
    rejectObjectChangeAction: vi.fn(),
    removeRelationshipAction: vi.fn(),
    repairObjectMemoryAction: vi.fn(),
    unarchiveObjectAction: vi.fn(),
    updateNoteAction: vi.fn(),
    updateObjectAction: vi.fn(),
    unpinObjectAction: vi.fn(),
  }),
  () => import('@/app/actions/objects'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async ({ run }: { run: () => Promise<{ error?: string }> }) => {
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
  import.meta.resolve('@/app/actions/pins'),
  () => ({
    pinTargetAction: vi.fn(),
    unpinTargetAction: vi.fn(),
  }),
  () => import('@/app/actions/pins'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/suggestions'),
  () => ({
    // Bun links all named exports, including actions this suite must never invoke.
    reviseTaskSuggestionItemAction: vi.fn(() => {
      throw new Error('Unexpected reviseTaskSuggestionItemAction call in this test');
    }),
    rejectVisibleSuggestionsAction: vi.fn(() => {
      throw new Error('Unexpected rejectVisibleSuggestionsAction call in this test');
    }),
    acceptVisibleSuggestionsAction: vi.fn(() => {
      throw new Error('Unexpected acceptVisibleSuggestionsAction call in this test');
    }),
    reviseSuggestionItemAction: vi.fn(() => {
      throw new Error('Unexpected reviseSuggestionItemAction call in this test');
    }),
    acceptAllSuggestionAction: vi.fn(),
    acceptSuggestionItemAction: vi.fn(),
    rejectSuggestionItemAction: vi.fn(),
    undoAutomaticTaskUpdateAction: vi.fn(),
  }),
  () => import('@/app/actions/suggestions'),
);
await vi.mock(
  import.meta.resolve('@/components/objects/object-section-feed'),
  () => ({
    ObjectSectionFeed: ({ title }: { title: string }) => title,
  }),
  () => import('@/components/objects/object-section-feed'),
);

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { act, cleanup, render, screen, waitFor, within } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

const { ObjectDetailClient } = await import('./object-detail-client.js');
const { visibleObjectSearchResultsForQuery } = await import('./object-search-results.js');
const { WorkspaceTimezoneProvider } = await import('@/components/workspace-timezone-context');
const objectActions = await import('@/app/actions/objects');

const detail = {
  id: 'object-1',
  teamId: 'team-1',
  type: 'task',
  canonicalName: 'Send proposal',
  aliases: [],
  metadata: {},
  status: 'todo',
  stage: 'proposal',
  priority: 2,
  ownerUserId: 'user-1',
  assigneeUserId: null,
  dueAt: new Date('2026-06-05T12:00:00.000Z'),
  sourceEventId: null,
  agentSuggested: false,
  taskCategory: null,
  taskCategoryMode: null,
  taskCategorySource: null,
  taskCategoryStatus: null,
  taskCategoryUpdatedAt: null,
  archivedAt: null,
  createdAt: new Date('2026-06-01T10:00:00.000Z'),
  updatedAt: new Date('2026-06-01T10:00:00.000Z'),
  notes: [],
  relationships: [],
  relatedObjects: [],
  openTasks: [],
  connectedWork: {
    openTasks: [],
    recentTasks: [],
    openTaskCount: 0,
    doneTaskCount: 0,
    calendarEvents: [],
    timelineEvents: [],
    objects: [],
    boards: [],
    pendingApprovals: [],
    documents: [],
    links: [],
    capturedFiles: [],
  },
  provenance: {
    whyThisExists: [],
    whatChangedIt: [],
    relatedEvidence: [],
  },
  recentChanges: [],
  identityFacets: [],
  facts: [],
  timelineEvents: [],
  summary: null,
  newSinceLastVisit: 0,
  lastVisitedAt: null,
} as Parameters<typeof ObjectDetailClient>[0]['detail'];

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(objectActions.updateObjectAction).mockResolvedValue({ ok: true, id: detail.id });
  vi.mocked(objectActions.repairObjectMemoryAction).mockResolvedValue({
    ok: true,
    message: 'Memory repair queued',
  });
  fakes.loadTaskCategoryStatesAction.mockResolvedValue({ rows: [] });
});

function renderObjectDetail(props: Parameters<typeof ObjectDetailClient>[0]): string {
  const queryClient = new QueryClient();
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ObjectDetailClient, props),
    ),
  );
}

function objectDetailElement(props: Parameters<typeof ObjectDetailClient>[0]) {
  const queryClient = new QueryClient();
  return createElement(
    QueryClientProvider,
    { client: queryClient },
    createElement(ObjectDetailClient, props),
  );
}

describe('ObjectDetailClient', () => {
  it('renders object detail sections and archive control', () => {
    const html = renderObjectDetail({ detail, userId: 'user-1', suggestions: [] });

    expect(html).toContain('Send proposal');
    expect(html).toContain('Discussion');
    expect(html).toContain('Related');
    expect(html).toContain('Search objects');
    expect(html).not.toContain('Object id');
    expect(html).not.toContain('value="linked"');
    expect(html).not.toContain('Connected work');
    expect(html).not.toContain('Recent changes');
    expect(html).toContain('Archive object');
    expect(html).toContain('bg-surface');
    expect(html).toContain('border-border');
  });

  it('shows a planned calendar day in its own task field', () => {
    const html = renderObjectDetail({
      detail: { ...detail, type: 'task', plannedDate: '2026-11-30', dueAt: null },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html).toContain('Planned date');
    expect(html).toContain('Nov 30, 2026');
    expect(html).toContain('No due date');
  });

  it('uses the saved display locale for planned dates without shifting the day', () => {
    render(
      createElement(WorkspaceTimezoneProvider, {
        timezone: 'America/Los_Angeles',
        region: { locale: 'de-DE', timezone: 'America/Los_Angeles', browserLocale: 'en-US' },
        children: objectDetailElement({
          detail: {
            ...detail,
            type: 'task',
            plannedDate: '2026-11-30',
            recentChanges: [
              {
                id: 'change-planned-date',
                field: 'plannedDate',
                previousValue: '2026-11-29',
                newValue: '2026-11-30',
                actorKind: 'user',
                actorUserId: 'user-1',
                status: 'applied',
                note: null,
                changedAt: new Date('2026-11-24T10:00:00Z'),
              },
            ],
          },
          userId: 'user-1',
          suggestions: [],
        }),
      }),
    );

    expect(screen.getByRole('button', { name: 'Planned date for Send proposal' }).textContent).toBe(
      '30.11.2026',
    );
    expect(screen.getByText('29.11.2026 → 30.11.2026')).toBeTruthy();
  });

  it('labels the editable planned date separately from the due date', async () => {
    const user = userEvent.setup();
    render(
      objectDetailElement({
        detail: { ...detail, type: 'task', plannedDate: '2026-11-30', dueAt: null },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Planned date for Send proposal' }));
    expect(screen.getByLabelText('Planned date')).toHaveProperty('value', '2026-11-30');
    expect(screen.queryByLabelText('Due date')).toBeNull();
  });

  it('keeps calendar days and timed deadline edits distinct in recent changes', () => {
    render(
      createElement(WorkspaceTimezoneProvider, {
        timezone: 'Europe/Helsinki',
        region: { locale: 'de-DE', timezone: 'America/Los_Angeles' },
        children: objectDetailElement({
          detail: {
            ...detail,
            recentChanges: [
              {
                id: 'change-due-at',
                field: 'dueAt',
                previousValue: null,
                newValue: '2026-12-01T00:00:00.000Z',
                actorKind: 'user',
                actorUserId: 'user-1',
                status: 'applied',
                note: null,
                changedAt: new Date('2026-11-27T12:00:00.000Z'),
              },
              {
                id: 'change-due-time',
                field: 'dueAt',
                previousValue: '2026-12-01T08:15:00.000Z',
                newValue: '2026-12-01T16:15:00.000Z',
                actorKind: 'user',
                actorUserId: 'user-1',
                status: 'applied',
                note: null,
                changedAt: new Date('2026-11-27T13:00:00.000Z'),
              },
            ],
          },
          userId: 'user-1',
          suggestions: [],
        }),
      }),
    );

    expect(screen.getByText('∅ → 01.12.2026')).toBeTruthy();
    expect(screen.getByText('01.12.2026, 00:15 → 01.12.2026, 08:15')).toBeTruthy();
  });

  it('keeps connected calendar links on the grid day and localizes the visible date', () => {
    const allDay = {
      id: 'offsite',
      title: 'All-day offsite',
      startAt: new Date('2026-11-30T15:00:00.000Z'),
      endAt: new Date('2026-12-01T15:00:00.000Z'),
      showAs: 'busy',
      allDay: true,
      timezone: 'Asia/Tokyo',
    };
    const timed = { ...allDay, id: 'review', title: 'Timed review', allDay: false };
    render(
      createElement(WorkspaceTimezoneProvider, {
        timezone: 'Europe/Helsinki',
        region: { locale: 'de-DE', timezone: 'America/Los_Angeles' },
        children: objectDetailElement({
          detail: {
            ...detail,
            type: 'company',
            connectedWork: {
              ...detail.connectedWork,
              openTaskCount: 1200,
              calendarEvents: [allDay, timed],
            },
          },
          userId: 'user-1',
          suggestions: [],
        }),
      }),
    );

    expect(screen.getByText('Open 1.200 · Done 0')).toBeTruthy();
    const offsite = screen.getByRole('link', { name: 'All-day offsite' });
    expect(offsite.getAttribute('href')).toBe(
      '/app/calendar?event=offsite&date=2026-12-01&view=day',
    );
    expect(offsite.parentElement?.querySelector('time')?.textContent).toBe('01.12.2026');
    const review = screen.getByRole('link', { name: 'Timed review' });
    expect(review.getAttribute('href')).toBe('/app/calendar?event=review&date=2026-11-30&view=day');
    expect(review.parentElement?.querySelector('time')?.textContent).toBe('30.11.2026, 07:00');
  });

  it('renders task category snapshots as readable recent changes', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        recentChanges: [
          {
            id: 'category-change-1',
            field: 'taskCategory',
            previousValue: {
              category: 'design',
              mode: 'automatic',
              source: 'llm',
              status: 'ready',
              appliedInputHash: 'old-hash',
              requestedInputHash: null,
              taxonomyVersion: 'task-categories-v1',
            },
            newValue: {
              category: 'engineering',
              mode: 'manual',
              source: 'user',
              status: 'ready',
              appliedInputHash: null,
              requestedInputHash: null,
              taxonomyVersion: 'task-categories-v1',
            },
            actorKind: 'user',
            actorUserId: 'user-1',
            status: 'applied',
            note: null,
            changedAt: new Date('2026-07-14T09:00:00.000Z'),
          },
        ],
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html).toContain('Category');
    expect(html).toContain('Design');
    expect(html).toContain('Engineering');
    expect(html).not.toContain('updated details');
  });

  it('does not render project or category controls for an archived task', () => {
    render(
      objectDetailElement({
        detail: { ...detail, archivedAt: new Date('2026-07-15T10:00:00.000Z') },
        userId: 'user-1',
        suggestions: [],
        projects: [{ id: 'project-1', label: 'Clover website redesign' }],
      }),
    );

    expect(screen.queryByRole('combobox', { name: 'Task project' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'Task category' })).toBeNull();
    expect(screen.getByText('Unarchive this task to change its project or category.')).toBeTruthy();
  });

  it('updates the detail badge when pending classification completes', async () => {
    fakes.loadTaskCategoryStatesAction.mockResolvedValue({
      rows: [
        {
          id: detail.id,
          taskCategory: 'design',
          taskCategoryMode: 'automatic',
          taskCategorySource: 'llm',
          taskCategoryStatus: 'ready',
          taskCategoryUpdatedAt: new Date('2026-07-13T10:00:00.000Z'),
        },
      ],
    });
    render(
      objectDetailElement({
        detail: { ...detail, taskCategoryStatus: 'pending' },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    await waitFor(() => {
      expect(screen.getByTitle('Design')).toBeTruthy();
    });
  });

  it('uses source-tracked display titles for the object detail heading', () => {
    render(
      objectDetailElement({
        detail: {
          ...detail,
          canonicalName: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
          metadata: {
            integration_provider: 'github',
            integration_external_id: 'timborovkov/the-timeline-ai#202',
            display_title: 'the-timeline-ai: Add cursor pagination',
            display_title_canonical_name: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
          },
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    expect(
      screen.getByRole('heading', { level: 1, name: 'the-timeline-ai: Add cursor pagination' }),
    ).toBeTruthy();
    expect(screen.getByDisplayValue('the-timeline-ai: Add cursor pagination')).toBeTruthy();
  });

  it('never renders a UUID-only object name as the detail heading', () => {
    const internalId = '11111111-1111-4111-8111-111111111111';
    render(
      objectDetailElement({
        detail: {
          ...detail,
          canonicalName: internalId,
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    expect(screen.getByRole('heading', { level: 1, name: 'Untitled object' })).toBeTruthy();
    expect(document.body.textContent).not.toContain(internalId);
  });

  it('does not rename integration objects when the display title field is focused and blurred unchanged', async () => {
    const user = userEvent.setup();
    render(
      objectDetailElement({
        detail: {
          ...detail,
          canonicalName: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
          metadata: {
            integration_provider: 'github',
            integration_external_id: 'timborovkov/the-timeline-ai#202',
            display_title: 'the-timeline-ai: Add cursor pagination',
            display_title_canonical_name: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
          },
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    const nameInput = screen.getByLabelText('Name');
    await user.click(nameInput);
    await user.tab();

    expect(objectActions.updateObjectAction).not.toHaveBeenCalled();
  });

  it('uses source-tracked display titles for linked integration open tasks', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        connectedWork: {
          ...detail.connectedWork,
          openTasks: [
            {
              ...detail,
              id: 'task-2',
              canonicalName: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
              metadata: {
                integration_provider: 'github',
                integration_external_id: 'timborovkov/the-timeline-ai#202',
                display_title: 'the-timeline-ai: Add cursor pagination',
                display_title_canonical_name:
                  'timborovkov/the-timeline-ai#202: Add cursor pagination',
              },
            },
          ],
        },
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html).toContain('the-timeline-ai: Add cursor pagination');
    expect(html).not.toContain('timborovkov/the-timeline-ai#202');
  });

  it('renders pending approvals on the object detail surface', () => {
    const html = renderObjectDetail({
      detail,
      userId: 'user-1',
      suggestions: [
        {
          id: 'bundle-1',
          source: 'background',
          status: 'pending',
          title: 'Update proposal stage',
          summary: null,
          reason: null,
          confidence: 'medium',
          createdAt: '2026-06-01T10:00:00.000Z',
          evidence: [],
          items: [
            {
              id: 'item-1',
              status: 'pending',
              operation: 'update',
              targetKind: 'object',
              targetId: 'object-1',
              title: 'Move to proposal',
              description: null,
              proposedPayload: { stage: 'proposal' },
              failureReason: null,
            },
            {
              id: 'item-2',
              status: 'failed',
              operation: 'create',
              targetKind: 'task',
              targetId: null,
              title: 'Create follow-up task',
              description: null,
              proposedPayload: { title: 'Follow up' },
              failureReason: 'temporary failure',
            },
          ],
        },
      ],
    });

    expect(html).toContain('Pending approvals');
    expect(html).toContain('2 waiting');
    expect(html).toContain('Update proposal stage');
    expect(html).toContain('Move to proposal');
  });

  it('renders connected work grouped by active and historical context', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        type: 'company',
        canonicalName: 'NVP',
        connectedWork: {
          openTasks: [
            {
              ...detail,
              id: 'task-1',
              type: 'task',
              canonicalName: 'Send message to NVP with proposed meeting times',
              status: 'todo',
              assigneeUserId: 'user-mika',
            },
          ],
          recentTasks: [
            {
              ...detail,
              id: 'task-2',
              type: 'task',
              canonicalName: 'Send pilot times to NVP',
              status: 'done',
            },
          ],
          openTaskCount: 1,
          doneTaskCount: 1,
          calendarEvents: [
            {
              id: 'calendar-1',
              title: 'Meeting with NVP Example Ltd',
              startAt: new Date('2026-06-17T12:00:00.000Z'),
              endAt: new Date('2026-06-17T13:00:00.000Z'),
              showAs: 'busy',
            },
          ],
          timelineEvents: [
            {
              id: 'event-1',
              source: 'web',
              contentText: 'Riley from NVP discussed the pilot scope.',
              reason: 'Possible discussion · matching wording',
              startMs: 65000,
              occurredAt: new Date('2026-06-16T10:00:00.000Z'),
            },
          ],
          objects: [
            {
              id: 'person-1',
              canonicalName: 'Riley Example',
              type: 'person',
              factCount: 2,
            },
          ],
          boards: [
            {
              boardId: 'board-1',
              boardName: 'Pilot pipeline',
              itemId: 'item-1',
              laneName: 'Proposal',
              dueAt: null,
              priority: null,
              nextStep: 'Agree pilot scope',
              notes: null,
            },
          ],
          pendingApprovals: [
            {
              suggestionId: 'suggestion-1',
              itemId: 'approval-item-1',
              title: 'Merge NVP Example Ltd into NVP',
              operation: 'merge',
              targetKind: 'object_merge',
              createdAt: new Date('2026-06-16T10:00:00.000Z'),
            },
          ],
          documents: [
            {
              id: 'document-1',
              name: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000001.jpg',
              fileKind: 'document',
              updatedAt: new Date('2026-06-16T11:00:00.000Z'),
            },
          ],
          links: [
            {
              id: 'link-1',
              canonicalName: 'example.com/nvp',
              canonicalUrl: 'https://example.com/nvp',
              displayUrl: 'example.com/nvp',
              domain: 'example.com',
              provider: null,
              updatedAt: new Date('2026-06-16T11:00:00.000Z'),
            },
          ],
          capturedFiles: [
            {
              id: 'file-1',
              name: 'pilot-photo.png',
              contentType: 'image/png',
              sourceRawEventId: 'event-1',
              updatedAt: new Date('2026-06-16T11:00:00.000Z'),
            },
          ],
        },
      },
      userId: 'user-1',
      suggestions: [],
      members: [{ id: 'user-mika', label: 'Mika Product' }],
    });

    expect(html).toContain('Send message to NVP with proposed meeting times');
    expect(html).toContain('Meeting with NVP Example Ltd');
    expect(html).toContain('Riley from NVP discussed the pilot scope.');
    expect(html).toContain('Possible discussion · matching wording · 1:05');
    expect(html).not.toContain('Timeline moments');
    expect(html).toContain('Riley Example');
    expect(html).toContain('Pilot pipeline');
    expect(html).toContain('Open 1 · Done 1');
    expect(html).toContain('Recent history');
    expect(html).toContain('Mika Product');
    expect(html).toContain('Add a task');
    expect(html).not.toContain('Merge NVP Example Ltd into NVP');
    expect(html).not.toContain('/app/approvals');
    expect(html).toContain('Send pilot times to NVP');
    expect(html).toContain('example.com/nvp');
    expect(html).toContain('pilot-photo.png');
    expect(html).toContain('AgACAgQ…000001.jpg');
    expect(html).toContain(
      'title="AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000001.jpg"',
    );
    expect(html).toContain('/app/calendar?event=calendar-1&amp;date=2026-06-17&amp;view=day');
  });

  it('shows board placement in the header and does not repeat it in connected work', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        connectedWork: {
          ...detail.connectedWork,
          boards: [
            {
              boardId: 'board-1',
              boardName: 'Pilot pipeline',
              itemId: 'item-1',
              laneName: 'Proposal',
              dueAt: null,
              priority: null,
              nextStep: 'Agree pilot scope',
              notes: null,
            },
          ],
        },
      },
      userId: 'user-1',
      suggestions: [],
      boardContext: [
        {
          boardId: 'board-1',
          boardName: 'Pilot pipeline',
          templateKind: 'custom',
          purpose: 'work',
          itemId: 'item-1',
          laneId: 'lane-1',
          laneName: 'Proposal',
          responsibleUserId: null,
          dueAt: null,
          priority: null,
          nextStep: 'Agree pilot scope',
          notes: null,
        },
      ],
    });

    expect(html).toContain('Pilot pipeline');
    expect(html).toContain('Proposal');
    expect(html).toContain('Board context');
    expect(html).toContain('Agree pilot scope');
    expect(html).not.toContain('Connected work');
  });

  it('shows connected open tasks once on the object detail page', () => {
    const taskTitle = 'Send message to NVP with proposed meeting times';
    const html = renderObjectDetail({
      detail: {
        ...detail,
        openTasks: [
          {
            ...detail,
            id: 'task-1',
            type: 'task',
            canonicalName: taskTitle,
            status: 'todo',
          },
        ],
        connectedWork: {
          ...detail.connectedWork,
          openTasks: [
            {
              ...detail,
              id: 'task-1',
              type: 'task',
              canonicalName: taskTitle,
              status: 'todo',
            },
          ],
        },
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html.match(/href="\/app\/objects\/task-1"/g)).toHaveLength(1);
    expect(html).toContain(taskTitle);
  });

  it('renders saved contact facets for people and companies', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        type: 'person',
        canonicalName: 'Ada Lovelace',
        identityFacets: [
          {
            id: 'facet-email',
            entityId: 'object-1',
            kind: 'email',
            value: 'ada@example.com',
            normalizedValue: 'ada@example.com',
            provider: null,
            externalId: null,
            linkedUserId: null,
          },
          {
            id: 'facet-phone',
            entityId: 'object-1',
            kind: 'phone',
            value: '+1 213 373 4253',
            normalizedValue: '+12133734253',
            provider: null,
            externalId: null,
            linkedUserId: null,
          },
        ],
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html).toContain('Contact');
    expect(html).toContain('ada@example.com');
    expect(html).toContain('href="mailto:ada@example.com"');
    expect(html).toContain('href="tel:+12133734253"');
    expect(html).toMatch(/href="mailto:ada@example.com"[^>]*class="[^"]*\btruncate\b/);
    expect(html).toMatch(/href="tel:\+12133734253"[^>]*class="[^"]*\btruncate\b/);

    const companyHtml = renderObjectDetail({
      detail: {
        ...detail,
        type: 'company',
        canonicalName: 'Northstar Works',
        identityFacets: [
          {
            id: 'facet-company-phone',
            entityId: 'object-1',
            kind: 'phone',
            value: '+358 40 123 4567',
            normalizedValue: '+358401234567',
            provider: null,
            externalId: null,
            linkedUserId: null,
          },
        ],
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(companyHtml).toContain('Contact');
    expect(companyHtml).toContain('+358 40 123 4567');
    expect(companyHtml).toContain('href="tel:+358401234567"');
  });

  it('renders object summaries and provenance above evidence', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        summary: {
          status: 'ready',
          summary: {
            overview: 'NVP has a confirmed June 30 pilot discussion.',
            overviewSourceRefs: [{ kind: 'fact', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
            currentState: [
              {
                label: 'Timing',
                text: 'The latest confirmed meeting date is June 30.',
                sourceRefs: [
                  { kind: 'fact', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
                  { kind: 'timeline_event', id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
                ],
              },
            ],
            openQuestions: [],
            conflicts: [],
          },
          plainText: 'NVP has a confirmed June 30 pilot discussion.',
          sourceRefs: [{ kind: 'fact', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
          sourceCounts: {
            fields: 2,
            facts: 1,
            events: 1,
            notes: 0,
            relationships: 0,
            tasks: 0,
            changes: 0,
          },
          generatedAt: new Date('2026-06-16T10:00:00.000Z'),
          staleAt: null,
          lastAttemptedAt: new Date('2026-06-16T10:00:00.000Z'),
          lastErrorCode: null,
          canGenerate: true,
          cannotGenerateReason: null,
        },
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html.indexOf('Summary')).toBeLessThan(html.indexOf('Evidence'));
    expect(html).toContain('NVP has a confirmed June 30 pilot discussion.');
    expect(html).toContain('Timing');
    expect(html.match(/aria-label="Citation 1"/g)?.length).toBe(2);
    expect(html).toContain('aria-label="Citation 2"');
    expect(html).not.toContain('>fact<');
    expect(html).not.toContain('>event<');
    expect(html).not.toContain('Generate summary');
    expect(html).not.toContain('Not enough object memory yet.');
  });

  it('numbers object-summary citations in rendered first-appearance order', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        summary: {
          status: 'ready',
          summary: {
            overview: 'Pilot is scheduled for June.',
            overviewSourceRefs: [{ kind: 'fact', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
            currentState: [
              {
                label: 'Timing',
                text: 'The latest confirmed meeting date is June 30.',
                sourceRefs: [
                  { kind: 'timeline_event', id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
                ],
              },
            ],
            openQuestions: [
              {
                label: 'Kickoff owner',
                text: 'Who confirms kickoff attendance?',
                sourceRefs: [
                  { kind: 'timeline_event', id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' },
                ],
              },
            ],
            conflicts: [
              {
                label: 'Field-mapping scope',
                text: 'Sources disagree on whether field-mapping is in scope.',
                sourceRefs: [{ kind: 'fact', id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' }],
              },
            ],
          },
          plainText: 'Pilot is scheduled for June.',
          sourceRefs: [
            { kind: 'fact', id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
            { kind: 'timeline_event', id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' },
            { kind: 'fact', id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' },
            { kind: 'timeline_event', id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd' },
          ],
          sourceCounts: {
            fields: 0,
            facts: 2,
            events: 2,
            notes: 0,
            relationships: 0,
            tasks: 0,
            changes: 0,
          },
          generatedAt: new Date('2026-06-16T10:00:00.000Z'),
          staleAt: null,
          lastAttemptedAt: new Date('2026-06-16T10:00:00.000Z'),
          lastErrorCode: null,
          canGenerate: true,
          cannotGenerateReason: null,
        },
      },
      userId: 'user-1',
      suggestions: [],
    });

    const overviewAt = html.indexOf('Pilot is scheduled for June.');
    const timingAt = html.indexOf('The latest confirmed meeting date is June 30.');
    const conflictAt = html.indexOf('Sources disagree on whether field-mapping is in scope.');
    const questionAt = html.indexOf('Who confirms kickoff attendance?');
    const citation1 = html.indexOf('aria-label="Citation 1"');
    const citation2 = html.indexOf('aria-label="Citation 2"');
    const citation3 = html.indexOf('aria-label="Citation 3"');
    const citation4 = html.indexOf('aria-label="Citation 4"');

    expect(overviewAt).toBeGreaterThan(-1);
    expect(timingAt).toBeGreaterThan(overviewAt);
    expect(conflictAt).toBeGreaterThan(timingAt);
    expect(questionAt).toBeGreaterThan(conflictAt);
    expect(citation1).toBeGreaterThan(overviewAt);
    expect(citation1).toBeLessThan(timingAt);
    expect(citation2).toBeGreaterThan(timingAt);
    expect(citation2).toBeLessThan(conflictAt);
    expect(citation3).toBeGreaterThan(conflictAt);
    expect(citation3).toBeLessThan(questionAt);
    expect(citation4).toBeGreaterThan(questionAt);
    expect(html).not.toContain('aria-label="Citation 5"');
  });

  it('renders accepted source provenance for generated tasks', () => {
    const sourceEventId = '33333333-3333-4333-8333-333333333333';
    const html = renderObjectDetail({
      detail: {
        ...detail,
        canonicalName: 'Research tilintarkastusyhteisö founding process',
        provenance: {
          whyThisExists: [
            {
              id: 'suggestion-item-1',
              title: 'Research tilintarkastusyhteisö founding process',
              reason: 'Cameron asked for this from the Telegram discussion.',
              operation: 'create',
              targetKind: 'task',
              createdAt: new Date('2026-06-25T19:08:00.000Z'),
              evidence: [
                {
                  rawEventId: sourceEventId,
                  source: 'telegram',
                  contentText: 'Research the founding process and use the screenshots.',
                  quote: 'Research the founding process',
                  occurredAt: new Date('2026-06-25T19:05:00.000Z'),
                },
              ],
            },
          ],
          whatChangedIt: [],
          relatedEvidence: [],
        },
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html).toContain('Why this exists');
    expect(html).toContain('Cameron asked for this from the Telegram discussion.');
    expect(html).not.toContain('No accepted update evidence yet.');
    expect(html).toContain('telegram');
    expect(html).toContain(`/app/timeline?event=${sourceEventId}#ev-${sourceEventId}`);
  });

  it('keeps large provenance bundles compact while preserving source access', async () => {
    const user = userEvent.setup();
    const longBody = `GitHub evidence ${'multi-kilobyte payload '.repeat(180)}`;
    const provenanceEntry = (
      id: string,
      sources: string[],
      operation: string,
      title = `${id} title`,
      minute = 0,
    ) => ({
      id,
      title,
      reason: `${id} reason`,
      operation,
      targetKind: operation === 'observed' ? 'raw_event' : 'task',
      createdAt: new Date('2026-07-10T10:00:00.000Z'),
      evidence: sources.map((source, index) => ({
        rawEventId: `event-${id}-${index}`,
        source,
        contentText: longBody,
        quote: null,
        occurredAt: new Date(`2026-07-10T09:${String(minute + index).padStart(2, '0')}:00.000Z`),
      })),
    });
    render(
      objectDetailElement({
        detail: {
          ...detail,
          provenance: {
            whyThisExists: [provenanceEntry('creation', ['creation', 'creation'], 'create')],
            whatChangedIt: Array.from({ length: 4 }, (_, index) =>
              provenanceEntry(
                `change-${index}`,
                Array.from({ length: index < 2 ? 1 : 2 }, () => 'change'),
                'update',
                longBody,
                10 + index * 3,
              ),
            ),
            relatedEvidence: Array.from({ length: 8 }, (_, index) =>
              provenanceEntry(
                `related-${index}`,
                ['integration'],
                'observed',
                longBody,
                30 + index,
              ),
            ),
          },
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    expect(screen.getAllByRole('link', { name: /^creation ·/ })).toHaveLength(2);

    const changesDisclosure = screen.getByText('Review 4 more change sources');
    expect(changesDisclosure.closest('details')?.open).toBe(false);
    expect(screen.queryByText('Related evidence')).toBeNull();
    expect(screen.queryByText('Review 8 related sources')).toBeNull();
    expect(screen.getAllByRole('link', { name: /^change ·/ })[2]?.closest('details')).toBe(
      changesDisclosure.closest('details'),
    );
    expect(screen.queryAllByRole('link', { name: /^integration ·/ })).toHaveLength(0);

    await user.click(changesDisclosure);

    expect(changesDisclosure.closest('details')?.open).toBe(true);
    expect(screen.queryByText(longBody)).toBeNull();
    expect(screen.getAllByText(/GitHub evidence multi-kilobyte payload/).length).toBeGreaterThan(0);
    expect(
      screen.getAllByText(/GitHub evidence multi-kilobyte payload/)[0]?.textContent.length,
    ).toBe(160);
  });

  it('shows manual generation for missing summaries with enough source material', () => {
    render(
      objectDetailElement({
        detail: {
          ...detail,
          summary: {
            status: 'missing',
            summary: null,
            plainText: '',
            sourceRefs: [],
            sourceCounts: {
              fields: 2,
              facts: 2,
              events: 1,
              notes: 0,
              relationships: 0,
              tasks: 0,
              changes: 0,
            },
            generatedAt: null,
            staleAt: null,
            lastAttemptedAt: null,
            lastErrorCode: null,
            canGenerate: true,
            cannotGenerateReason: null,
          },
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    expect(screen.queryByText('Summary is ready to generate.')).toBeNull();
    expect(screen.queryByText('Ready to generate')).toBeNull();
    expect(screen.getByRole('button', { name: 'Generate summary' })).toBeTruthy();
  });

  it('queues manual summary generation from the object page', async () => {
    const user = userEvent.setup();
    vi.mocked(objectActions.generateObjectSummaryAction).mockResolvedValue({
      ok: true,
      id: 'summary-job',
    });
    render(
      objectDetailElement({
        detail: {
          ...detail,
          summary: {
            status: 'failed',
            summary: null,
            plainText: '',
            sourceRefs: [],
            sourceCounts: {
              fields: 2,
              facts: 2,
              events: 1,
              notes: 0,
              relationships: 0,
              tasks: 0,
              changes: 0,
            },
            generatedAt: null,
            staleAt: null,
            lastAttemptedAt: new Date('2026-06-16T10:00:00.000Z'),
            lastErrorCode: 'provider_failed',
            canGenerate: true,
            cannotGenerateReason: null,
          },
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => {
      expect(objectActions.generateObjectSummaryAction).toHaveBeenCalledWith({
        entityId: detail.id,
      });
    });
  });

  it('edits the object name and aliases from the fields panel', async () => {
    const user = userEvent.setup();
    render(objectDetailElement({ detail, userId: 'user-1', suggestions: [] }));

    const nameInput = screen.getByLabelText('Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Send renewed proposal');
    await user.keyboard('{Enter}');

    await waitFor(() => {
      expect(objectActions.updateObjectAction).toHaveBeenCalledWith({
        id: detail.id,
        canonicalName: 'Send renewed proposal',
      });
    });

    const aliasesInput = screen.getByLabelText('Aliases');
    await user.type(aliasesInput, 'Proposal task, Send renewed proposal, Proposal task');
    await user.tab();

    await waitFor(() => {
      expect(objectActions.updateObjectAction).toHaveBeenCalledWith({
        id: detail.id,
        aliases: ['Proposal task'],
      });
    });
  });

  it('queues object-scoped memory repair from the header', async () => {
    const user = userEvent.setup();
    render(objectDetailElement({ detail, userId: 'user-1', suggestions: [] }));

    await user.click(screen.getByRole('button', { name: 'Actions for Send proposal' }));
    await user.click(screen.getByRole('menuitem', { name: 'Repair memory' }));

    await waitFor(() => {
      expect(objectActions.repairObjectMemoryAction).toHaveBeenCalledWith({ id: detail.id });
    });
  });

  it('disables memory repair for archived objects', async () => {
    const user = userEvent.setup();
    render(
      objectDetailElement({
        detail: {
          ...detail,
          archivedAt: new Date('2026-06-02T10:00:00.000Z'),
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Actions for Send proposal' }));
    const repairButton = screen.getByRole('menuitem', { name: 'Repair unavailable' });
    expect(repairButton.getAttribute('aria-disabled')).toBe('true');
    await user.click(repairButton);

    expect(objectActions.repairObjectMemoryAction).not.toHaveBeenCalled();
  });

  it('does not offer task creation from an archived project', () => {
    render(
      objectDetailElement({
        detail: {
          ...detail,
          type: 'project',
          canonicalName: 'Archived client project',
          archivedAt: new Date('2026-06-02T10:00:00.000Z'),
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    expect(screen.queryByRole('link', { name: 'Add task' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add task' })).toBeNull();
    expect(screen.queryByLabelText('New task name')).toBeNull();
  });

  it('keeps Recent history visible with open and done counts', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        type: 'company',
        canonicalName: 'Northstar Works',
        connectedWork: {
          ...detail.connectedWork,
          openTasks: [
            {
              ...detail,
              id: 'task-open',
              type: 'task',
              canonicalName: 'Validate Northstar pilot export',
              status: 'blocked',
              assigneeUserId: 'user-mika',
            },
          ],
        },
      },
      userId: 'user-1',
      suggestions: [],
      members: [{ id: 'user-mika', label: 'Mika Product' }],
    });

    expect(html).toContain('Open 1 · Done 0');
    expect(html).toContain('Recent history');
    expect(html).toContain('No completed tasks yet');
    expect(html).toContain('Mika Product');
    expect(html).toContain('Validate Northstar pilot export');
  });

  it('shows Open and Done totals even when connected-task previews are truncated', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        type: 'company',
        canonicalName: 'Northstar Works',
        connectedWork: {
          ...detail.connectedWork,
          openTasks: Array.from({ length: 12 }, (_, index) => ({
            ...detail,
            id: `task-open-${index}`,
            type: 'task',
            canonicalName: `Open connected task ${index}`,
            status: 'todo',
          })),
          recentTasks: Array.from({ length: 8 }, (_, index) => ({
            ...detail,
            id: `task-done-${index}`,
            type: 'task',
            canonicalName: `Done connected task ${index}`,
            status: 'done',
          })),
          openTaskCount: 15,
          doneTaskCount: 9,
        },
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html).toContain('Open 15 · Done 9');
    expect(html).not.toContain('Open 12 · Done 8');
  });

  it('shows a quiet empty line when Recent history has no done tasks', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        type: 'company',
        canonicalName: 'Northstar Works',
        connectedWork: {
          ...detail.connectedWork,
          openTasks: [
            {
              ...detail,
              id: 'task-open',
              type: 'task',
              canonicalName: 'Validate Northstar pilot export',
              status: 'blocked',
            },
          ],
          recentTasks: [],
        },
      },
      userId: 'user-1',
      suggestions: [],
    });

    expect(html).toContain('Recent history');
    expect(html).toContain('No completed tasks yet');
    expect(html).not.toContain('Send Northwind data room');
  });

  it('does not show overdue styling on done connected tasks', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        type: 'project',
        canonicalName: 'Series A process',
        dueAt: null,
        connectedWork: {
          ...detail.connectedWork,
          openTasks: [],
          recentTasks: [
            {
              ...detail,
              id: 'task-done',
              type: 'task',
              canonicalName: 'Send Northwind data room',
              status: 'done',
              dueAt: new Date('2026-11-08T17:00:00.000Z'),
              updatedAt: new Date('2026-11-08T18:00:00.000Z'),
              assigneeUserId: 'user-harper',
            },
          ],
        },
      },
      userId: 'user-1',
      suggestions: [],
      members: [{ id: 'user-harper', label: 'Harper Singh' }],
    });

    expect(html).toContain('Send Northwind data room');
    expect(html).toContain('Due Nov 8, 2026');
    expect(html).toContain('data-due-status="scheduled"');
    expect(html).not.toContain('Completed Nov 8, 2026');
    expect(html).not.toContain('Overdue');
    expect(html).not.toContain('data-due-status="overdue"');
    expect(html).not.toContain('No completed tasks yet');
  });

  it('shows the status-change date for done connected tasks when completedAt is loaded', () => {
    const html = renderObjectDetail({
      detail: {
        ...detail,
        type: 'project',
        canonicalName: 'Series A process',
        dueAt: null,
        connectedWork: {
          ...detail.connectedWork,
          openTasks: [],
          recentTasks: [
            {
              ...detail,
              id: 'task-done',
              type: 'task',
              canonicalName: 'Send Northwind data room',
              status: 'done',
              dueAt: new Date('2026-11-01T17:00:00.000Z'),
              updatedAt: new Date('2026-11-09T18:00:00.000Z'),
              completedAt: new Date('2026-11-08T18:00:00.000Z'),
              assigneeUserId: 'user-harper',
            },
          ],
        },
      },
      userId: 'user-1',
      suggestions: [],
      members: [{ id: 'user-harper', label: 'Harper Singh' }],
    });

    expect(html).toContain('Completed Nov 8, 2026');
    expect(html).toContain('data-due-status="completed"');
    expect(html).not.toContain('Due Nov 1, 2026');
    expect(html).not.toContain('Overdue');
  });

  it('adds a related task from a company page', async () => {
    const user = userEvent.setup();
    const createdId = '11111111-1111-4111-8111-111111111111';
    vi.mocked(objectActions.createObjectAction).mockResolvedValue({ ok: true, id: createdId });
    vi.mocked(objectActions.addRelationshipAction).mockResolvedValue({ ok: true, id: 'rel-1' });
    render(
      objectDetailElement({
        detail: {
          ...detail,
          type: 'company',
          canonicalName: 'Northstar Works',
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    await user.type(screen.getByLabelText('New task name'), 'Confirm export mapping');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    await waitFor(() => {
      expect(objectActions.createObjectAction).toHaveBeenCalledWith({
        type: 'task',
        canonicalName: 'Confirm export mapping',
        status: 'todo',
        parentObjectId: null,
      });
    });
    expect(objectActions.addRelationshipAction).toHaveBeenCalledWith({
      fromEntityId: createdId,
      toEntityId: detail.id,
      kind: 'related',
    });
  });

  it('retries only the relationship after a related task is created but not linked', async () => {
    const user = userEvent.setup();
    const createdId = '11111111-1111-4111-8111-111111111111';
    vi.mocked(objectActions.createObjectAction).mockResolvedValue({ ok: true, id: createdId });
    vi.mocked(objectActions.addRelationshipAction)
      .mockResolvedValueOnce({ error: 'Failed to link' })
      .mockResolvedValueOnce({ ok: true, id: 'rel-1' });
    render(
      objectDetailElement({
        detail: {
          ...detail,
          type: 'company',
          canonicalName: 'Northstar Works',
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    const nameInput = screen.getByLabelText('New task name');
    await user.type(nameInput, 'Confirm export mapping');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    await waitFor(() => {
      expect(objectActions.addRelationshipAction).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Add task' })).toHaveProperty('disabled', false);
    });
    expect(objectActions.createObjectAction).toHaveBeenCalledTimes(1);
    expect(nameInput).toHaveProperty('value', 'Confirm export mapping');

    await user.click(screen.getByRole('button', { name: 'Add task' }));

    await waitFor(() => {
      expect(objectActions.addRelationshipAction).toHaveBeenCalledTimes(2);
    });
    expect(objectActions.createObjectAction).toHaveBeenCalledTimes(1);
    expect(objectActions.updateObjectAction).not.toHaveBeenCalled();
    expect(objectActions.addRelationshipAction).toHaveBeenNthCalledWith(2, {
      fromEntityId: createdId,
      toEntityId: detail.id,
      kind: 'related',
    });
    await waitFor(() => {
      expect(nameInput).toHaveProperty('value', '');
    });
  });

  it('applies a corrected title to the retained task when retrying a failed link', async () => {
    const user = userEvent.setup();
    const createdId = '11111111-1111-4111-8111-111111111111';
    vi.mocked(objectActions.createObjectAction).mockResolvedValue({ ok: true, id: createdId });
    vi.mocked(objectActions.updateObjectAction).mockResolvedValue({ ok: true, id: createdId });
    vi.mocked(objectActions.addRelationshipAction)
      .mockResolvedValueOnce({ error: 'Failed to link' })
      .mockResolvedValueOnce({ ok: true, id: 'rel-1' });
    render(
      objectDetailElement({
        detail: {
          ...detail,
          type: 'company',
          canonicalName: 'Northstar Works',
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    const nameInput = screen.getByLabelText('New task name');
    await user.type(nameInput, 'Confirm export mapping');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    await waitFor(() => {
      expect(objectActions.addRelationshipAction).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Add task' })).toHaveProperty('disabled', false);
    });

    await user.clear(nameInput);
    await user.type(nameInput, 'Confirm export mapping v2');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    await waitFor(() => {
      expect(objectActions.updateObjectAction).toHaveBeenCalledWith({
        id: createdId,
        canonicalName: 'Confirm export mapping v2',
      });
    });
    expect(objectActions.createObjectAction).toHaveBeenCalledTimes(1);
    expect(objectActions.addRelationshipAction).toHaveBeenCalledTimes(2);
    expect(objectActions.addRelationshipAction).toHaveBeenNthCalledWith(2, {
      fromEntityId: createdId,
      toEntityId: detail.id,
      kind: 'related',
    });
    await waitFor(() => {
      expect(nameInput).toHaveProperty('value', '');
    });
  });

  it('adds a project-linked task with parentObjectId', async () => {
    const user = userEvent.setup();
    vi.mocked(objectActions.createObjectAction).mockResolvedValue({
      ok: true,
      id: '22222222-2222-4222-8222-222222222222',
    });
    render(
      objectDetailElement({
        detail: {
          ...detail,
          type: 'project',
          canonicalName: 'Series A process',
        },
        userId: 'user-1',
        suggestions: [],
      }),
    );

    await user.type(screen.getByLabelText('New task name'), 'Collect diligence answers');
    await user.click(screen.getByRole('button', { name: 'Add task' }));

    await waitFor(() => {
      expect(objectActions.createObjectAction).toHaveBeenCalledWith({
        type: 'task',
        canonicalName: 'Collect diligence answers',
        status: 'todo',
        parentObjectId: detail.id,
      });
    });
    expect(objectActions.addRelationshipAction).not.toHaveBeenCalled();
  });

  it('changes connected task status inline', async () => {
    const user = userEvent.setup();
    vi.mocked(objectActions.updateObjectAction).mockResolvedValue({ ok: true, id: 'task-1' });
    render(
      objectDetailElement({
        detail: {
          ...detail,
          type: 'company',
          canonicalName: 'Northstar Works',
          connectedWork: {
            ...detail.connectedWork,
            openTasks: [
              {
                ...detail,
                id: 'task-1',
                type: 'task',
                canonicalName: 'Validate Northstar pilot export',
                status: 'blocked',
                assigneeUserId: 'user-mika',
              },
            ],
          },
        },
        userId: 'user-1',
        suggestions: [],
        members: [{ id: 'user-mika', label: 'Mika Product' }],
      }),
    );

    await user.click(
      screen.getByRole('button', { name: 'Status for Validate Northstar pilot export' }),
    );
    await user.selectOptions(screen.getByLabelText('Status'), 'doing');

    await waitFor(() => {
      expect(objectActions.updateObjectAction).toHaveBeenCalledWith({
        id: 'task-1',
        status: 'doing',
      });
    });
  });

  it('opens the connected-task due editor on the workspace-local date', async () => {
    const user = userEvent.setup();
    render(
      createElement(WorkspaceTimezoneProvider, {
        timezone: 'America/Los_Angeles',
        children: objectDetailElement({
          detail: {
            ...detail,
            type: 'company',
            canonicalName: 'Northstar Works',
            dueAt: null,
            connectedWork: {
              ...detail.connectedWork,
              openTasks: [
                {
                  ...detail,
                  id: 'task-1',
                  type: 'task',
                  canonicalName: 'Validate Northstar pilot export',
                  status: 'todo',
                  dueAt: new Date('2026-07-21T02:00:00.000Z'),
                },
              ],
            },
          },
          userId: 'user-1',
          suggestions: [],
        }),
      }),
    );

    expect(screen.getByText('Overdue Jul 20, 2026')).toBeTruthy();
    await user.click(
      screen.getByRole('button', { name: 'Due date for Validate Northstar pilot export' }),
    );
    expect(screen.getByLabelText('Due date')).toHaveProperty('value', '2026-07-20');
  });

  it('does not offer the generic unlink action for a task primary project', () => {
    render(
      objectDetailElement({
        detail: {
          ...detail,
          relationships: [
            {
              id: 'relationship-project',
              direction: 'out',
              kind: 'child',
              otherId: 'project-1',
              otherName: 'Clover website redesign',
              otherType: 'project',
            },
          ],
        },
        userId: 'user-1',
        suggestions: [],
        primaryProject: {
          taskId: detail.id,
          projectId: 'project-1',
          projectName: 'Clover website redesign',
          archivedAt: null,
        },
      }),
    );

    expect(screen.getAllByText('Clover website redesign').length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Unlink' })).toBeNull();
  });

  it('shows a status change immediately and rolls it back when the save fails', async () => {
    const user = userEvent.setup();
    let resolveUpdate: (value: { error: string }) => void = () => undefined;
    vi.mocked(objectActions.updateObjectAction).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveUpdate = resolve;
      }),
    );
    render(objectDetailElement({ detail, userId: 'user-1', suggestions: [] }));

    const statusControl = screen.getByRole('button', { name: 'Status for Send proposal' });
    expect(statusControl.textContent).toContain('To do');
    await user.click(statusControl);
    await user.selectOptions(screen.getByLabelText('Status'), 'doing');

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Status for Send proposal' }).textContent,
      ).toContain('In progress');
    });
    expect(objectActions.updateObjectAction).toHaveBeenCalledWith({
      id: detail.id,
      status: 'doing',
    });

    act(() => {
      resolveUpdate({ error: 'Status is locked' });
    });

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Status for Send proposal' }).textContent,
      ).toContain('To do');
    });
  });

  it('keeps a saved status without asking the router for a second render', async () => {
    const user = userEvent.setup();
    render(objectDetailElement({ detail, userId: 'user-1', suggestions: [] }));

    await user.click(screen.getByRole('button', { name: 'Status for Send proposal' }));
    await user.selectOptions(screen.getByLabelText('Status'), 'doing');

    await waitFor(() => {
      expect(objectActions.updateObjectAction).toHaveBeenCalledWith({
        id: detail.id,
        status: 'doing',
      });
    });
    expect(screen.getByRole('button', { name: 'Status for Send proposal' }).textContent).toContain(
      'In progress',
    );
    // updateObjectAction revalidates, so its response already carries the re-render.
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('shows a new comment immediately and restores the draft when posting fails', async () => {
    const user = userEvent.setup();
    let resolveCreate: (value: { error: string }) => void = () => undefined;
    vi.mocked(objectActions.createNoteAction).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveCreate = resolve;
      }),
    );
    render(objectDetailElement({ detail, userId: 'user-1', suggestions: [] }));

    const composer = screen.getByLabelText('New comment');
    await user.type(composer, 'Customer asked for a revised quote');
    await user.click(screen.getByRole('button', { name: 'Comment' }));

    await waitFor(() => {
      expect(screen.getByText('Customer asked for a revised quote')).toBeTruthy();
    });
    expect(screen.getByLabelText<HTMLTextAreaElement>('New comment').value).toBe('');

    act(() => {
      resolveCreate({ error: 'Comment could not be saved' });
    });

    await waitFor(() => {
      expect(screen.getByLabelText<HTMLTextAreaElement>('New comment').value).toBe(
        'Customer asked for a revised quote',
      );
    });
    expect(
      screen
        .queryAllByText('Customer asked for a revised quote')
        .filter((element) => element.tagName !== 'TEXTAREA'),
    ).toHaveLength(0);
  });

  it('applies refreshed server detail props without requiring updatedAt to change', async () => {
    const refreshedDetail = {
      ...detail,
      archivedAt: '2026-06-02T10:00:00.000Z',
      notes: [
        {
          id: 'note-1',
          body: 'Server note',
          authorUserId: 'user-1',
          createdAt: new Date('2026-06-02T09:00:00.000Z'),
          updatedAt: new Date('2026-06-02T09:00:00.000Z'),
        },
      ],
      relationships: [
        {
          id: 'relationship-1',
          direction: 'out',
          kind: 'related',
          otherId: 'object-2',
          otherName: 'Acme',
          otherType: 'company',
        },
      ],
      recentChanges: [
        {
          id: 'change-1',
          field: 'stage',
          previousValue: 'proposal',
          newValue: 'done',
          actorKind: 'user',
          confidence: 'high',
          status: 'applied',
          changedAt: new Date('2026-06-02T09:30:00.000Z'),
          evidence: [],
        },
      ],
    } as never;
    const { rerender } = render(objectDetailElement({ detail, userId: 'user-1', suggestions: [] }));

    expect(screen.queryByText('Server note')).toBeNull();

    rerender(objectDetailElement({ detail: refreshedDetail, userId: 'user-1', suggestions: [] }));

    await waitFor(() => {
      expect(screen.getByText('Server note')).toBeTruthy();
      expect(screen.getByText('Acme')).toBeTruthy();
      expect(screen.getByText('Archived')).toBeTruthy();
      expect(screen.getByText('Recent changes')).toBeTruthy();
    });
  });

  it('loads comments older than the first page and edits one of them', async () => {
    const user = userEvent.setup();
    const note = (id: string, body: string, createdAt: string) => ({
      id,
      body,
      authorUserId: 'user-1',
      createdAt,
      updatedAt: createdAt,
    });
    const requests: string[] = [];
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      requests.push(input as string);
      return requests.length === 1
        ? Promise.reject(new TypeError('Failed to fetch'))
        : Promise.resolve(
            Response.json({
              items: [note('note-1', 'First ever comment', '2026-05-01T09:00:00.000Z')],
              nextCursor: null,
            }),
          );
    });
    vi.mocked(objectActions.updateNoteAction).mockResolvedValue({ ok: true });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <ObjectDetailClient
          detail={
            {
              ...detail,
              notes: [note('note-2', 'Latest comment', '2026-06-02T09:00:00.000Z')],
              olderNotesCursor: 'before-note-2',
            } as never
          }
          userId="user-1"
          suggestions={[]}
        />
      </QueryClientProvider>,
    );

    await user.click(screen.getByRole('button', { name: 'Show older comments' }));
    await user.click(await screen.findByRole('button', { name: 'Try again' }));
    const oldest = await screen.findByText('First ever comment');
    expect(requests.at(-1)).toBe(
      '/api/objects/object-1/sections?section=notes&cursor=before-note-2',
    );
    expect(
      oldest.compareDocumentPosition(screen.getByText('Latest comment')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Show older comments' })).toBeNull();

    const oldestItem = oldest.closest('li');
    if (!oldestItem) throw new Error('Comment row missing');
    await user.click(within(oldestItem).getByRole('button', { name: 'Edit' }));
    const editor = screen.getByLabelText('Edit comment');
    await user.clear(editor);
    await user.type(editor, 'Corrected comment');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Corrected comment')).toBeTruthy();
    fetchSpy.mockRestore();
  });

  it('shows later server changes after an edit here', async () => {
    const user = userEvent.setup();
    const client = new QueryClient();
    const element = (next: typeof detail) => (
      <QueryClientProvider client={client}>
        <ObjectDetailClient detail={next} userId="user-1" suggestions={[]} />
      </QueryClientProvider>
    );
    const { rerender } = render(element(detail));
    const status = () => screen.getByRole('button', { name: /^Status for/ }).textContent;

    await user.click(screen.getByRole('button', { name: /^Status for/ }));
    await user.selectOptions(screen.getByLabelText('Status'), 'doing');
    const nameInput = screen.getByLabelText('Name');
    await user.clear(nameInput);
    await user.type(nameInput, 'Send renewed proposal{Enter}');
    await waitFor(() => {
      expect(objectActions.updateObjectAction).toHaveBeenCalledTimes(2);
    });

    // A render that predates the edit does not undo it.
    rerender(element({ ...detail, updatedAt: new Date('2026-06-01T10:01:00.000Z') }));
    expect(status()).toContain('In progress');

    const saved = { ...detail, status: 'doing', canonicalName: 'Send renewed proposal' };
    rerender(element(saved));
    rerender(element({ ...saved, status: 'done', canonicalName: 'Renamed by a teammate' }));
    await waitFor(() => {
      expect(status()).toContain('Done');
    });
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Renamed by a teammate');
  });

  it('preserves local form state when refreshed server props change updatedAt', async () => {
    const user = userEvent.setup();
    const refreshedDetail = {
      ...detail,
      updatedAt: new Date('2026-06-01T10:01:00.000Z'),
    };
    const { rerender } = render(objectDetailElement({ detail, userId: 'user-1', suggestions: [] }));

    const noteInput = screen.getByLabelText('New comment');
    await user.type(noteInput, 'Draft survives refresh');

    rerender(objectDetailElement({ detail: refreshedDetail, userId: 'user-1', suggestions: [] }));

    expect(screen.getByDisplayValue('Draft survives refresh')).toBeTruthy();
  });

  it('filters placeholder object search results against the current query', () => {
    const staleData = {
      query: 'Acme',
      results: [{ id: 'object-2', canonicalName: 'Acme Renewal', type: 'deal' }],
    };

    expect(visibleObjectSearchResultsForQuery(staleData, 'Globex')).toEqual([]);
    expect(visibleObjectSearchResultsForQuery(staleData, 'Acm')).toEqual(staleData.results);
  });
});
