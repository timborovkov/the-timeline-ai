import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import type { ComponentProps, ReactNode } from 'react';
// Test environment: happy-dom

const fakes = vi.hoisted(() => ({
  refresh: vi.fn(),
  loadSuggestionsPageAction: vi.fn(),
  acceptAllSuggestionAction: vi.fn(),
  acceptSuggestionItemAction: vi.fn(),
  undoAutomaticTaskUpdateAction: vi.fn(),
  acceptVisibleSuggestionsAction: vi.fn(),
  rejectSuggestionItemAction: vi.fn(),
  rejectVisibleSuggestionsAction: vi.fn(),
  reviseSuggestionItemAction: vi.fn(),
  reviseTaskSuggestionItemAction: vi.fn(),
  setProposalMemberAction: vi.fn(),
  updateExistingTaskAction: vi.fn(),
  searchObjectsAction: vi.fn(),
  getApprovalTargetSnapshotAction: vi.fn(),
  inspectSuggestionEvidenceAction: vi.fn(),
  notifyAction: vi.fn(async (options: { run: () => Promise<{ error?: string }> }) => options.run()),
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
  import.meta.resolve('@/app/actions/suggestions'),
  () => ({
    acceptAllSuggestionAction: fakes.acceptAllSuggestionAction,
    acceptSuggestionItemAction: fakes.acceptSuggestionItemAction,
    undoAutomaticTaskUpdateAction: fakes.undoAutomaticTaskUpdateAction,
    acceptVisibleSuggestionsAction: fakes.acceptVisibleSuggestionsAction,
    rejectSuggestionItemAction: fakes.rejectSuggestionItemAction,
    rejectVisibleSuggestionsAction: fakes.rejectVisibleSuggestionsAction,
    reviseSuggestionItemAction: fakes.reviseSuggestionItemAction,
    reviseTaskSuggestionItemAction: fakes.reviseTaskSuggestionItemAction,
    setProposalMemberAction: fakes.setProposalMemberAction,
    updateExistingTaskAction: fakes.updateExistingTaskAction,
  }),
  () => import('@/app/actions/suggestions'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/objects'),
  () => ({ searchObjectsAction: fakes.searchObjectsAction }),
  () => import('@/app/actions/objects'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/approval-preview'),
  () => ({
    getApprovalTargetSnapshotAction: fakes.getApprovalTargetSnapshotAction,
    inspectSuggestionEvidenceAction: fakes.inspectSuggestionEvidenceAction,
  }),
  () => import('@/app/actions/approval-preview'),
);
await vi.mock(
  import.meta.resolve('@/lib/notify'),
  async () => ({
    ...(await import('@/lib/notify')),
    notifyAction: fakes.notifyAction,
  }),
  () => import('@/lib/notify'),
);
await vi.mock(
  import.meta.resolve('@/app/actions/collection-pages'),
  () => ({
    loadSuggestionsPageAction: fakes.loadSuggestionsPageAction,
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

const { act, cleanup, fireEvent, render, screen, waitFor, within } =
  await import('@testing-library/react');
const { default: userEvent } = await import('@testing-library/user-event');

const { createElement } = await import('react');
const { renderToStaticMarkup } = await import('react-dom/server');

const { ApprovalsClient } = await import('./approvals-client.js');

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const PARENT_ID = '66666666-6666-4666-8666-666666666666';

beforeEach(() => {
  vi.clearAllMocks();
  fakes.loadSuggestionsPageAction.mockResolvedValue({ suggestions: [], nextCursor: null });
  fakes.acceptAllSuggestionAction.mockResolvedValue({ ok: true });
  fakes.acceptSuggestionItemAction.mockResolvedValue({ ok: true });
  fakes.undoAutomaticTaskUpdateAction.mockResolvedValue({ ok: true });
  fakes.acceptVisibleSuggestionsAction.mockResolvedValue({ ok: true });
  fakes.rejectSuggestionItemAction.mockResolvedValue({ ok: true });
  fakes.rejectVisibleSuggestionsAction.mockResolvedValue({ ok: true });
  fakes.reviseSuggestionItemAction.mockResolvedValue({ ok: true });
  fakes.reviseTaskSuggestionItemAction.mockResolvedValue({ ok: true });
  fakes.setProposalMemberAction.mockResolvedValue({ ok: true });
  fakes.updateExistingTaskAction.mockResolvedValue({ ok: true, merged: 1 });
  fakes.searchObjectsAction.mockResolvedValue({ results: [] });
  fakes.getApprovalTargetSnapshotAction.mockResolvedValue({
    ok: true,
    snapshot: { kind: 'none' },
    members: {},
  });
  fakes.notifyAction.mockImplementation(
    async ({ run }: { run: () => Promise<{ error?: string }> }) => run(),
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('ApprovalsClient', () => {
  it('selects all matching pages before deciding and reports batch progress', async () => {
    const user = userEvent.setup();
    const first = inboxBundle(
      'pending',
      Array.from({ length: 20 }, (_, i) => `Task ${i}`),
    );
    const next = inboxBundle('pending');
    next.id = 'more';
    next.items = next.items.map((item) => ({ ...item, id: 'more-item' }));
    fakes.loadSuggestionsPageAction
      .mockResolvedValueOnce({ suggestions: [], nextCursor: 'next-page' })
      .mockResolvedValueOnce({ suggestions: [next], nextCursor: null });
    const decision = Promise.withResolvers<{ ok: boolean }>();
    fakes.acceptVisibleSuggestionsAction
      .mockResolvedValueOnce({ ok: true })
      .mockReturnValueOnce(decision.promise);
    render(<ApprovalsClient suggestions={[first]} nextCursor="page" projectId="project" />);
    await user.click(screen.getByRole('button', { name: 'Select all matching' }));
    expect(fakes.loadSuggestionsPageAction).toHaveBeenLastCalledWith(
      expect.objectContaining({ cursor: 'next-page', projectId: 'project' }),
    );
    expect(screen.getByLabelText('21 proposals selected')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Accept$/ }));
    await waitFor(() => {
      expect(screen.getByText(/20 of 21 processed/)).toBeTruthy();
    });
    expect(fakes.acceptVisibleSuggestionsAction).toHaveBeenLastCalledWith({
      suggestions: [{ suggestionId: 'more', itemIds: ['more-item'] }],
    });
    decision.resolve({ ok: true });
    await waitFor(() => {
      expect(screen.queryByText(/of 21 processed/)).toBeNull();
    });
  });

  it.each(['accepted', 'rejected', 'superseded'])(
    'keeps %s inbox proposals read-only',
    (status) => {
      render(<ApprovalsClient layout="inbox" suggestions={[inboxBundle(status)]} />);
      const review = screen.getByRole('region', { name: 'Review proposal' });
      expect(within(review).getByText(`${status} · Read-only`)).toBeTruthy();
      expect(screen.getByText(status)).toBeTruthy();
      expect(within(review).queryByRole('button', { name: 'Accept' })).toBeNull();
      expect(within(review).queryByRole('button', { name: 'Reject' })).toBeNull();
      expect(within(review).queryByRole('button', { name: 'Change' })).toBeNull();
    },
  );

  it('locks decisions while the previous inbox proposal is still being accepted', async () => {
    fakes.acceptSuggestionItemAction.mockReturnValue(new Promise(() => undefined));
    render(
      <ApprovalsClient
        layout="inbox"
        suggestions={[inboxBundle('pending', ['First proposal', 'Second proposal'])]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Accept' }));
    const review = screen.getByRole('region', { name: 'Review proposal' });
    expect(within(review).getByRole('heading', { name: 'Second proposal' })).toBeTruthy();
    const accept = within(review).getByRole('button', { name: 'Accept' });
    expect(accept.hasAttribute('disabled')).toBe(true);
    fireEvent.click(accept);
    await waitFor(() => {
      expect(fakes.acceptSuggestionItemAction).toHaveBeenCalledTimes(1);
    });
  });

  it('keeps inbox decisions in review and preserves the proposal reason', async () => {
    const user = userEvent.setup();
    render(
      <ApprovalsClient
        layout="inbox"
        suggestions={[
          {
            id: 'inbox-bundle',
            source: 'background',
            status: 'pending',
            title: 'Follow-up',
            summary: null,
            reason: 'The customer requested a follow-up.',
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'inbox-item',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Follow up with customer',
                description: null,
                proposedPayload: { name: 'Follow up with customer' },
                failureReason: null,
              },
            ],
          },
        ]}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Accept Follow up with customer' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Preview Follow up with customer' }));
    const review = await screen.findByRole('region', { name: 'Review proposal' });
    expect(within(review).getByText('The customer requested a follow-up.')).toBeTruthy();
    await user.click(within(review).getByRole('button', { name: /^Accept$/ }));
    await waitFor(() => {
      expect(fakes.acceptSuggestionItemAction).toHaveBeenCalledWith({ itemId: 'inbox-item' });
    });
  });
  it('offers Undo only in resolved history for a supported automatic task change', async () => {
    const bundle = inboxBundle('accepted');
    const item = bundle.items[0];
    if (!item) throw new Error('Missing test approval');
    render(
      <ApprovalsClient
        layout="inbox"
        suggestions={[
          {
            ...bundle,
            items: [
              {
                ...item,
                operation: 'update',
                targetKind: 'task',
                metadata: {
                  approval_decision: 'automatic',
                  approval_policy_revision: 'revision-1',
                  task_update_undo_available: true,
                },
              },
            ],
          },
        ]}
      />,
    );
    const review = screen.getByRole('region', { name: 'Review proposal' });
    expect(within(review).getByText(/workspace policy revision revision-1/i)).toBeTruthy();
    expect(within(review).queryByRole('button', { name: 'Accept' })).toBeNull();
    fireEvent.click(within(review).getByRole('button', { name: 'Undo task change' }));
    await waitFor(() => {
      expect(fakes.undoAutomaticTaskUpdateAction).toHaveBeenCalledWith({ itemId: item.id });
    });
  });

  it('renders the empty approval state', () => {
    const html = renderToStaticMarkup(createElement(ApprovalsClient, { suggestions: [] }));

    expect(html).toContain('No proposals to review');
    expect(html).toContain('Open timeline');
  });

  it('renders filter-specific empty approval copy', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [],
        emptyState: {
          title: 'No failed approvals',
          body: 'Approvals that need a retry or rejection will appear here.',
        },
      }),
    );

    expect(html).toContain('No failed approvals');
    expect(html).toContain('Approvals that need a retry or rejection will appear here.');
    expect(html).not.toContain('No proposals to review');
  });

  it('renders actionable pending suggestions with evidence and accept controls', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'America/Los_Angeles',
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: 'A commitment was found.',
            reason: 'Timeline source evidence',
            confidence: 'high',
            metadata: {
              reconciliation_output_ids: ['99999999-9999-4999-8999-999999999999'],
              reconciliation_cluster_ids: ['22222222-2222-4222-8222-222222222222'],
            },
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [
              {
                rawEventId: EVENT_ID,
                quote: 'I will send the proposal',
                occurredAt: '2026-06-01T10:00:00.000Z',
                source: 'slack',
              },
            ],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: 'Send Acme the proposal.',
                proposedPayload: {
                  canonicalName: 'Send proposal',
                  taskCategory: 'sales',
                  taskCategoryMode: 'automatic',
                  dueAt: '2026-07-19T00:00:00.000Z',
                  status: 'todo',
                  parentObjectId: PARENT_ID,
                  parentName: 'Acme renewal',
                },
                metadata: {
                  reconciliation_output_id: '99999999-9999-4999-8999-999999999999',
                  reconciliation_cluster_id: '22222222-2222-4222-8222-222222222222',
                },
                failureReason: null,
              },
              {
                id: 'item-2',
                status: 'failed',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Proposal meeting',
                description: null,
                proposedPayload: { title: 'Proposal meeting' },
                metadata: {},
                failureReason: 'Calendar conflict',
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Follow up with Acme');
    expect(html).toContain('Send proposal');
    expect(html).toContain('Calendar conflict');
    expect(html).toContain('I will send the proposal');
    expect(html).toContain('Evidence from Slack');
    expect(html).toContain('create task');
    expect(html).toContain('Sales');
    expect(html).toContain('Acme renewal');
    expect(html).toContain('Overdue · Jul 19, 2026');
    expect(html).not.toContain('Due Jul 18, 2026');
    expect(html).not.toContain(PARENT_ID);
    expect(html).toContain('Why this was suggested · 1 source');
    expect(html).not.toContain('Technical details');
    expect(html).not.toContain('Open processing record');
    expect(html).not.toContain('Reconciliation output');
    expect(html).not.toContain('Accept all visible');
    expect(html).toContain('aria-label="Accept Send proposal"');
    expect(html).toContain('aria-label="Preview Send proposal"');
  });

  it('identifies the source sender and conversation on approval evidence', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-sender',
            source: 'background',
            status: 'pending',
            title: 'PRH company registration',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-07-23T10:00:00.000Z',
            evidence: [
              {
                rawEventId: EVENT_ID,
                quote: '@taylo0 lupaan hoitaa PRH-rekisteröinnin.',
                occurredAt: '2026-07-23T10:00:00.000Z',
                source: 'telegram',
                senderName: 'Casey',
                senderHandle: '@cameron',
                senderTimelineName: 'Cameron',
                conversationName: 'Founders',
              },
            ],
            items: [
              {
                id: 'item-sender',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Submit company registration to PRH',
                description: null,
                proposedPayload: { ownerName: 'Casey' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Evidence from Cameron (Casey, @cameron) in Founders on Telegram');
  });

  it('renders exact evidence beneath each change and blocks stale evidence acceptance', () => {
    const evidence = {
      rawEventId: EVENT_ID,
      quote: 'Owner committed to send the Acme proposal.',
      occurredAt: '2026-07-23T10:00:00.000Z',
      source: 'ingest_webhook',
      senderName: 'Owner',
      senderHandle: null,
      senderTimelineName: 'Owner',
      conversationName: 'Acme delivery',
    };
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-item-evidence',
            source: 'background',
            status: 'pending',
            title: 'Acme follow-up',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-07-23T10:00:00.000Z',
            evidence: [evidence],
            items: [
              {
                id: 'item-current-evidence',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send the Acme proposal',
                description: null,
                proposedPayload: { canonicalName: 'Send the Acme proposal' },
                failureReason: null,
                evidence: [evidence],
                evidenceStatus: 'current',
              },
              {
                id: 'item-stale-evidence',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Book the Acme review',
                description: null,
                proposedPayload: { canonicalName: 'Book the Acme review' },
                failureReason: null,
                evidence: [],
                evidenceStatus: 'stale',
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Why · 1 source');
    expect(html).toContain('Owner committed to send the Acme proposal.');
    expect(html).toContain('Source evidence changed. Acceptance is blocked.');
  });

  it('groups item citations by normalized evidence surface', () => {
    const evidence = [
      {
        rawEventId: EVENT_ID,
        quote: 'The delivery date is August 12.',
        occurredAt: '2026-07-23T10:00:00.000Z',
        source: 'ingest_webhook',
        metadata: { evidence_surface: 'Acme delivery' },
      },
      {
        rawEventId: '77777777-7777-4777-8777-777777777778',
        quote: 'The owner confirmed the delivery date.',
        occurredAt: '2026-07-23T10:05:00.000Z',
        source: 'ingest_webhook',
        metadata: { evidence_surface: 'Acme delivery' },
      },
    ];
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-grouped-evidence',
            source: 'background',
            status: 'pending',
            title: 'Acme delivery',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-07-23T10:00:00.000Z',
            evidence,
            items: [
              {
                id: 'item-grouped-evidence',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Confirm Acme delivery',
                description: null,
                proposedPayload: { canonicalName: 'Confirm Acme delivery' },
                failureReason: null,
                evidence,
                evidenceStatus: 'current',
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Why · 1 source');
    expect(html).toContain('Acme delivery · 2 citations');
  });

  it('does not expose processing record identifiers on the approval queue', () => {
    const firstClusterId = '22222222-2222-4222-8222-222222222222';
    const secondClusterId = '33333333-3333-4333-8333-333333333333';
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-multi-cluster',
            source: 'background',
            status: 'pending',
            title: 'Update two customer records',
            summary: null,
            reason: null,
            confidence: 'medium',
            metadata: { reconciliation_cluster_ids: [firstClusterId, secondClusterId] },
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-first-cluster',
                status: 'pending',
                operation: 'update',
                targetKind: 'object',
                targetId: '44444444-4444-4444-8444-444444444444',
                title: 'Update Acme',
                description: null,
                proposedPayload: { stage: 'contract_review' },
                metadata: { reconciliation_cluster_id: firstClusterId },
                failureReason: null,
              },
              {
                id: 'item-second-cluster',
                status: 'pending',
                operation: 'update',
                targetKind: 'object',
                targetId: '55555555-5555-4555-8555-555555555555',
                title: 'Update Beta',
                description: null,
                proposedPayload: { stage: 'discovery' },
                metadata: { reconciliation_cluster_id: secondClusterId },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Update Acme');
    expect(html).toContain('Update Beta');
    expect(html).not.toContain('Technical details');
    expect(html).not.toContain('Open processing record');
    expect(html).not.toContain(firstClusterId);
    expect(html).not.toContain(secondClusterId);
  });

  it('preserves literal payload values and exposes every meaningful proposed change', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'America/Los_Angeles',
        suggestions: [
          {
            id: 'bundle-literal-values',
            source: 'chat',
            status: 'pending',
            title: 'Remember customer details',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-identity',
                status: 'pending',
                operation: 'create',
                targetKind: 'identity_facet',
                targetId: null,
                title: 'Add GitHub identity',
                description: null,
                proposedPayload: {
                  entityId: '33333333-3333-4333-8333-333333333333',
                  kind: 'github',
                  value: 'john-doe_work@example.com',
                },
                failureReason: null,
              },
              {
                id: 'item-object',
                status: 'pending',
                operation: 'create',
                targetKind: 'object',
                targetId: null,
                title: 'Acme renewal',
                description: null,
                proposedPayload: {
                  type: 'project',
                  canonicalName: 'Acme renewal',
                  aliases: ['ACME-v2'],
                  status: 'active',
                  stage: 'contract_review',
                  priority: 1,
                  ownerName: 'Jane-Doe',
                  assigneeName: 'Sam_Taylor',
                  dueAt: '2026-07-19T00:00:00.000Z',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('john-doe_work@example.com');
    expect(html).not.toContain('John doe work@example.com');
    expect(html).toContain('Also known as ACME-v2');
    expect(html).not.toContain('Name Acme renewal');
    expect(html).not.toContain('Show all 8 changes');
    expect(html).toContain('aria-label="Preview Acme renewal"');
    expect(html).toContain('Active');
    expect(html).toContain('Project');
  });

  it('shows the named audience for specific-user visibility changes', () => {
    const firstUserId = '33333333-3333-4333-8333-333333333333';
    const secondUserId = '44444444-4444-4444-8444-444444444444';
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'UTC',
        suggestions: [
          {
            id: 'bundle-specific-audience',
            source: 'background',
            status: 'pending',
            title: 'Share the calendar review',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-specific-audience',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Private review',
                description: null,
                proposedPayload: {
                  title: 'Private review',
                  startAt: '2026-06-17T11:00:00.000Z',
                  endAt: '2026-06-17T12:00:00.000Z',
                  timezone: 'UTC',
                  visibility: 'specific_users',
                  visibilityUserIds: [firstUserId, secondUserId],
                  visibilityUserNames: ['Owner', 'Reviewer'],
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('People with access');
    expect(html).toContain('Owner, Reviewer');
    expect(html).not.toContain(firstUserId);
    expect(html).not.toContain(secondUserId);
  });

  it('does not clamp short fields when there is no disclosure', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-medium-fields',
            source: 'chat',
            status: 'pending',
            title: 'Update customer details',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-medium-fields',
                status: 'pending',
                operation: 'update',
                targetKind: 'object',
                targetId: '55555555-5555-4555-8555-555555555555',
                title: 'Update customer details',
                description: null,
                proposedPayload: {
                  description:
                    'A concise account summary that still needs more than one visual line.',
                  notes: 'Keep the procurement owner informed before changing the delivery plan.',
                  nextStep:
                    'Schedule a review with finance and confirm the revised commercial terms.',
                  stage: 'contract_review',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).not.toContain('line-clamp-2');
    expect(html).not.toContain('Show full change');
    expect(html).toContain('confirm the revised commercial terms');
  });

  it('shows a proposed object rename when the item title is generic', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-rename',
            source: 'chat',
            status: 'pending',
            title: 'Update customer memory',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-rename',
                status: 'pending',
                operation: 'update',
                targetKind: 'object',
                targetId: '44444444-4444-4444-8444-444444444444',
                title: 'Update object memory',
                description: null,
                proposedPayload: { canonicalName: 'Acme Renewal 2027' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Name Acme Renewal 2027');
  });

  it('formats board item updates using the field being changed', () => {
    const responsibleUserId = '55555555-5555-4555-8555-555555555555';
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'America/Los_Angeles',
        suggestions: [
          {
            id: 'bundle-board-updates',
            source: 'chat',
            status: 'pending',
            title: 'Update the launch board',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-board-due-date',
                status: 'pending',
                operation: 'update',
                targetKind: 'board_item_update',
                targetId: '66666666-6666-4666-8666-666666666666',
                title: 'Set launch review due date',
                description: null,
                proposedPayload: {
                  boardItemId: '66666666-6666-4666-8666-666666666666',
                  field: 'dueAt',
                  newValue: '2026-07-19T00:00:00.000Z',
                },
                failureReason: null,
              },
              {
                id: 'item-board-responsible',
                status: 'pending',
                operation: 'update',
                targetKind: 'board_item_update',
                targetId: '77777777-7777-4777-8777-777777777777',
                title: 'Assign launch review',
                description: null,
                proposedPayload: {
                  boardItemId: '77777777-7777-4777-8777-777777777777',
                  field: 'responsibleUserId',
                  newValue: responsibleUserId,
                  responsibleName: 'Reviewer',
                },
                failureReason: null,
              },
              {
                id: 'item-board-lane',
                status: 'pending',
                operation: 'update',
                targetKind: 'board_item_update',
                targetId: '88888888-8888-4888-8888-888888888888',
                title: 'Move launch review',
                description: null,
                proposedPayload: {
                  boardItemId: '88888888-8888-4888-8888-888888888888',
                  field: 'laneId',
                  newValue: '99999999-9999-4999-8999-999999999999',
                  laneName: 'Blocked',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Overdue · Jul 19, 2026');
    expect(html).not.toContain('2026-07-19T00:00:00.000Z');
    expect(html).toContain('Responsible Reviewer');
    expect(html).not.toContain(responsibleUserId);
    expect(html).toContain('Lane Blocked');
    expect(html).not.toContain('Selected lane');
    expect(html).not.toContain('Field Due at');
  });

  it('shows board membership destinations without exposing their ids', () => {
    const boardId = '66666666-6666-4666-8666-666666666666';
    const entityId = '77777777-7777-4777-8777-777777777777';
    const laneId = '88888888-8888-4888-8888-888888888888';
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-board-membership',
            source: 'background',
            status: 'pending',
            title: 'Update the pilot board',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-board-membership',
                status: 'pending',
                operation: 'create',
                targetKind: 'board_membership',
                targetId: null,
                title: 'Add customer to board',
                description: null,
                proposedPayload: {
                  boardId,
                  boardName: 'Pilot pipeline',
                  entityId,
                  entityName: 'Digital Audit Company',
                  laneId,
                  laneName: 'Discovery',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Board Pilot pipeline');
    expect(html).toContain('Item Digital Audit Company');
    expect(html).toContain('Lane Discovery');
    expect(html).not.toContain(boardId);
    expect(html).not.toContain(entityId);
    expect(html).not.toContain(laneId);
  });

  it('does not roll an invalid task date into a different calendar date', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-invalid-date',
            source: 'chat',
            status: 'pending',
            title: 'Create task with invalid date',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-invalid-date',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Invalid date task',
                description: null,
                proposedPayload: {
                  canonicalName: 'Invalid date task',
                  dueAt: '2026-02-30',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Due 2026-02-30');
    expect(html).not.toContain('Mar 2, 2026');
  });

  it('shows values that an update will clear', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-clear-values',
            source: 'chat',
            status: 'pending',
            title: 'Clear stale task details',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-clear-values',
                status: 'pending',
                operation: 'update',
                targetKind: 'task',
                targetId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                title: 'Clear stale task details',
                description: null,
                proposedPayload: {
                  dueAt: null,
                  stage: null,
                  ownerUserId: null,
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('No due date');
    expect(html).toContain('Stage None');
    expect(html).toContain('Owner Unassigned');
  });

  it('keeps the rationale available when a bundle has no evidence rows', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-reason-only',
            source: 'chat',
            status: 'pending',
            title: 'Update customer memory',
            summary: null,
            reason: 'The customer explicitly confirmed the renewal stage.',
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-reason-only',
                status: 'pending',
                operation: 'update',
                targetKind: 'object',
                targetId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
                title: 'Update renewal stage',
                description: null,
                proposedPayload: { stage: 'contract_review' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Why this was suggested');
    expect(html).toContain('The customer explicitly confirmed the renewal stage.');
  });

  it('renders missing-person relationship bundles with readable endpoints', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Remember Riley Example and NVP',
            summary: 'This person appears connected to the object in source-backed evidence.',
            reason: 'An extracted fact connects this person to the object.',
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [
              {
                rawEventId: EVENT_ID,
                quote: 'Riley Example from NVP discussed the pilot scope.',
                occurredAt: '2026-06-01T10:00:00.000Z',
                source: 'web',
              },
            ],
            items: [
              {
                id: 'item-person',
                status: 'pending',
                operation: 'create',
                targetKind: 'object',
                targetId: null,
                title: 'Riley Example',
                description: 'An extracted fact connects this person to the object.',
                proposedPayload: {
                  type: 'person',
                  canonicalName: 'Riley Example',
                  localRef: 'riley-example',
                },
                failureReason: null,
              },
              {
                id: 'item-relationship',
                status: 'pending',
                operation: 'create',
                targetKind: 'object_relationship',
                targetId: null,
                title: 'Relate Riley Example and NVP',
                description: 'An extracted fact connects this person to the object.',
                proposedPayload: {
                  fromRef: 'riley-example',
                  toEntityId: '44444444-4444-4444-8444-444444444444',
                  fromName: 'Riley Example',
                  toName: 'NVP',
                  kind: 'related',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('create person');
    expect(html).toContain('<span>Riley Example</span>');
    expect(html).toContain('<span>NVP</span>');
    expect(html).toContain('related');
    expect(html).toContain('Requires the referenced record in this group.');
    expect(html).toContain('Riley Example from NVP discussed the pilot scope.');
  });

  it('opens evidence references with the full timeline event id', async () => {
    const fetchMock = vi.fn((_input: RequestInfo | URL, _init?: RequestInit) =>
      Promise.resolve(
        Response.json({
          preview: {
            ref: { kind: 'timeline_event', id: EVENT_ID },
            title: 'Timeline Event',
            subtitle: 'slack · Jun 1, 2026',
            body: 'I will send the proposal',
            href: `/app/timeline?event=${EVENT_ID}#ev-${EVENT_ID}`,
          },
        }),
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: 'A commitment was found.',
            reason: 'Timeline source evidence',
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [
              {
                rawEventId: EVENT_ID,
                quote: 'I will send the proposal',
                occurredAt: '2026-06-01T10:00:00.000Z',
                source: 'slack',
              },
            ],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: 'Send Acme the proposal.',
                proposedPayload: { canonicalName: 'Send proposal' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    await userEvent.click(screen.getByText('Why this was suggested · 1 source'));
    await userEvent.click(screen.getByRole('button', { name: /Evidence from Slack/ }));

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalled();
    });
    const call = fetchMock.mock.calls[0];
    if (!call) throw new Error('expected evidence preview request');
    const [url, init] = call;
    if (!init) throw new Error('expected evidence preview request options');
    if (typeof init.body !== 'string') throw new Error('expected string request body');
    expect(url).toBe('/api/artifacts/preview');
    expect(JSON.parse(init.body)).toEqual({
      ref: { kind: 'timeline_event', id: EVENT_ID },
      region: { locale: 'en-US', timezone: 'Europe/Helsinki' },
    });
    const fullPage = await screen.findByRole('link', { name: /Open on Timeline/ });
    expect(fullPage.getAttribute('href')).toBe(`/app/timeline?event=${EVENT_ID}#ev-${EVENT_ID}`);
  });

  it('opens a view-only preview of the proposed record', async () => {
    const user = userEvent.setup();
    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-edit',
            source: 'background',
            status: 'pending',
            title: 'Prepare Clover wireframes',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [
              {
                rawEventId: '11111111-1111-4111-8111-111111111111',
                quote: 'Telegram correction: Friday, not Thursday.',
                occurredAt: '2026-06-01T10:00:00Z',
                source: 'telegram',
              },
            ],
            items: [
              {
                id: 'item-edit',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Prepare homepage wireframes',
                description: null,
                proposedPayload: {
                  canonicalName: 'Prepare homepage wireframes',
                  taskCategory: 'design',
                  taskCategoryMode: 'automatic',
                  projectName: 'Clover website redesign',
                  createProjectName: 'Clover website redesign',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(screen.getByText('Clover website redesign')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Preview Prepare homepage wireframes' }));
    expect(await screen.findByText(/Proposed record/)).toBeTruthy();
    expect(
      within(screen.getByRole('dialog')).getByText('Telegram correction: Friday, not Thursday.'),
    ).toBeTruthy();
    expect(screen.getAllByText('Design').length).toBeGreaterThan(0);
    expect(screen.queryByRole('combobox', { name: /Category for/ })).toBeNull();
  });

  it('can hide bulk accept while keeping bulk reject for filtered approval surfaces', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        allowBulkAccept: false,
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: null,
                proposedPayload: { canonicalName: 'Send proposal' },
                failureReason: null,
              },
              {
                id: 'item-2',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Book review',
                description: null,
                proposedPayload: { canonicalName: 'Book review' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).not.toContain('Accept all visible');
    expect(html).not.toContain('Reject all visible');
    expect(html).toContain('Select Send proposal');
    expect(html).toContain('Select Book review');
  });

  it('can hide page-level reject all when bulk reject is disabled', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        allowBulkReject: false,
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: null,
                proposedPayload: { canonicalName: 'Send proposal' },
                failureReason: null,
              },
              {
                id: 'item-2',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Book review',
                description: null,
                proposedPayload: { canonicalName: 'Book review' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).not.toContain('Reject all visible');
    expect(html).not.toContain('Accept all visible');
    expect(html).toContain('Select Send proposal');
  });

  it('renders a page-level accept all for multiple visible actionable bundles', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: null,
                proposedPayload: { canonicalName: 'Send proposal' },
                failureReason: null,
              },
            ],
          },
          {
            id: 'bundle-2',
            source: 'background',
            status: 'pending',
            title: 'Book review',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:05:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-2',
                status: 'failed',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Proposal meeting',
                description: null,
                proposedPayload: { title: 'Proposal meeting' },
                failureReason: 'Calendar conflict',
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Select Send proposal');
    expect(html).toContain('Send proposal');
    expect(html).toContain('Proposal meeting');
    expect(html).toContain('needs you');
    expect(html).toContain('Select all visible proposals');
    expect(html).not.toContain('Accept all visible');
    expect(html).not.toContain('border-x border-border');
  });

  it('accepts every visible actionable proposal after select all', async () => {
    const user = userEvent.setup();

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: null,
                proposedPayload: { canonicalName: 'Send proposal' },
                failureReason: null,
              },
            ],
          },
          {
            id: 'bundle-2',
            source: 'background',
            status: 'pending',
            title: 'Book review',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:05:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-2',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Proposal meeting',
                description: null,
                proposedPayload: { title: 'Proposal meeting' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(screen.queryByRole('button', { name: /^Accept$/ })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Select all visible proposals' }));
    expect(screen.getByLabelText('2 proposals selected')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Accept$/ }));

    expect(fakes.acceptVisibleSuggestionsAction).toHaveBeenCalledWith({
      suggestions: [
        { suggestionId: 'bundle-1', itemIds: ['item-1'] },
        { suggestionId: 'bundle-2', itemIds: ['item-2'] },
      ],
    });
  });

  it('selects one bundle from the group header without per-row clicks', async () => {
    const user = userEvent.setup();

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-acme',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: null,
                proposedPayload: { canonicalName: 'Send proposal' },
                failureReason: null,
              },
              {
                id: 'item-2',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Book review',
                description: null,
                proposedPayload: { canonicalName: 'Book review' },
                failureReason: null,
              },
            ],
          },
          {
            id: 'bundle-other',
            source: 'background',
            status: 'pending',
            title: 'Other follow-up',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:05:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-3',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Write recap',
                description: null,
                proposedPayload: { canonicalName: 'Write recap' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    await user.click(
      screen.getByRole('checkbox', { name: 'Select all Follow up with Acme proposals' }),
    );
    expect(screen.getByLabelText('2 proposals selected')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Accept$/ }));

    expect(fakes.acceptVisibleSuggestionsAction).toHaveBeenCalledWith({
      suggestions: [
        {
          suggestionId: 'bundle-acme',
          itemIds: ['item-1', 'item-2'],
        },
      ],
    });
  });

  it('clears the loaded queue selection from the select-all checkbox', async () => {
    const user = userEvent.setup();

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Follow up with Acme',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send proposal',
                description: null,
                proposedPayload: { canonicalName: 'Send proposal' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    const selectAll = screen.getByRole('checkbox', { name: 'Select all visible proposals' });
    await user.click(selectAll);
    expect(screen.getByLabelText('1 proposal selected')).toBeTruthy();
    await user.click(selectAll);
    expect(screen.queryByLabelText('1 proposal selected')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Accept$/ })).toBeNull();
  });

  it('renders calendar-specific approval summaries and resolution hints', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-calendar',
            source: 'background',
            status: 'pending',
            title: 'Calendar cleanup',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-duplicate',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Nexia planning',
                description: null,
                proposedPayload: {
                  title: 'Nexia planning',
                  startAt: '2026-06-17T11:00:00.000Z',
                  endAt: '2026-06-17T12:00:00.000Z',
                  allDay: false,
                },
                calendarResolutionHint: {
                  kind: 'exact_duplicate_reuse',
                  event: {
                    id: '11111111-1111-4111-8111-111111111111',
                    title: 'Nexia planning',
                    description: null,
                    startAt: '2026-06-17T11:00:00.000Z',
                    endAt: '2026-06-17T12:00:00.000Z',
                    timezone: 'Europe/Helsinki',
                    allDay: false,
                    location: null,
                    showAs: 'busy',
                    visibility: 'team',
                    rrule: null,
                  },
                },
                failureReason: null,
              },
              {
                id: 'item-confirm',
                status: 'pending',
                operation: 'update',
                targetKind: 'calendar_event',
                targetId: '22222222-2222-4222-8222-222222222222',
                title: 'Confirm Acme slot',
                description: null,
                proposedPayload: {
                  proposalGroupId: 'acme-slots',
                  proposalRole: 'selected_slot',
                  proposalStatus: 'confirmed',
                  showAs: 'busy',
                },
                calendarResolutionHint: { kind: 'missing_target' },
                failureReason: null,
              },
              {
                id: 'item-target-move',
                status: 'pending',
                operation: 'update',
                targetKind: 'calendar_event',
                targetId: '33333333-3333-4333-8333-333333333333',
                title: 'Move Acme slot',
                description: null,
                proposedPayload: {
                  startAt: '2026-06-18T11:00:00.000Z',
                  endAt: '2026-06-18T12:00:00.000Z',
                  allDay: false,
                },
                calendarResolutionHint: {
                  kind: 'target_event',
                  event: {
                    id: '33333333-3333-4333-8333-333333333333',
                    title: 'Acme planning',
                    description: null,
                    startAt: '2026-06-17T11:00:00.000Z',
                    endAt: '2026-06-17T12:00:00.000Z',
                    timezone: 'Europe/Helsinki',
                    allDay: false,
                    location: null,
                    showAs: 'busy',
                    visibility: 'team',
                    rrule: null,
                  },
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Accept will reuse it instead of creating a duplicate');
    expect(html).toContain('The target event is no longer available.');
    expect(html).toContain('Proposed:');
  });

  it('shows the proposed schedule for calendar match warnings', () => {
    const matchingEvent = {
      id: '11111111-1111-4111-8111-111111111111',
      title: 'Acme planning',
      description: null,
      startAt: '2026-06-17T11:00:00.000Z',
      endAt: '2026-06-17T12:00:00.000Z',
      timezone: 'UTC',
      allDay: false,
      location: null,
      showAs: 'busy',
      visibility: 'team',
      rrule: null,
    };
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'UTC',
        suggestions: [
          {
            id: 'bundle-calendar-warnings',
            source: 'background',
            status: 'pending',
            title: 'Calendar warnings',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-semantic-warning',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Acme planning',
                description: null,
                proposedPayload: {
                  title: 'Acme planning',
                  startAt: '2026-06-20T11:00:00.000Z',
                  endAt: '2026-06-20T12:00:00.000Z',
                  timezone: 'UTC',
                  allDay: false,
                },
                calendarResolutionHint: {
                  kind: 'semantic_update_candidate',
                  event: matchingEvent,
                },
                failureReason: null,
              },
              {
                id: 'item-ambiguous-warning',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Acme review',
                description: null,
                proposedPayload: {
                  title: 'Acme review',
                  startAt: '2026-06-21T13:00:00.000Z',
                  endAt: '2026-06-21T14:00:00.000Z',
                  timezone: 'UTC',
                  allDay: false,
                },
                calendarResolutionHint: {
                  kind: 'ambiguous_match',
                  events: [
                    matchingEvent,
                    { ...matchingEvent, id: '22222222-2222-4222-8222-222222222222' },
                  ],
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html.match(/Proposed:/g)).toHaveLength(2);
    expect(html).toContain(
      new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(new Date('2026-06-20T11:00:00.000Z')),
    );
    expect(html).toContain(
      new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(new Date('2026-06-21T13:00:00.000Z')),
    );
    expect(html).not.toContain('2026-06-20T11:00:00.000Z');
  });

  it('does not repeat raw date fields for all-day calendar proposals', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'UTC',
        suggestions: [
          {
            id: 'bundle-all-day',
            source: 'background',
            status: 'pending',
            title: 'All-day calendar proposal',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-all-day',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'All-day review',
                description: null,
                proposedPayload: {
                  title: 'All-day review',
                  startAt: '2026-06-21T00:00:00.000Z',
                  endAt: '2026-06-22T00:00:00.000Z',
                  startDate: '2026-06-21',
                  endDate: '2026-06-22',
                  timezone: 'UTC',
                  allDay: true,
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Scheduled for Jun 21, 2026');
    expect(html).not.toContain('Start date');
    expect(html).not.toContain('End date');
    expect(html).not.toContain('2026-06-21T00:00:00.000Z');
  });

  it('renders all-day calendar proposal ranges as date-only labels in the event timezone', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'America/New_York',
        suggestions: [
          {
            id: 'bundle-calendar',
            source: 'background',
            status: 'pending',
            title: 'Calendar cleanup',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-all-day',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Nexia offsite',
                description: null,
                proposedPayload: {
                  title: 'Nexia offsite',
                  startAt: '2026-06-16T21:00:00.000Z',
                  endAt: '2026-06-17T21:00:00.000Z',
                  timezone: 'Europe/Helsinki',
                  allDay: true,
                },
                calendarResolutionHint: { kind: 'new_event' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Scheduled for Jun 17, 2026.');
    expect(html).not.toContain('5:00 PM');
    expect(html).not.toContain('12:00 AM');
  });

  it('shows calendar field changes in addition to the proposed range', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'Europe/Helsinki',
        suggestions: [
          {
            id: 'bundle-calendar-update',
            source: 'background',
            status: 'pending',
            title: 'Calendar cleanup',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-calendar-update',
                status: 'pending',
                operation: 'update',
                targetKind: 'calendar_event',
                targetId: '33333333-3333-4333-8333-333333333333',
                title: 'Move Acme planning',
                description: null,
                proposedPayload: {
                  startAt: '2026-06-18T11:00:00.000Z',
                  endAt: '2026-06-18T12:00:00.000Z',
                  allDay: false,
                  description: null,
                  location: null,
                  reminderMinutes: null,
                  showAs: 'free',
                },
                calendarResolutionHint: { kind: 'new_event' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Scheduled for');
    expect(html).toContain('Location None');
    expect(html).toContain('Reminder None');
    expect(html).toContain('Show as Free');
    expect(html).toContain('aria-label="Preview Move Acme planning"');
    expect(html).not.toContain('Start at');
    expect(html).not.toContain('End at');
  });

  it('formats single-boundary calendar updates without exposing ISO timestamps', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'UTC',
        suggestions: [
          {
            id: 'bundle-calendar-boundaries',
            source: 'background',
            status: 'pending',
            title: 'Calendar time corrections',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-calendar-start',
                status: 'pending',
                operation: 'update',
                targetKind: 'calendar_event',
                targetId: '33333333-3333-4333-8333-333333333333',
                title: 'Move the start',
                description: null,
                proposedPayload: { startAt: '2026-06-18T11:00:00.000Z' },
                failureReason: null,
              },
              {
                id: 'item-calendar-end',
                status: 'pending',
                operation: 'update',
                targetKind: 'calendar_event',
                targetId: '44444444-4444-4444-8444-444444444444',
                title: 'Move the end',
                description: null,
                proposedPayload: { endAt: '2026-06-18T12:00:00.000Z' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain(
      'Starts ' +
        new Intl.DateTimeFormat('en-US', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'UTC',
        }).format(new Date('2026-06-18T11:00:00.000Z')),
    );
    expect(html).toContain(
      'Ends ' +
        new Intl.DateTimeFormat('en-US', {
          dateStyle: 'medium',
          timeStyle: 'short',
          timeZone: 'UTC',
        }).format(new Date('2026-06-18T12:00:00.000Z')),
    );
    expect(html).not.toContain('2026-06-18T11:00:00.000Z');
    expect(html).not.toContain('2026-06-18T12:00:00.000Z');
  });

  it('shows workspace records linked by a calendar proposal', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        timezone: 'UTC',
        suggestions: [
          {
            id: 'bundle-calendar-links',
            source: 'background',
            status: 'pending',
            title: 'Create customer review',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-calendar-links',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Customer review',
                description: null,
                proposedPayload: {
                  title: 'Customer review',
                  startAt: '2026-06-18T11:00:00.000Z',
                  endAt: '2026-06-18T12:00:00.000Z',
                  timezone: 'UTC',
                  visibility: 'team',
                  linkedEntityIds: [
                    '11111111-1111-4111-8111-111111111111',
                    '22222222-2222-4222-8222-222222222222',
                  ],
                  linkedEntityNames: ['Acme Corporation', 'Renewal project'],
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Linked records Acme Corporation, Renewal project');
    expect(html).not.toContain('11111111-1111-4111-8111-111111111111');
    expect(html).not.toContain('22222222-2222-4222-8222-222222222222');
  });

  it('does not show sibling cancellation copy for calendar proposal creates', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-calendar',
            source: 'background',
            status: 'pending',
            title: 'Create Acme slot holds',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-slot',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Proposed Acme meeting',
                description: null,
                proposedPayload: {
                  title: 'Proposed Acme meeting',
                  startAt: '2026-06-19T11:00:00.000Z',
                  endAt: '2026-06-19T11:30:00.000Z',
                  timezone: 'UTC',
                  visibility: 'team',
                  showAs: 'tentative',
                  proposalGroupId: 'acme-slots',
                  proposalStatus: 'tentative',
                  proposalRole: 'slot',
                },
                calendarResolutionHint: { kind: 'new_event' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('create calendar event');
    expect(html).not.toContain('Accepting one slot can cancel sibling tentative slots');
  });

  it('does not render page-level accept all for merge-only visible bundles', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Merge duplicate objects',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'merge',
                targetKind: 'object_merge',
                targetId: null,
                title: 'Merge Acme duplicates',
                description: null,
                proposedPayload: {
                  objectIds: [
                    '11111111-1111-4111-8111-111111111111',
                    '22222222-2222-4222-8222-222222222222',
                  ],
                  survivorId: '11111111-1111-4111-8111-111111111111',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).not.toContain('Accept all visible');
    expect(html).toContain('Review merge');
  });

  it('labels mixed bulk accept as a partial visible action when merge rows need review', async () => {
    const user = userEvent.setup();

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-actions',
            source: 'background',
            status: 'pending',
            title: 'Customer actions',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-task',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send renewal packet',
                description: null,
                proposedPayload: { canonicalName: 'Send renewal packet' },
                failureReason: null,
              },
              {
                id: 'item-calendar',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Book renewal call',
                description: null,
                proposedPayload: { title: 'Book renewal call' },
                failureReason: null,
              },
            ],
          },
          {
            id: 'bundle-merge',
            source: 'background',
            status: 'pending',
            title: 'Merge duplicate Acme objects',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:05:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-merge',
                status: 'pending',
                operation: 'merge',
                targetKind: 'object_merge',
                targetId: null,
                title: 'Merge Acme duplicates',
                description: null,
                proposedPayload: {
                  objectIds: [
                    '33333333-3333-4333-8333-333333333333',
                    '44444444-4444-4444-8444-444444444444',
                  ],
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(screen.queryByRole('button', { name: /^Accept$/ })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Select Send renewal packet' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Book renewal call' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Merge Acme duplicates' }));
    await user.click(screen.getByRole('button', { name: /^Accept$/ }));

    expect(fakes.acceptVisibleSuggestionsAction).toHaveBeenCalledTimes(1);
    expect(fakes.acceptVisibleSuggestionsAction).toHaveBeenCalledWith({
      suggestions: [
        {
          suggestionId: 'bundle-actions',
          itemIds: ['item-task', 'item-calendar'],
        },
      ],
    });
  });

  it('labels bulk accept with the eligible count when a stale non-merge row is visible', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-actions',
            source: 'background',
            status: 'pending',
            title: 'Customer actions',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-task-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send renewal packet',
                description: null,
                proposedPayload: { canonicalName: 'Send renewal packet' },
                evidenceStatus: 'current',
                failureReason: null,
              },
              {
                id: 'item-task-2',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Prepare renewal summary',
                description: null,
                proposedPayload: { canonicalName: 'Prepare renewal summary' },
                evidenceStatus: 'current',
                failureReason: null,
              },
              {
                id: 'item-stale',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Use refreshed customer context',
                description: null,
                proposedPayload: { canonicalName: 'Use refreshed customer context' },
                evidenceStatus: 'stale',
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Select Send renewal packet');
    expect(html).not.toContain('Accept all visible');
  });

  it('restores failed bulk rows before refreshing their final server status', async () => {
    const user = userEvent.setup();
    fakes.acceptVisibleSuggestionsAction.mockResolvedValue({
      ok: true,
      accepted: 1,
      merged: 0,
      failedItemIds: ['item-calendar'],
    });

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-actions',
            source: 'background',
            status: 'pending',
            title: 'Customer actions',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-task',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send renewal packet',
                description: null,
                proposedPayload: { canonicalName: 'Send renewal packet' },
                failureReason: null,
              },
              {
                id: 'item-calendar',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Book renewal call',
                description: null,
                proposedPayload: { title: 'Book renewal call' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select Send renewal packet' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Book renewal call' }));
    await user.click(screen.getByRole('button', { name: /^Accept$/ }));

    await waitFor(() => {
      expect(screen.queryByText('Send renewal packet')).toBeNull();
      expect(screen.getByText('Book renewal call')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    });
    expect(fakes.refresh).toHaveBeenCalledTimes(1);
  });

  it('restores failed bundle rows before refreshing their final server status', async () => {
    const user = userEvent.setup();
    fakes.acceptVisibleSuggestionsAction.mockResolvedValue({
      ok: true,
      accepted: 1,
      merged: 0,
      failedItemIds: ['item-calendar'],
    });

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-actions',
            source: 'background',
            status: 'pending',
            title: 'Customer actions',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-task',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send renewal packet',
                description: null,
                proposedPayload: { canonicalName: 'Send renewal packet' },
                failureReason: null,
              },
              {
                id: 'item-calendar',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Book renewal call',
                description: null,
                proposedPayload: { title: 'Book renewal call' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select Send renewal packet' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Book renewal call' }));
    await user.click(screen.getByRole('button', { name: /^Accept$/ }));

    await waitFor(() => {
      expect(fakes.acceptVisibleSuggestionsAction).toHaveBeenCalledWith({
        suggestions: [
          {
            suggestionId: 'bundle-actions',
            itemIds: ['item-task', 'item-calendar'],
          },
        ],
      });
      expect(screen.queryByText('Send renewal packet')).toBeNull();
      expect(screen.getByText('Book renewal call')).toBeTruthy();
      expect(screen.queryByRole('alert')).toBeNull();
    });
    expect(fakes.refresh).toHaveBeenCalledTimes(1);
  });

  describe('proposals that need a decision', () => {
    type Suggestion = ComponentProps<typeof ApprovalsClient>['suggestions'][number];

    function taskProposal(
      id: string,
      proposedPayload: Record<string, unknown>,
      overrides: Partial<Suggestion['items'][number]> & { audienceKey?: string } = {},
    ): Suggestion {
      const { audienceKey = 'team', ...item } = overrides;
      return {
        id: `bundle-${id}`,
        source: 'chat',
        status: 'pending',
        title: 'Send the launch brief',
        summary: null,
        reason: null,
        confidence: 'high',
        createdAt: '2026-06-01T10:00:00.000Z',
        audienceKey,
        evidence: [],
        items: [
          {
            id,
            status: 'pending',
            operation: 'create',
            targetKind: 'task',
            targetId: null,
            title: 'Send the launch brief',
            description: null,
            proposedPayload: { canonicalName: 'Send the launch brief', ...proposedPayload },
            failureReason: null,
            createdAt: '2026-06-01T10:00:00.000Z',
            ...item,
          },
        ],
      };
    }

    const older = taskProposal('older', { priority: 1 });
    const newer = taskProposal('newer', { priority: 3 }, { createdAt: '2026-06-02T10:00:00.000Z' });

    it('shows versions of one task as one row and decides them together', async () => {
      const user = userEvent.setup();
      render(createElement(ApprovalsClient, { suggestions: [older, newer] }));

      const row = screen.getByRole('checkbox', { name: 'Select Send the launch brief' });
      expect(screen.getByText('2 versions · Priority: 3 / 1')).toBeTruthy();
      await user.click(row);
      await user.click(screen.getByRole('button', { name: /^Accept$/ }));

      await waitFor(() => {
        expect(fakes.acceptVisibleSuggestionsAction).toHaveBeenCalledWith({
          suggestions: [
            { suggestionId: 'bundle-newer', itemIds: ['newer'] },
            { suggestionId: 'bundle-older', itemIds: ['older'] },
          ],
        });
      });
    });

    it('accepts the version the reviewer chooses', async () => {
      const user = userEvent.setup();
      render(createElement(ApprovalsClient, { suggestions: [older, newer] }));

      await user.click(screen.getByRole('button', { name: 'Preview Send the launch brief' }));
      await user.click(await screen.findByRole('radio', { name: /Priority: 1/ }));
      const dialog = screen.getByRole('dialog');
      await user.click(within(dialog).getByRole('button', { name: 'Accept' }));

      expect(fakes.acceptSuggestionItemAction).toHaveBeenCalledWith({ itemId: 'older' });
    });

    it('brings every version back when accepting one fails', async () => {
      const user = userEvent.setup();
      fakes.acceptSuggestionItemAction.mockResolvedValue({
        error: 'Could not apply',
        failedItemIds: ['newer'],
      });
      render(createElement(ApprovalsClient, { suggestions: [older, newer] }));

      await user.click(screen.getByRole('button', { name: 'Accept Send the launch brief' }));

      await waitFor(() => {
        expect(fakes.refresh).toHaveBeenCalled();
      });
      expect(screen.getByText('2 versions · Priority: 3 / 1')).toBeTruthy();
    });

    it('keeps proposals with different readers on separate rows', () => {
      render(
        createElement(ApprovalsClient, {
          suggestions: [older, taskProposal('private', {}, { audienceKey: 'private' })],
        }),
      );

      expect(
        screen.getAllByRole('checkbox', { name: 'Select Send the launch brief' }),
      ).toHaveLength(2);
    });

    it('lets the reviewer choose a member for a name nobody has', async () => {
      const user = userEvent.setup();
      fakes.getApprovalTargetSnapshotAction.mockResolvedValue({
        ok: true,
        snapshot: { kind: 'none' },
        members: { 'member-1': 'River Moss' },
      });
      render(
        createElement(ApprovalsClient, {
          suggestions: [
            taskProposal(
              'unmatched',
              { assigneeName: 'Someone Else' },
              {
                status: 'failed',
                failureReason: 'assigneeName was not uniquely matched to an active team member',
              },
            ),
          ],
        }),
      );

      expect(screen.getByText(/Couldn’t match “Someone Else”/)).toBeTruthy();
      await user.click(screen.getByRole('button', { name: 'Preview Send the launch brief' }));
      await waitFor(() => {
        expect(screen.getByRole('option', { name: 'River Moss' })).toBeTruthy();
      });
      await user.selectOptions(screen.getByLabelText('Choose the assignee'), 'member-1');

      expect(fakes.setProposalMemberAction).toHaveBeenCalledWith({
        itemId: 'unmatched',
        field: 'assignee',
        userId: 'member-1',
      });
    });

    it('offers to update the task that already exists', async () => {
      const user = userEvent.setup();
      render(
        createElement(ApprovalsClient, {
          suggestions: [
            taskProposal(
              'existing',
              { priority: 1 },
              {
                status: 'failed',
                failureReason: 'A task with this name already exists with a different priority.',
                metadata: { apply_failure: { kind: 'existing_record', recordId: PARENT_ID } },
              },
            ),
          ],
        }),
      );

      await user.click(screen.getByRole('button', { name: 'Preview Send the launch brief' }));
      await user.click(await screen.findByRole('button', { name: 'Update existing task' }));

      expect(fakes.updateExistingTaskAction).toHaveBeenCalledWith({ itemId: 'existing' });
      expect(fakes.acceptSuggestionItemAction).not.toHaveBeenCalled();
    });
  });

  it('keeps a failed row visible when its retry fails on the Failed surface', async () => {
    const user = userEvent.setup();
    fakes.acceptSuggestionItemAction.mockResolvedValue({
      error: 'Calendar write failed again',
      failedItemIds: ['item-calendar'],
    });

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-actions',
            source: 'background',
            status: 'pending',
            title: 'Customer actions',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-calendar',
                status: 'failed',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Book renewal call',
                description: null,
                proposedPayload: { title: 'Book renewal call' },
                failureReason: 'Calendar write failed',
              },
            ],
          },
        ],
      }),
    );

    await user.click(screen.getByRole('button', { name: 'Accept Book renewal call' }));

    await waitFor(() => {
      expect(screen.getByText('Book renewal call')).toBeTruthy();
      expect(screen.getByText('Calendar write failed again')).toBeTruthy();
    });
    expect(fakes.refresh).toHaveBeenCalledTimes(1);
  });

  it('labels mixed bundle accept as partial when a merge row must be reviewed separately', () => {
    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Resolve Acme records',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-task',
                status: 'pending',
                operation: 'create',
                targetKind: 'task',
                targetId: null,
                title: 'Send renewal packet',
                description: null,
                proposedPayload: { canonicalName: 'Send renewal packet' },
                failureReason: null,
              },
              {
                id: 'item-calendar',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Book renewal call',
                description: null,
                proposedPayload: { title: 'Book renewal call' },
                failureReason: null,
              },
              {
                id: 'item-merge',
                status: 'pending',
                operation: 'merge',
                targetKind: 'object_merge',
                targetId: null,
                title: 'Merge Acme duplicates',
                description: null,
                proposedPayload: {
                  objectIds: [
                    '33333333-3333-4333-8333-333333333333',
                    '44444444-4444-4444-8444-444444444444',
                  ],
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(screen.getByRole('link', { name: /Review merge/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Accept all' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Accept$/ })).toBeNull();
  });

  it('renders page-level reject all for merge-only visible bundles', async () => {
    const user = userEvent.setup();

    render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Merge duplicate Acme objects',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: '11111111-1111-4111-8111-111111111111',
                status: 'pending',
                operation: 'merge',
                targetKind: 'object_merge',
                targetId: null,
                title: 'Merge Acme duplicates',
                description: null,
                proposedPayload: {
                  objectIds: [
                    '33333333-3333-4333-8333-333333333333',
                    '44444444-4444-4444-8444-444444444444',
                  ],
                },
                failureReason: null,
              },
            ],
          },
          {
            id: 'bundle-2',
            source: 'background',
            status: 'pending',
            title: 'Merge duplicate Globex objects',
            summary: null,
            reason: null,
            confidence: 'medium',
            createdAt: '2026-06-01T10:05:00.000Z',
            evidence: [],
            items: [
              {
                id: '22222222-2222-4222-8222-222222222222',
                status: 'failed',
                operation: 'merge',
                targetKind: 'object_merge',
                targetId: null,
                title: 'Merge Globex duplicates',
                description: null,
                proposedPayload: {
                  objectIds: [
                    '55555555-5555-4555-8555-555555555555',
                    '66666666-6666-4666-8666-666666666666',
                  ],
                },
                failureReason: 'Merge preview failed',
              },
            ],
          },
        ],
      }),
    );

    await user.click(screen.getByRole('checkbox', { name: 'Select all visible proposals' }));
    await user.click(screen.getByRole('button', { name: /^Reject$/ }));
    await user.selectOptions(screen.getByLabelText('Rejection reason (optional)'), 'duplicate');
    await user.click(screen.getByRole('button', { name: 'Reject 2 proposals' }));

    expect(fakes.rejectVisibleSuggestionsAction).toHaveBeenCalledWith({
      reason: 'duplicate',
      suggestions: [
        {
          suggestionId: 'bundle-1',
          itemIds: ['11111111-1111-4111-8111-111111111111'],
        },
        {
          suggestionId: 'bundle-2',
          itemIds: ['22222222-2222-4222-8222-222222222222'],
        },
      ],
    });
    expect(fakes.acceptVisibleSuggestionsAction).not.toHaveBeenCalled();
  });

  it('renders relationship bundle local refs as sibling object names', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Remember John and Acme',
            summary: null,
            reason: 'John was described as from Acme.',
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'object',
                targetId: null,
                title: 'John Doe',
                description: null,
                proposedPayload: {
                  type: 'person',
                  canonicalName: 'John Doe',
                  localRef: 'John-Doe',
                },
                failureReason: null,
              },
              {
                id: 'item-2',
                status: 'pending',
                operation: 'create',
                targetKind: 'object',
                targetId: null,
                title: 'Acme Corporation',
                description: null,
                proposedPayload: {
                  type: 'company',
                  canonicalName: 'Acme Corporation',
                  localRef: 'acme',
                },
                failureReason: null,
              },
              {
                id: 'item-3',
                status: 'pending',
                operation: 'create',
                targetKind: 'object_relationship',
                targetId: null,
                title: 'Relate John Doe and Acme Corporation',
                description: null,
                proposedPayload: {
                  fromRef: 'john-doe',
                  toRef: 'acme',
                  kind: 'related',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('<span>John Doe</span>');
    expect(html).toContain('<span>Acme Corporation</span>');
    expect(html).toContain('related');
    expect(html).toContain('create relationship');
    expect(html).not.toContain('fromRef');
    expect(html).not.toContain('localRef');
  });

  it('uses hydrated endpoint names for existing-object relationship summaries', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-existing-relationship',
            source: 'background',
            status: 'pending',
            title: 'Remember John Doe and Acme Corporation',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-existing-relationship',
                status: 'pending',
                operation: 'create',
                targetKind: 'object_relationship',
                targetId: null,
                title: 'Add relationship',
                description: null,
                proposedPayload: {
                  fromEntityId: '11111111-1111-4111-8111-111111111111',
                  toEntityId: '22222222-2222-4222-8222-222222222222',
                  fromDisplayName: 'Research and Development',
                  toDisplayName: 'Sales and Ops',
                  kind: 'related',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('<span>Research and Development</span>');
    expect(html).toContain('<span>Sales and Ops</span>');
    expect(html).toContain('related');
    expect(html).not.toContain('existing object ↔ existing object');
  });

  it('does not split unlabeled existing-object relationship summaries on title text', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-existing-relationship',
            source: 'background',
            status: 'pending',
            title: 'Remember Research and Development and Sales and Ops',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-existing-relationship',
                status: 'pending',
                operation: 'create',
                targetKind: 'object_relationship',
                targetId: null,
                title: 'Relate Research and Development and Sales and Ops',
                description: null,
                proposedPayload: {
                  fromEntityId: '11111111-1111-4111-8111-111111111111',
                  toEntityId: '22222222-2222-4222-8222-222222222222',
                  kind: 'related',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('Relate Research and Development and Sales and Ops');
    expect(html).not.toContain('Research ↔ Development and Sales and Ops');
  });

  it('retains the descriptive title after a referenced proposal leaves the bundle', () => {
    const html = renderToStaticMarkup(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-existing-relationship',
            source: 'background',
            status: 'pending',
            title: 'Remember Research and Development and Sales and Ops',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-existing-relationship',
                status: 'pending',
                operation: 'create',
                targetKind: 'object_relationship',
                targetId: null,
                title: 'Relate Research and Development and Sales and Ops',
                description: null,
                proposedPayload: {
                  fromRef: 'accepted-person',
                  toRef: 'pending-project',
                  kind: 'related',
                },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(html).toContain('>Relate Research and Development and Sales and Ops</div>');
    expect(html).not.toContain('<span>accepted-person</span>');
    expect(html).not.toContain('Research ↔ Development and Sales and Ops');
  });

  it('updates folded pending count after optimistic row removal', async () => {
    const user = userEvent.setup();

    const { getByRole, getByText } = render(
      createElement(ApprovalsClient, {
        folded: {
          title: 'Calendar approvals',
          summary: {
            singular: 'waiting',
            plural: 'waiting',
          },
          className: 'border-y border-border py-4',
        },
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Schedule follow-up',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Customer follow-up',
                description: null,
                proposedPayload: { title: 'Customer follow-up' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    expect(getByText('1 waiting')).toBeTruthy();

    await user.click(getByRole('button', { name: 'Accept Customer follow-up' }));

    await waitFor(() => {
      expect(getByText('0 waiting')).toBeTruthy();
    });
    expect(fakes.acceptSuggestionItemAction).toHaveBeenCalledWith({ itemId: 'item-1' });
    await act(async () => {
      await fakes.notifyAction.mock.results[0]?.value;
    });
    // The accept action revalidates, so a successful decision needs no second render.
    expect(fakes.refresh).not.toHaveBeenCalled();
  });

  it('keeps optimistic rows hidden across equivalent suggestion refreshes', async () => {
    const user = userEvent.setup();
    const suggestion = {
      id: 'bundle-1',
      source: 'background',
      status: 'pending',
      title: 'Schedule follow-up',
      summary: null,
      reason: null,
      confidence: 'high',
      createdAt: '2026-06-01T10:00:00.000Z',
      evidence: [],
      items: [
        {
          id: 'item-1',
          status: 'pending',
          operation: 'create',
          targetKind: 'calendar_event',
          targetId: null,
          title: 'Customer follow-up',
          description: null,
          proposedPayload: { title: 'Customer follow-up' },
          failureReason: null,
        },
      ],
    };

    const folded = {
      title: 'Calendar approvals',
      summary: {
        singular: 'waiting',
        plural: 'waiting',
      },
      className: 'border-y border-border py-4',
    };

    const { getByRole, getByText, rerender } = render(
      createElement(ApprovalsClient, {
        folded,
        suggestions: [suggestion],
      }),
    );

    await user.click(getByRole('button', { name: 'Accept Customer follow-up' }));
    await waitFor(() => {
      expect(getByText('0 waiting')).toBeTruthy();
    });

    rerender(
      createElement(ApprovalsClient, {
        folded,
        suggestions: [{ ...suggestion, items: [...suggestion.items] }],
      }),
    );

    await waitFor(() => {
      expect(getByText('0 waiting')).toBeTruthy();
    });
    expect(() => getByRole('button', { name: 'Accept Customer follow-up' })).toThrow();
  });

  it('restores optimistic hidden rows when refreshed suggestion item data changes', async () => {
    const user = userEvent.setup();
    const suggestion = {
      id: 'bundle-1',
      source: 'background',
      status: 'pending',
      title: 'Schedule follow-up',
      summary: null,
      reason: null,
      confidence: 'high',
      createdAt: '2026-06-01T10:00:00.000Z',
      evidence: [],
      items: [
        {
          id: 'item-1',
          status: 'pending',
          operation: 'create',
          targetKind: 'calendar_event',
          targetId: null,
          title: 'Customer follow-up',
          description: null,
          proposedPayload: { title: 'Customer follow-up' },
          failureReason: null,
        },
      ],
    };

    const folded = {
      title: 'Calendar approvals',
      summary: {
        singular: 'waiting',
        plural: 'waiting',
      },
      className: 'border-y border-border py-4',
    };

    const { getByRole, getByText, rerender } = render(
      createElement(ApprovalsClient, {
        folded,
        suggestions: [suggestion],
      }),
    );

    await user.click(getByRole('button', { name: 'Accept Customer follow-up' }));
    await waitFor(() => {
      expect(getByText('0 waiting')).toBeTruthy();
    });

    const originalItem = suggestion.items[0];
    if (!originalItem) throw new Error('Missing test suggestion item');

    rerender(
      createElement(ApprovalsClient, {
        folded,
        suggestions: [
          {
            ...suggestion,
            items: [{ ...originalItem, title: 'Updated customer follow-up' }],
          },
        ],
      }),
    );

    await waitFor(() => {
      expect(getByText('1 waiting')).toBeTruthy();
    });
    expect(getByRole('button', { name: 'Accept Updated customer follow-up' })).toBeTruthy();
  });

  it('shows an updating state when optimistic approval removes the last visible row', async () => {
    fakes.acceptSuggestionItemAction.mockReturnValue(new Promise(() => undefined));

    const { getByRole } = render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Schedule follow-up',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Customer follow-up',
                description: null,
                proposedPayload: { title: 'Customer follow-up' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    fireEvent.click(getByRole('button', { name: 'Accept Customer follow-up' }));

    await waitFor(() => {
      expect(getByRole('status').textContent).toContain('Updating approvals');
    });
    expect(fakes.acceptSuggestionItemAction).toHaveBeenCalledWith({ itemId: 'item-1' });
    expect(fakes.notifyAction).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'approval:item-1:accept',
        loading: 'Accepting proposal…',
        error: 'Couldn’t finish this action',
      }),
    );
    const options = fakes.notifyAction.mock.calls[0]?.[0] as unknown as {
      success: (result: { ok: true; merged?: number }) => string;
    };
    expect(options.success({ ok: true })).toBe('Accepted Customer follow-up');
    expect(options.success({ ok: true, merged: 1 })).toContain('nothing was duplicated');
  });

  it('restores failed optimistic actions with row-level retry feedback', async () => {
    const user = userEvent.setup();
    fakes.acceptSuggestionItemAction.mockResolvedValue({ error: 'Calendar write failed' });

    const { getByRole, getByText } = render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Schedule follow-up',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Customer follow-up',
                description: null,
                proposedPayload: { title: 'Customer follow-up' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    await user.click(getByRole('button', { name: 'Accept Customer follow-up' }));

    await waitFor(() => {
      expect(getByText('Customer follow-up')).toBeTruthy();
      expect(getByText('Calendar write failed')).toBeTruthy();
      expect(getByText(/Calendar proposal is missing a start or end time/)).toBeTruthy();
    });
  });

  it('guards per-item actions against same-tick duplicate clicks', () => {
    fakes.acceptSuggestionItemAction.mockReturnValue(new Promise(() => undefined));

    const { getByRole } = render(
      createElement(ApprovalsClient, {
        suggestions: [
          {
            id: 'bundle-1',
            source: 'background',
            status: 'pending',
            title: 'Schedule follow-up',
            summary: null,
            reason: null,
            confidence: 'high',
            createdAt: '2026-06-01T10:00:00.000Z',
            evidence: [],
            items: [
              {
                id: 'item-1',
                status: 'pending',
                operation: 'create',
                targetKind: 'calendar_event',
                targetId: null,
                title: 'Customer follow-up',
                description: null,
                proposedPayload: { title: 'Customer follow-up' },
                failureReason: null,
              },
            ],
          },
        ],
      }),
    );

    const accept = getByRole('button', { name: 'Accept Customer follow-up' });
    fireEvent.click(accept);
    fireEvent.click(accept);

    expect(fakes.acceptSuggestionItemAction).toHaveBeenCalledTimes(1);
  });
});

function inboxBundle(
  status: string,
  titles = ['Reviewed proposal'],
): ComponentProps<typeof ApprovalsClient>['suggestions'][number] {
  return {
    id: 'review-bundle',
    source: 'background',
    status,
    title: 'Review',
    summary: null,
    reason: null,
    confidence: 'high',
    createdAt: '2026-06-01T10:00:00.000Z',
    evidence: [],
    items: titles.map((title, index) => ({
      id: `review-item-${index}`,
      status,
      operation: 'create',
      targetKind: 'task',
      targetId: null,
      title,
      description: null,
      proposedPayload: { name: title },
      failureReason: null,
    })),
  };
}
