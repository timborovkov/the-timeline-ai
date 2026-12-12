import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import type { ReactNode } from 'react';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  createFolderAction: vi.fn(),
  deleteFolderAction: vi.fn(),
  finalizeDocumentVersionAction: vi.fn(),
  requestDocumentUploadAction: vi.fn(),
  notifyAction: vi.fn(),
  notifyError: vi.fn(),
  useQueryClient: vi.fn(),
  useDocumentListQuery: vi.fn(),
}));

await vi.mock(
  import.meta.resolve('next/navigation'),
  async () => ({
    ...(await import('next/navigation')),
    useRouter: () => ({ refresh: vi.fn() }),
  }),
  () => import('next/navigation'),
);
await vi.mock(
  import.meta.resolve('@tanstack/react-query'),
  () => ({ useQueryClient: fakes.useQueryClient }),
  () => import('@tanstack/react-query'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: async (options: { run: () => Promise<{ error?: string }> }) => {
      fakes.notifyAction(options);
      return options.run();
    },
    notifyError: (id: string, message: string) => {
      fakes.notifyError(id, message);
    },
  }),
  () => import('@/lib/notify'),
);
await vi.mock(
  import.meta.resolve('@/hooks/use-paginated-queries'),
  () => ({
    useDocumentListQuery: fakes.useDocumentListQuery,
  }),
  () => import('@/hooks/use-paginated-queries'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/documents'),
  () => ({
    suggestDocumentObjectsAction: vi.fn().mockResolvedValue({ ok: true }),
    createFolderAction: fakes.createFolderAction,
    deleteFolderAction: fakes.deleteFolderAction,
    finalizeDocumentVersionAction: fakes.finalizeDocumentVersionAction,
    requestDocumentUploadAction: fakes.requestDocumentUploadAction,
  }),
  () => import('@/app/actions/documents'),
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
  import.meta.resolve('@/components/collections/virtual-list'),
  () => ({
    VirtualList: ({
      items,
      renderItem,
      getItemKey,
    }: {
      items: { id: string }[];
      renderItem: (item: { id: string }, index: number) => ReactNode;
      getItemKey: (item: { id: string }, index: number) => string;
    }) =>
      createElement(
        'div',
        null,
        items.map((item, index) =>
          createElement('div', { key: getItemKey(item, index) }, renderItem(item, index)),
        ),
      ),
  }),
  () => import('@/components/collections/virtual-list'),
);

const { cleanup, render, screen, waitFor } = await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');
const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

const { DocumentDrive } = await import('./document-drive.js');

const EVENT_ID = '11111111-1111-4111-8111-111111111111';

function driveElement(overrides: Partial<Parameters<typeof DocumentDrive>[0]> = {}) {
  return createElement(DocumentDrive, {
    currentFolderId: null,
    breadcrumbs: [{ id: null, name: 'Documents' }],
    folders: [],
    documents: [],
    documentsNextCursor: null,
    defaultVisibility: 'team',
    defaultVisibilityUserIds: null,
    members: [],
    ...overrides,
  });
}

function renderDrive(overrides: Partial<Parameters<typeof DocumentDrive>[0]> = {}) {
  return renderToStaticMarkup(driveElement(overrides));
}

beforeEach(() => {
  vi.clearAllMocks();
  fakes.useQueryClient.mockReturnValue({ setQueryData: vi.fn() });
  fakes.useDocumentListQuery.mockImplementation((_folderId: string | null, initial: unknown) => ({
    data: { pages: [initial] },
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('DocumentDrive', () => {
  it('renders empty drive actions in a named document location', () => {
    const html = renderDrive();

    expect(html).toContain('New folder');
    expect(html).toContain('Upload');
    expect(html).toContain('No documents yet');
    expect(html).toContain('Upload first document');
    expect(html).toContain('aria-label="Document location"');
    expect(html).toContain('aria-current="page"');
  });

  it('labels document controls and keeps folder deletion keyboard reachable', () => {
    render(
      driveElement({
        folders: [
          {
            id: 'folder-2',
            name: 'Acme',
            visibility: 'team',
            updatedAt: '2026-06-01T10:00:00.000Z',
          },
        ],
      }),
    );

    expect(screen.getByRole('navigation', { name: 'Document location' })).toBeTruthy();
    expect(screen.getByText('Documents').getAttribute('aria-current')).toBe('page');
    expect(
      screen.getByRole('combobox', {
        name: 'Default visibility for new documents and folders',
      }),
    ).toBeTruthy();
    const deleteFolder = screen.getByRole('button', { name: 'Delete folder Acme' });
    deleteFolder.focus();
    expect(document.activeElement).toBe(deleteFolder);
  });

  it('renders folders, documents, breadcrumbs, and visibility controls', () => {
    const html = renderDrive({
      currentFolderId: 'folder-1',
      breadcrumbs: [
        { id: null, name: 'Documents' },
        { id: 'folder-1', name: 'Customers' },
      ],
      folders: [
        {
          id: 'folder-2',
          name: 'Acme',
          visibility: 'team',
          updatedAt: '2026-06-01T10:00:00.000Z',
        },
      ],
      documents: [
        {
          id: 'doc-1',
          name: 'Proposal.pdf',
          metadata: {},
          fileKind: 'document',
          visibility: 'private',
          updatedAt: '2026-06-01T10:00:00.000Z',
          ownerUserId: 'user-1',
          pinned: false,
          currentVersion: {
            id: 'version-1',
            version: 1,
            byteSize: 1536,
            contentType: 'application/pdf',
            processingStatus: 'embedded',
            sourceEventId: 'event-1',
            createdAt: '2026-06-01T10:00:00.000Z',
          },
          provenance: {
            source: 'telegram',
            sourceEventId: 'event-1',
            parentEventId: EVENT_ID,
            occurredAt: '2026-06-01T09:59:00.000Z',
            summary: 'Uploaded Proposal.pdf',
          },
          description: 'A customer proposal with pricing and terms.',
          presentation: {
            displayTitle: 'Proposal.pdf',
            storedName: 'Proposal.pdf',
            suggestedTitle: null,
            isGeneratedName: false,
            fallbackTitle: 'PDF attachment',
          },
        },
      ],
      defaultVisibility: 'specific_users',
      defaultVisibilityUserIds: ['user-1'],
      members: [{ id: 'user-1', label: 'Ada' }],
    });

    expect(html).toContain('Customers');
    expect(html).toContain('Folders');
    expect(html).toContain('Acme');
    expect(html).toContain('Documents');
    expect(html).toContain('Proposal.pdf');
    expect(html).toContain('A customer proposal with pricing and terms.');
    expect(html).toContain('Telegram');
    expect(html).toContain('Event');
    expect(html).toContain('New item visibility');
    expect(html).toContain('Ada');
    expect(html).not.toMatch(/<h2[^>]*uppercase[^>]*>Folders<\/h2>/);
    expect(html).not.toMatch(/<h2[^>]*uppercase[^>]*>Documents<\/h2>/);
  });

  it('groups new-item access controls with visible keyboard focus treatment', () => {
    render(
      driveElement({
        defaultVisibility: 'specific_users',
        defaultVisibilityUserIds: ['user-1'],
        members: [
          { id: 'user-1', label: 'Ada' },
          { id: 'user-2', label: 'Grace' },
        ],
      }),
    );

    expect(screen.getByRole('group', { name: 'New item visibility' })).toBeTruthy();
    const visibility = screen.getByRole('combobox', {
      name: 'Default visibility for new documents and folders',
    });
    expect(visibility.className).toContain('focus-visible:ring-2');

    expect(screen.getByRole('group', { name: 'People with access' })).toBeTruthy();
    const ada = screen.getByRole('checkbox', { name: 'Ada' });
    expect((ada as HTMLInputElement).checked).toBe(true);
    expect(ada.className).toContain('focus-visible:ring-2');
    expect(screen.getByRole('checkbox', { name: 'Grace' })).toHaveProperty('checked', false);
    expect(ada.id).not.toContain('user-1');
  });

  it('keeps a folder deletion control discoverable and operable for keyboard users', async () => {
    const user = userEvent.setup();
    render(
      driveElement({
        folders: [
          {
            id: 'folder-2',
            name: 'Acme',
            visibility: 'team',
            updatedAt: '2026-06-01T10:00:00.000Z',
          },
        ],
      }),
    );

    const deleteFolder = screen.getByRole('button', { name: 'Delete folder Acme' });
    expect(deleteFolder.className).toContain('min-h-10');
    expect(deleteFolder.className).toContain('focus-visible:ring-2');
    expect(deleteFolder.className).not.toContain('opacity-0');
    expect(screen.getByRole('group', { name: 'Actions for Acme' })).toBeTruthy();

    deleteFolder.focus();
    await user.keyboard('{Enter}');

    expect(screen.getByRole('heading', { name: 'Delete folder?' })).toBeTruthy();
    expect(screen.getByText('Documents inside stay where they are.')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
  });

  it('uses safe wording when document storage cannot be reached', async () => {
    const user = userEvent.setup();
    fakes.requestDocumentUploadAction.mockResolvedValue({
      ok: true,
      url: 'https://storage.example.test/upload',
      versionId: 'version-1',
    });
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('network failed')));

    render(driveElement());

    await user.upload(
      screen.getByLabelText('Upload document'),
      new File(['contents'], 'customer-plan.pdf', { type: 'application/pdf' }),
    );

    await waitFor(() => {
      expect(fakes.notifyAction).toHaveBeenCalledWith(
        expect.objectContaining({
          error: 'Couldn’t upload document',
        }),
      );
    });
    expect(await screen.findByText(/Unable to reach document storage/)).toBeTruthy();
    expect(screen.queryByText(/S3_PUBLIC_ENDPOINT/)).toBeNull();
    expect(screen.queryByText(/RustFS/)).toBeNull();
  });

  it('opens document provenance with the full timeline event id', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve(
        Response.json({
          preview: {
            ref: { kind: 'timeline_event', id: EVENT_ID },
            title: 'Timeline Event',
            subtitle: 'telegram · Jun 1, 2026',
            body: 'Uploaded Proposal.pdf',
            href: `/app/timeline?event=${EVENT_ID}#ev-${EVENT_ID}`,
          },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      driveElement({
        documents: [
          {
            id: 'doc-1',
            name: 'Proposal.pdf',
            metadata: {},
            fileKind: 'document',
            visibility: 'private',
            updatedAt: '2026-06-01T10:00:00.000Z',
            ownerUserId: 'user-1',
            pinned: false,
            currentVersion: {
              id: 'version-1',
              version: 1,
              byteSize: 1536,
              contentType: 'application/pdf',
              processingStatus: 'embedded',
              sourceEventId: null,
              createdAt: '2026-06-01T10:00:00.000Z',
            },
            provenance: {
              source: 'telegram',
              sourceEventId: null,
              parentEventId: EVENT_ID,
              occurredAt: '2026-06-01T09:59:00.000Z',
              summary: 'Uploaded Proposal.pdf',
            },
            description: 'A customer proposal with pricing and terms.',
            presentation: {
              displayTitle: 'Proposal.pdf',
              storedName: 'Proposal.pdf',
              suggestedTitle: null,
              isGeneratedName: false,
              fallbackTitle: 'PDF attachment',
            },
          },
        ],
      }),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Event' }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error('expected document evidence preview request');
    const [url, init] = call;
    if (!init) throw new Error('expected document evidence preview request options');
    if (typeof init.body !== 'string') throw new Error('expected string request body');
    expect(url).toBe('/api/artifacts/preview');
    expect(JSON.parse(init.body)).toEqual({
      ref: { kind: 'timeline_event', id: EVENT_ID },
      region: { locale: 'en-US', timezone: 'Europe/Helsinki' },
    });
    const fullPage = await screen.findByRole('link', { name: /Open on Timeline/ });
    expect(fullPage.getAttribute('href')).toBe(`/app/timeline?event=${EVENT_ID}#ev-${EVENT_ID}`);
  });

  it('renders suggested titles for generated captured filenames', () => {
    const html = renderDrive({
      documents: [
        {
          id: 'doc-generated',
          name: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000002.jpg',
          metadata: { suggested_title: 'Whiteboard planning photo' },
          fileKind: 'document',
          visibility: 'team',
          updatedAt: '2026-06-01T10:00:00.000Z',
          ownerUserId: 'user-1',
          pinned: false,
          currentVersion: {
            id: 'version-generated',
            version: 1,
            byteSize: 1536,
            contentType: 'image/jpeg',
            processingStatus: 'chunked',
            sourceEventId: null,
            createdAt: '2026-06-01T10:00:00.000Z',
          },
          provenance: {
            source: 'telegram',
            sourceEventId: null,
            parentEventId: null,
            occurredAt: null,
            summary: null,
          },
          description: 'A photo of a whiteboard with planning notes.',
          presentation: {
            displayTitle: 'Whiteboard planning photo',
            storedName: 'AgACAgQSyntheticTelegramAttachmentForDisplayTestsFixture000002.jpg',
            suggestedTitle: 'Whiteboard planning photo',
            isGeneratedName: true,
            fallbackTitle: 'Image attachment',
          },
        },
      ],
    });

    expect(html).toContain('Whiteboard planning photo');
    expect(html).toContain('Stored as');
    expect(html).toContain('planning notes');
  });
});
