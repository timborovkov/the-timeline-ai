import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { beforeEach, describe, it } from 'bun:test';
const OBJECT_ID = '44444444-4444-4444-8444-444444444444';

const fakes = vi.hoisted(() => ({
  auth: vi.fn(),
  resolveActiveTeam: vi.fn(),
  getObject: vi.fn(),
  getMergedObjectTarget: vi.fn(),
  markVisited: vi.fn(),
  isObjectPinned: vi.fn(),
  isPinned: vi.fn(),
  listObjects: vi.fn(),
  listPrimaryProjectsForTasks: vi.fn(),
  listObjectBoardContext: vi.fn(),
  listPendingSuggestions: vi.fn(),
  listPendingSuggestionsForObject: vi.fn(),
  listMembers: vi.fn(),
  objectDetailClientProps: vi.fn(),
  redirect: vi.fn((path: string) => {
    throw new Error(`redirect:${path}`);
  }),
  notFound: vi.fn(() => {
    throw new Error('notFound');
  }),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    redirect: fakes.redirect,
    notFound: fakes.notFound,
    useRouter: () => ({ back: vi.fn() }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@timeline/shared/team-scope'),
  () => ({
    withTeam: () => ({
      objects: {
        getObject: fakes.getObject,
        getMergedObjectTarget: fakes.getMergedObjectTarget,
        markVisited: fakes.markVisited,
        isObjectPinned: fakes.isObjectPinned,
        listObjects: fakes.listObjects,
        listPrimaryProjectsForTasks: fakes.listPrimaryProjectsForTasks,
      },
      boards: { listObjectBoardContext: fakes.listObjectBoardContext },
      suggestions: {
        listPendingSuggestions: fakes.listPendingSuggestions,
        listPendingSuggestionsForObject: fakes.listPendingSuggestionsForObject,
      },
      pins: { isPinned: fakes.isPinned },
      timeline: { listMembers: fakes.listMembers },
    }),
  }),
  () => import('@timeline/shared/team-scope'),
);
await vi.mock(
  import.meta.resolve('@/lib/auth'),
  () => ({ auth: fakes.auth }),
  () => import('@/lib/auth'),
);
await vi.mock(
  import.meta.resolve('@/lib/active-team'),
  () => ({ resolveActiveTeam: fakes.resolveActiveTeam }),
  () => import('@/lib/active-team'),
);
await vi.mock(
  import.meta.resolve('@/lib/db'),
  () => ({ db: {} }),
  () => import('@/lib/db'),
);
await vi.mock(
  import.meta.resolve('@/components/objects/object-detail-client'),
  () => ({
    ObjectDetailClient: (props: unknown) => {
      fakes.objectDetailClientProps(props);
      return <div data-testid="object-detail" />;
    },
  }),
  () => import('@/components/objects/object-detail-client'),
);

const { renderToStaticMarkup } = await import('react-dom/server');

const { default: ObjectDetailPage } = await import('./page.js');

beforeEach(() => {
  vi.clearAllMocks();
  process.env.AUTH_URL = 'https://timeline.example.com';
  fakes.auth.mockResolvedValue({ user: { id: 'user-1' } });
  fakes.resolveActiveTeam.mockResolvedValue({ active: { teamId: 'team-1' } });
  fakes.listObjects.mockResolvedValue([]);
  fakes.listPrimaryProjectsForTasks.mockResolvedValue([]);
  fakes.isObjectPinned.mockResolvedValue(false);
  fakes.isPinned.mockResolvedValue(false);
  fakes.getObject.mockResolvedValue({
    id: OBJECT_ID,
    type: 'task',
    canonicalName: 'Send proposal',
    status: 'todo',
    stage: null,
    priority: null,
    ownerUserId: null,
    assigneeUserId: null,
    dueAt: null,
    agentSuggested: false,
    taskCategory: null,
    taskCategoryMode: null,
    taskCategorySource: null,
    taskCategoryStatus: null,
    taskCategoryUpdatedAt: null,
    archivedAt: null,
    aliases: [],
    metadata: {},
    updatedAt: new Date('2026-06-01T10:00:00.000Z'),
    createdAt: new Date('2026-06-01T10:00:00.000Z'),
    notes: [],
    relationships: [],
    recentChanges: [],
    identityFacets: [],
    sourceEvents: [],
    facts: [],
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
    newSinceLastVisit: 0,
    lastVisitedAt: null,
  });
  fakes.getMergedObjectTarget.mockResolvedValue(null);
  fakes.listObjectBoardContext.mockResolvedValue([]);
  fakes.listPendingSuggestions.mockResolvedValue([]);
  fakes.listPendingSuggestionsForObject.mockResolvedValue([]);
  fakes.listMembers.mockResolvedValue([]);
});

describe('ObjectDetailPage', () => {
  it('uses a safe same-origin returnTo path for the back link fallback', async () => {
    const html = renderToStaticMarkup(
      await ObjectDetailPage({
        params: Promise.resolve({ id: OBJECT_ID }),
        searchParams: Promise.resolve({ returnTo: '/app/tasks?task=task-1' }),
      }),
    );

    expect(html).toContain('href="/app/tasks?task=task-1"');
  });

  it('loads pending suggestions for the object instead of the workspace-newest list', async () => {
    renderToStaticMarkup(
      await ObjectDetailPage({
        params: Promise.resolve({ id: OBJECT_ID }),
      }),
    );

    expect(fakes.listPendingSuggestionsForObject).toHaveBeenCalledWith(OBJECT_ID);
    expect(fakes.listPendingSuggestions).not.toHaveBeenCalled();
  });

  it('falls back to objects when returnTo is external', async () => {
    const html = renderToStaticMarkup(
      await ObjectDetailPage({
        params: Promise.resolve({ id: OBJECT_ID }),
        searchParams: Promise.resolve({ returnTo: 'https://evil.example/app/tasks' }),
      }),
    );

    expect(html).toContain('href="/app/objects"');
  });

  it('keeps sibling create items with pending relationship bundles for the object page', async () => {
    fakes.listPendingSuggestionsForObject.mockResolvedValue([
      {
        id: 'bundle-1',
        source: 'background',
        status: 'pending',
        title: 'Remember Riley Example and NVP',
        summary: null,
        reason: null,
        confidence: 'medium',
        createdAt: new Date('2026-06-01T10:00:00.000Z'),
        evidence: [],
        items: [
          {
            id: 'item-person',
            status: 'pending',
            operation: 'create',
            targetKind: 'object',
            targetId: null,
            resultId: null,
            title: 'Riley Example',
            description: null,
            proposedPayload: {
              type: 'person',
              canonicalName: 'Riley Example',
              localRef: 'riley-example',
            },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
          {
            id: 'item-relationship',
            status: 'pending',
            operation: 'create',
            targetKind: 'object_relationship',
            targetId: null,
            resultId: null,
            title: 'Relate Riley Example and Send proposal',
            description: null,
            proposedPayload: {
              fromRef: 'riley-example',
              toEntityId: OBJECT_ID,
              kind: 'related',
            },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
          {
            id: 'item-unrelated-task',
            status: 'pending',
            operation: 'create',
            targetKind: 'object',
            targetId: null,
            resultId: null,
            title: 'Prepare unrelated board update',
            description: null,
            proposedPayload: {
              type: 'task',
              canonicalName: 'Prepare unrelated board update',
            },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
        ],
      },
    ]);

    renderToStaticMarkup(
      await ObjectDetailPage({
        params: Promise.resolve({ id: OBJECT_ID }),
      }),
    );

    const props = fakes.objectDetailClientProps.mock.calls.at(-1)?.[0] as
      { suggestions?: { items: { id: string }[] }[] } | undefined;
    expect(props?.suggestions?.[0]?.items.map((item) => item.id)).toEqual([
      'item-person',
      'item-relationship',
    ]);
  });

  it('does not keep failed sibling create items for pending relationship bundles', async () => {
    fakes.listPendingSuggestionsForObject.mockResolvedValue([
      {
        id: 'bundle-1',
        source: 'background',
        status: 'partially_resolved',
        title: 'Remember Riley Example and NVP',
        summary: null,
        reason: null,
        confidence: 'medium',
        createdAt: new Date('2026-06-01T10:00:00.000Z'),
        evidence: [],
        items: [
          {
            id: 'item-person',
            status: 'failed',
            operation: 'create',
            targetKind: 'object',
            targetId: null,
            resultId: null,
            title: 'Riley Example',
            description: null,
            proposedPayload: {
              type: 'person',
              canonicalName: 'Riley Example',
              localRef: 'riley-example',
            },
            failureReason: 'Needs retry',
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
          {
            id: 'item-relationship',
            status: 'pending',
            operation: 'create',
            targetKind: 'object_relationship',
            targetId: null,
            resultId: null,
            title: 'Relate Riley Example and Send proposal',
            description: null,
            proposedPayload: {
              fromRef: 'riley-example',
              toEntityId: OBJECT_ID,
              kind: 'related',
            },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
        ],
      },
    ]);

    renderToStaticMarkup(
      await ObjectDetailPage({
        params: Promise.resolve({ id: OBJECT_ID }),
      }),
    );

    const props = fakes.objectDetailClientProps.mock.calls.at(-1)?.[0] as
      { suggestions?: { items: { id: string }[] }[] } | undefined;
    expect(props?.suggestions?.[0]?.items.map((item) => item.id)).toEqual(['item-relationship']);
  });

  it('keeps pending local-ref relationships after sibling object creates are accepted', async () => {
    fakes.listPendingSuggestionsForObject.mockResolvedValue([
      {
        id: 'bundle-1',
        source: 'background',
        status: 'partially_resolved',
        title: 'Remember Riley Example and NVP',
        summary: null,
        reason: null,
        confidence: 'medium',
        createdAt: new Date('2026-06-01T10:00:00.000Z'),
        evidence: [],
        items: [
          {
            id: 'item-person',
            status: 'accepted',
            operation: 'create',
            targetKind: 'object',
            targetId: null,
            resultId: OBJECT_ID,
            title: 'Riley Example',
            description: null,
            proposedPayload: {
              type: 'person',
              canonicalName: 'Riley Example',
              localRef: 'riley-example',
            },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
          {
            id: 'item-relationship',
            status: 'pending',
            operation: 'create',
            targetKind: 'object_relationship',
            targetId: null,
            resultId: null,
            title: 'Relate Riley Example and NVP',
            description: null,
            proposedPayload: {
              fromRef: 'riley-example',
              toEntityId: '66666666-6666-4666-8666-666666666666',
              kind: 'related',
            },
            failureReason: null,
            createdAt: new Date('2026-06-01T10:00:00.000Z'),
          },
        ],
      },
    ]);

    renderToStaticMarkup(
      await ObjectDetailPage({
        params: Promise.resolve({ id: OBJECT_ID }),
      }),
    );

    const props = fakes.objectDetailClientProps.mock.calls.at(-1)?.[0] as
      { suggestions?: { items: { id: string }[] }[] } | undefined;
    expect(props?.suggestions?.[0]?.items.map((item) => item.id)).toEqual(['item-relationship']);
  });
});
