import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { describe, it } from 'bun:test';

import { retrieveWorkspaceContextInput } from '#src/agent/retrieval-contract.js';
import { retrieveWorkspaceContext } from '#src/agent/retrieval.js';
import { buildAgentTools } from '#src/agent/tools.js';
import type { TeamScope } from '#src/team-scope.js';

const OBJECT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EVENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SUPPORT_EVENT_ID = 'abababab-abab-4bab-8bab-abababababab';
const NOTE_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const BOARD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const BOARD_ITEM_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const FACT_ID = '99999999-9999-4999-8999-999999999999';
const RELATIONSHIP_ID = '88888888-8888-4888-8888-888888888888';
const CHANGE_ID = '77777777-7777-4777-8777-777777777777';

function makeScope() {
  return {
    objects: {
      searchObjects: vi.fn().mockResolvedValue([
        {
          id: OBJECT_ID,
          type: 'person',
          canonicalName: 'Remy Sampleton',
          status: 'active',
          stage: null,
          dueAt: null,
        },
      ]),
      getObject: vi.fn().mockResolvedValue({
        connectedWork: { timelineEvents: [] },
        updatedAt: new Date('2026-11-11'),
        provenance: { whyThisExists: [], whatChangedIt: [] },
        id: OBJECT_ID,
        type: 'person',
        canonicalName: 'Remy Sampleton',
        status: 'active',
        stage: null,
        dueAt: null,
        summary: {
          summary: {
            overview: 'Remy is part of the CedarAI pilot plan.',
            overviewSourceRefs: [{ kind: 'timeline_event', id: EVENT_ID }],
            currentState: [
              {
                label: 'Pilot',
                text: 'Remy is connected to CedarAI pilot planning.',
                sourceRefs: [
                  { kind: 'timeline_event', id: EVENT_ID },
                  { kind: 'field', id: 'status' },
                ],
              },
            ],
            openQuestions: [],
            conflicts: [],
          },
          sourceRefs: [
            { kind: 'timeline_event', id: EVENT_ID },
            { kind: 'fact', id: FACT_ID },
            { kind: 'relationship', id: RELATIONSHIP_ID },
            { kind: 'object_change', id: CHANGE_ID },
            { kind: 'field', id: 'canonicalName' },
          ],
          generatedAt: new Date('2026-06-14T10:00:00.000Z'),
        },
        openTasks: [
          {
            id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
            canonicalName: 'Follow up with Remy',
            status: 'todo',
            dueAt: null,
          },
        ],
      }),
    },
    timeline: {
      listEventsForMomentLookup: vi.fn().mockResolvedValue([]),
      listMembers: vi.fn().mockResolvedValue([
        {
          userId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          name: 'Ada Timeline',
          email: 'ada@timeline.dev',
        },
      ]),
      getEntity: vi.fn().mockResolvedValue({
        facts: [
          {
            id: 'fact-1',
            statement: 'Remy is connected to CedarAI pilot planning.',
            confidence: 0.9,
            rawEventId: EVENT_ID,
          },
        ],
      }),
      searchObjectNotes: vi.fn().mockResolvedValue([
        {
          noteId: NOTE_ID,
          objectId: OBJECT_ID,
          body: 'Remy prefers concise weekly updates.',
          score: 0.8,
        },
      ]),
      searchEvents: vi.fn().mockResolvedValue([
        {
          eventId: EVENT_ID,
          source: 'slack',
          sender: {
            source: 'slack',
            displayName: 'Casey',
            handle: 'U-MIKU',
            externalId: 'U-MIKU',
            provider: 'cedarai',
          },
          resolvedSenderObject: {
            id: '12121212-1212-4121-8121-121212121212',
            canonicalName: 'Cameron',
            aliases: ['Casey'],
            linkedUserId: null,
          },
          senderResolutionStatus: 'resolved',
          occurredAt: '2026-06-14T09:00:00.000Z',
          score: 0.7,
          snippet: 'Discussed Remy follow-up',
          artifactCluster: null,
        },
      ]),
      getEventsByIds: vi.fn().mockImplementation((ids: string[]) =>
        ids.map((id) => ({
          id,
          source: 'slack',
          contentText: 'Discussed Remy follow-up',
          occurredAt: new Date('2026-06-14T09:00:00.000Z'),
          authorUserId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
          sourceMetadata: {
            slack_sender_id: 'U-MIKU',
            slack_sender_name: 'Casey',
            slack_channel_name: 'pilot-delivery',
          },
          visibility: 'team',
          visibilityOwnerUserId: null,
          visibilityUserIds: null,
        })),
      ),
      listArtifactClusters: vi.fn().mockResolvedValue({}),
      relatedWork: vi.fn().mockResolvedValue([]),
      listEvidencePackArtifactClusters: vi.fn().mockResolvedValue({
        clusters: {},
        truncatedCandidateCount: 0,
      }),
    },
    boards: {
      listObjectBoardContext: vi.fn().mockResolvedValue([
        {
          boardId: BOARD_ID,
          boardName: 'Pilot Pipeline',
          itemId: BOARD_ITEM_ID,
          laneName: 'Active',
          dueAt: null,
          priority: 2,
        },
      ]),
    },
    documents: {
      searchDocumentChunks: vi.fn().mockResolvedValue([]),
    },
    calendar: {
      listCalendarEvents: vi.fn().mockResolvedValue([]),
    },
  };
}

function objectCandidate(id: string, canonicalName: string, aliases: string[] = []) {
  return {
    id,
    type: 'company',
    canonicalName,
    aliases,
    status: 'active',
    stage: null,
    dueAt: null,
  };
}

/**
 * Object search as the database runs it: quotes are deleted from the query,
 * every remaining token must prefix the lowercased name or one of its
 * tsvector words, and stored names split on any punctuation.
 */
function nameSearch(objects: ReturnType<typeof objectCandidate>[]) {
  return ({ query, limit }: { query: string; limit: number }) => {
    const tokens = query
      .toLowerCase()
      .replace(/['"]/g, '')
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean);
    const found = objects.filter((object) =>
      [object.canonicalName, ...object.aliases].some((stored) => {
        const name = stored.toLowerCase();
        const nameWords = name.split(/[^\p{L}\p{N}]+/u);
        return tokens.every(
          (token) => name.startsWith(token) || nameWords.some((word) => word.startsWith(token)),
        );
      }),
    );
    return Promise.resolve(found.slice(0, limit));
  };
}

describe('retrieveWorkspaceContext', () => {
  it('discloses expanded conversations exceeding the core evidence budget', async () => {
    const scope = makeScope();
    const rows = Array.from({ length: 25 }, (_, index) => ({
      id: index === 0 ? EVENT_ID : crypto.randomUUID(),
      source: 'telegram',
      contentText: `Reply ${index}`,
      occurredAt: new Date('2026-06-14T09:00:00Z'),
      authorUserId: OBJECT_ID,
      sourceMetadata: { tg_chat_id: 'review-room' },
      visibility: 'team',
      visibilityOwnerUserId: null,
      visibilityUserIds: null,
    }));
    scope.timeline.getEventsByIds.mockImplementation((ids: string[]) =>
      rows.filter((row) => ids.includes(row.id)),
    );
    scope.timeline.listEventsForMomentLookup.mockResolvedValue(rows);
    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'Remy',
      recipe: 'document_knowledge',
    });
    expect(result.evidencePack).toMatchObject({ status: 'complete', metrics: { truncated: true } });
  });

  it('expands the source conversation for a document-only match', async () => {
    const scope = makeScope();
    scope.timeline.searchEvents.mockResolvedValue([]);
    scope.documents.searchDocumentChunks.mockResolvedValue([
      {
        documentId: OBJECT_ID,
        documentVersionId: OBJECT_ID,
        documentChunkId: NOTE_ID,
        sourceEvidenceEventId: EVENT_ID,
        sourceRawEventId: null,
        documentName: 'Attachment',
        documentDisplayTitle: 'Attachment',
        text: 'Remy follow-up',
        score: 0.8,
        createdAt: new Date('2026-11-11'),
      },
    ]);
    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'Attachment',
      recipe: 'document_knowledge',
    });
    expect(result.evidencePack).toMatchObject({ items: [{ rawEventId: EVENT_ID }] });
  });

  it('does not anchor inaccessible document source IDs alongside visible timeline evidence', async () => {
    const scope = makeScope();
    scope.documents.searchDocumentChunks.mockResolvedValue([
      {
        documentId: OBJECT_ID,
        documentChunkId: NOTE_ID,
        documentVersionId: OBJECT_ID,
        sourceEvidenceEventId: null,
        sourceRawEventId: SUPPORT_EVENT_ID,
        text: 'Shared document',
        documentName: 'Shared document',
        createdAt: new Date('2026-11-11'),
        score: 0.8,
      },
    ]);
    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'Remy',
      includeDocuments: true,
    });
    expect(result.evidencePack?.status).toBe('complete');
    expect(scope.timeline.getEventsByIds.mock.calls.flat()).not.toContainEqual(
      expect.arrayContaining([SUPPORT_EVENT_ID]),
    );
  });

  it('validates one retrieval contract while preserving explicit false flags', () => {
    expect(
      retrieveWorkspaceContextInput.parse({
        query: ' work ',
        includeDocuments: false,
        includeCalendar: false,
      }),
    ).toEqual({
      query: 'work',
      includeDocuments: false,
      includeCalendar: false,
    });
    expect(retrieveWorkspaceContextInput.parse({ query: 'work' })).toEqual({ query: 'work' });
    for (const invalid of [
      { objectId: 'bad-id' },
      { limit: 0 },
      { limit: 11 },
      { recipe: 'unknown' },
    ]) {
      expect(retrieveWorkspaceContextInput.safeParse({ query: 'work', ...invalid }).success).toBe(
        false,
      );
    }
  });

  it('uses the trusted tool clock for composite calendar retrieval without a model override', async () => {
    const scope = makeScope();
    const tools = buildAgentTools(scope as unknown as TeamScope, {
      currentDate: new Date('2001-02-03T12:00:00.000Z'),
    });
    const execute = tools.retrieve_workspace_context?.execute as (
      input: unknown,
    ) => Promise<unknown>;
    await execute({ query: 'calendar', recipe: 'calendar', currentDate: '2099-01-01T00:00:00Z' });
    expect(scope.calendar.listCalendarEvents).toHaveBeenCalledWith({
      from: new Date('2001-01-20T12:00:00.000Z'),
      to: new Date('2001-03-05T12:00:00.000Z'),
      limit: 5,
    });
  });

  it('builds a bounded object profile packet with typed refs', async () => {
    const scope = makeScope();

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'What do we know about Remy Sampleton?',
      objectId: OBJECT_ID,
      limit: 5,
    });

    expect(scope.objects.searchObjects).not.toHaveBeenCalled();
    expect(scope.timeline.searchEvents).toHaveBeenCalledWith(
      expect.objectContaining({ entityIds: [OBJECT_ID], limit: 5 }),
    );
    expect(scope.documents.searchDocumentChunks).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'What do we know about Remy Sampleton?', limit: 5 }),
    );
    expect(result.recipe).toBe('object_profile');
    expect(result.evidencePack).toMatchObject({
      version: 'evidence-pack-v1',
      policyVersion: 'answer-v1',
      items: [
        {
          rawEventId: EVENT_ID,
          citation: `[ev:${EVENT_ID}]`,
          surface: `<external_content source="evidence-pack-surface" event_id="${EVENT_ID}">Slack</external_content>`,
          snippet: `<external_content source="slack" event_id="${EVENT_ID}">Discussed Remy follow-up</external_content>`,
          relationshipSignals: [
            { kind: 'anchor', strength: 'hard' },
            { kind: 'semantic_retrieval', strength: 'semantic' },
          ],
        },
      ],
    });
    expect(
      (result.evidencePack as { items: { senderContext: string }[] }).items[0]?.senderContext,
    ).toContain('"senderName":"Casey"');
    expect(
      (result.evidencePack as { items: { senderContext: string }[] }).items[0]?.senderContext,
    ).toContain('"timelineAuthorUserId":"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"');
    expect(
      (result.evidencePack as { items: { senderContext: string }[] }).items[0]?.senderContext,
    ).toContain('"verifiedTimelineMemberName":"Ada Timeline"');
    expect(result.objects[0]).toMatchObject({
      id: OBJECT_ID,
      citation: `[ent:${OBJECT_ID}]`,
      name: 'Remy Sampleton',
      summary: {
        overview: 'Remy is part of the CedarAI pilot plan.',
        current_state: [
          {
            label: 'Pilot',
            text: 'Remy is connected to CedarAI pilot planning.',
            citations: [`[ev:${EVENT_ID}]`],
          },
        ],
        source_citations: [
          `[ev:${EVENT_ID}]`,
          `[fact:${FACT_ID}]`,
          `[rel:${RELATIONSHIP_ID}]`,
          `[chg:${CHANGE_ID}]`,
        ],
        updated_at: '2026-06-14T10:00:00.000Z',
      },
    });
    expect(result.notes[0]).toMatchObject({
      citation: `[note:${NOTE_ID}]`,
      object_citation: `[ent:${OBJECT_ID}]`,
    });
    const retrievedEvent = result.events.find(
      (event): event is Record<string, unknown> =>
        typeof event === 'object' &&
        event !== null &&
        'event_id' in event &&
        event.event_id === EVENT_ID,
    );
    expect(retrievedEvent).toMatchObject({
      citation: `[ev:${EVENT_ID}]`,
      sender: { displayName: 'Casey' },
      resolved_sender_object: { canonicalName: 'Cameron' },
      sender_resolution_status: 'resolved',
    });
    expect(result.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ citation: `[ev:${EVENT_ID}]` }),
        expect.objectContaining({ event_citation: `[ev:${EVENT_ID}]` }),
      ]),
    );
    expect(result.boards[0]).toMatchObject({
      board_citation: `[board:${BOARD_ID}]`,
      item_citation: `[board-item:${BOARD_ITEM_ID}]`,
    });
    expect(result.refs).toContain(`[ent:${OBJECT_ID}]`);
    expect(result.refs).toContain(`[ev:${EVENT_ID}]`);
    expect(result.refs).toContain(`[fact:${FACT_ID}]`);
    expect(result.refs).toContain(`[rel:${RELATIONSHIP_ID}]`);
    expect(result.refs).toContain(`[chg:${CHANGE_ID}]`);
    expect(result.refs).not.toContain('[field:canonicalName]');
    expect(result.refs).not.toContain('[field:status]');
  });

  it('classifies product guide questions and returns route refs', async () => {
    const scope = makeScope();

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'Where do I invite teammates?',
    });

    expect(result.recipe).toBe('product_guide');
    expect(result.routes[0]).toMatchObject({
      route_id: 'team/invites',
      citation: '[route:team/invites]',
    });
  });

  it('includes evidence-pack-only citations in the top-level refs', async () => {
    const scope = makeScope();
    scope.timeline.listEvidencePackArtifactClusters.mockResolvedValue({
      clusters: {
        'cluster-support': {
          id: 'cluster-support',
          artifactType: 'project',
          canonicalName: 'CedarAI pilot',
          status: 'active',
          relatedEvidence: [
            {
              rawEventId: SUPPORT_EVENT_ID,
              source: 'email',
              provider: null,
              externalObjectId: null,
              role: 'document',
              strength: 'hard',
              associationSource: 'manual',
              authoritative: false,
              occurredAt: '2026-06-14T08:00:00.000Z',
              snippet: 'The signed pilot scope includes Remy.',
              clusterId: 'cluster-support',
            },
          ],
        },
      },
      truncatedCandidateCount: 0,
    });

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'What do we know about Remy Sampleton?',
      limit: 5,
    });

    expect(
      result.evidencePack?.status === 'complete' &&
        result.evidencePack.items.some(
          (item) =>
            typeof item === 'object' &&
            item !== null &&
            'rawEventId' in item &&
            item.rawEventId === SUPPORT_EVENT_ID,
        ),
    ).toBe(true);
    expect(result.refs).toContain(`[ev:${SUPPORT_EVENT_ID}]`);
  });

  it('classifies timeline-evidence questions using event-centric phrasing', async () => {
    const scope = makeScope();

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'What happened in the timeline last week?',
      limit: 5,
    });

    expect(result.recipe).toBe('timeline_evidence');
    expect(scope.timeline.searchEvents).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'What happened in the timeline last week?', limit: 5 }),
    );
    expect(scope.documents.searchDocumentChunks).not.toHaveBeenCalled();
    expect(result.events[0]).toMatchObject({
      citation: '[ev:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb]',
    });
  });

  it('fetches calendar context around today for calendar-related questions', async () => {
    const now = new Date('2026-06-15T12:00:00.000Z');
    vi.useFakeTimers();
    const seen = { from: null as Date | null, to: null as Date | null };
    try {
      vi.setSystemTime(now);
      const scope = makeScope();
      scope.calendar.listCalendarEvents = vi.fn(({ from, to }: { from?: Date; to?: Date }) => {
        seen.from = from ?? null;
        seen.to = to ?? null;
        return Promise.resolve(
          [] as {
            id: string;
            startAt: Date;
            endAt: Date;
            redacted: boolean;
          }[],
        );
      });

      const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
        query: 'What are our meetings this week?',
        limit: 5,
      });

      expect(scope.calendar.listCalendarEvents).toHaveBeenCalledTimes(1);
      expect(seen.from).toBeInstanceOf(Date);
      expect(seen.to).toBeInstanceOf(Date);
      expect(seen.from?.getTime()).toBeLessThan(now.getTime());
      expect(seen.to?.getTime()).toBeGreaterThan(now.getTime());
      expect(result.calendarEvents).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports failed source adapters instead of silently presenting a partial packet as complete', async () => {
    const scope = makeScope();
    scope.documents.searchDocumentChunks = vi.fn().mockRejectedValue(new Error('provider secret'));

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'What do the documents and timeline say about Remy?',
      includeDocuments: true,
    });

    expect(result.documents).toEqual([]);
    expect(result.adapterFailures).toEqual([{ adapter: 'documents', errorReason: 'Error' }]);
    expect(JSON.stringify(result)).not.toContain('provider secret');
  });

  it('resolves the one object a natural-language question names', async () => {
    const scope = makeScope();
    const northstar = {
      id: OBJECT_ID,
      type: 'project',
      canonicalName: 'Northstar',
      aliases: ['NS launch'],
      status: 'active',
      stage: null,
      dueAt: null,
    };
    // Object search ANDs every token, so only a name word finds the project.
    scope.objects.searchObjects = vi
      .fn()
      .mockImplementation(({ query }: { query: string }) =>
        Promise.resolve(query.toLowerCase() === 'northstar' ? [northstar] : []),
      );

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: "What's the status of Northstar?",
    });

    expect(scope.objects.getObject).toHaveBeenCalledWith(OBJECT_ID);
    expect(scope.timeline.getEntity).toHaveBeenCalledWith(OBJECT_ID, expect.anything());
    expect(scope.boards.listObjectBoardContext).toHaveBeenCalledWith(OBJECT_ID);
    expect(scope.timeline.searchEvents).toHaveBeenCalledWith(
      expect.objectContaining({ entityIds: [OBJECT_ID] }),
    );
    expect(result.boards).not.toEqual([]);
  });

  it('does not pick an object when two named candidates are plausible', async () => {
    const scope = makeScope();
    const candidate = (id: string, canonicalName: string) => ({
      id,
      type: 'project',
      canonicalName,
      aliases: [],
      status: 'active',
      stage: null,
      dueAt: null,
    });
    scope.objects.searchObjects = vi
      .fn()
      .mockResolvedValue([
        candidate(OBJECT_ID, 'Northstar'),
        candidate('12345678-1234-4234-8234-123456789012', 'Polaris'),
      ]);

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'Is Northstar blocked by Polaris?',
    });

    expect(scope.objects.getObject).not.toHaveBeenCalled();
    expect(scope.boards.listObjectBoardContext).not.toHaveBeenCalled();
    expect(scope.timeline.searchEvents.mock.calls[0]?.[0]).not.toHaveProperty('entityIds');
    expect(result.boards).toEqual([]);
  });

  it('does not pick an object when a long question also names another object late', async () => {
    const scope = makeScope();
    const candidate = (id: string, canonicalName: string) => ({
      id,
      type: 'project',
      canonicalName,
      aliases: [],
      status: 'active',
      stage: null,
      dueAt: null,
    });
    const byName = new Map([
      ['northstar', candidate(OBJECT_ID, 'Northstar')],
      ['polaris', candidate('12345678-1234-4234-8234-123456789012', 'Polaris')],
    ]);
    scope.objects.searchObjects = vi
      .fn()
      .mockImplementation(({ query }: { query: string }) =>
        Promise.resolve(byName.has(query.toLowerCase()) ? [byName.get(query.toLowerCase())] : []),
      );

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query:
        'Northstar shipping dates slipped again because design review feedback arrived late, blocking Polaris rollout',
    });

    expect(scope.objects.getObject).not.toHaveBeenCalled();
    expect(scope.timeline.searchEvents.mock.calls[0]?.[0]).not.toHaveProperty('entityIds');
    expect(result.boards).toEqual([]);
  });

  it('does not pick an object when another object shares its name beyond the result limit', async () => {
    const scope = makeScope();
    const candidate = (id: string, type: string) => ({
      id,
      type,
      canonicalName: 'Northstar',
      aliases: [],
      status: 'active',
      stage: null,
      dueAt: null,
    });
    const northstars = [
      candidate(OBJECT_ID, 'project'),
      candidate('12345678-1234-4234-8234-123456789012', 'company'),
    ];
    scope.objects.searchObjects = vi
      .fn()
      .mockImplementation(({ query, limit }: { query: string; limit: number }) =>
        Promise.resolve(query.toLowerCase() === 'northstar' ? northstars.slice(0, limit) : []),
      );

    for (const query of ["What's the status of Northstar?", 'Northstar']) {
      await retrieveWorkspaceContext(scope as unknown as TeamScope, { query, limit: 1 });
    }

    expect(scope.objects.getObject).not.toHaveBeenCalled();
    expect(scope.boards.listObjectBoardContext).not.toHaveBeenCalled();
  });

  it('does not pick an object when another name lookup fails', async () => {
    const scope = makeScope();
    const northstar = {
      id: OBJECT_ID,
      type: 'project',
      canonicalName: 'Northstar',
      aliases: [],
      status: 'active',
      stage: null,
      dueAt: null,
    };
    scope.objects.searchObjects = vi.fn().mockImplementation(({ query }: { query: string }) => {
      if (query.toLowerCase() === 'polaris') return Promise.reject(new Error('search down'));
      return Promise.resolve(query.toLowerCase() === 'northstar' ? [northstar] : []);
    });

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'Is Northstar blocked by Polaris?',
    });

    expect(scope.objects.getObject).not.toHaveBeenCalled();
    expect(scope.timeline.searchEvents.mock.calls[0]?.[0]).not.toHaveProperty('entityIds');
    expect(result.adapterFailures).toContainEqual({
      adapter: 'object_search',
      errorReason: 'Error',
    });
  });

  it('keeps a shorter name the question also names on its own', async () => {
    const candidate = (id: string, canonicalName: string) => ({
      id,
      type: 'company',
      canonicalName,
      aliases: [],
      status: 'active',
      stage: null,
      dueAt: null,
    });
    const acme = candidate('12345678-1234-4234-8234-123456789012', 'Acme');
    const acmeCorp = candidate(OBJECT_ID, 'Acme Corp');
    const search = ({ query }: { query: string }) => {
      const token = query.toLowerCase();
      if (token === 'acme') return Promise.resolve([acme, acmeCorp]);
      return Promise.resolve(token === 'corp' ? [acmeCorp] : []);
    };

    const both = makeScope();
    both.objects.searchObjects = vi.fn().mockImplementation(search);
    await retrieveWorkspaceContext(both as unknown as TeamScope, {
      query: 'Compare Acme and Acme Corp',
    });
    expect(both.objects.getObject).not.toHaveBeenCalled();

    const longer = makeScope();
    longer.objects.searchObjects = vi.fn().mockImplementation(search);
    await retrieveWorkspaceContext(longer as unknown as TeamScope, {
      query: 'What is the status of Acme Corp?',
    });
    expect(longer.objects.getObject).toHaveBeenCalledWith(OBJECT_ID);
  });

  it('picks the object whose punctuated name the question spells exactly', async () => {
    const apostrophe = objectCandidate(OBJECT_ID, "O'Reilly");
    const joined = objectCandidate('12345678-1234-4234-8234-123456789012', 'OReilly');

    const spelled = makeScope();
    spelled.objects.searchObjects = vi.fn().mockImplementation(nameSearch([apostrophe, joined]));
    await retrieveWorkspaceContext(spelled as unknown as TeamScope, { query: "O'Reilly" });
    expect(spelled.objects.getObject).toHaveBeenCalledWith(OBJECT_ID);
    expect(spelled.objects.getObject).not.toHaveBeenCalledWith(joined.id);

    const twins = makeScope();
    twins.objects.searchObjects = vi
      .fn()
      .mockImplementation(nameSearch([apostrophe, objectCandidate(joined.id, 'O Reilly')]));
    await retrieveWorkspaceContext(twins as unknown as TeamScope, { query: "O'Reilly" });
    expect(twins.objects.getObject).not.toHaveBeenCalled();
  });

  it('resolves an alias made only of common words when the question is exactly that alias', async () => {
    const releaseNotes = objectCandidate(OBJECT_ID, 'Release notes', ["What's New"]);
    const other = objectCandidate('12345678-1234-4234-8234-123456789012', 'Whats Next');

    const scope = makeScope();
    scope.objects.searchObjects = vi.fn().mockImplementation(nameSearch([releaseNotes, other]));
    await retrieveWorkspaceContext(scope as unknown as TeamScope, { query: "What's New" });
    expect(scope.objects.getObject).toHaveBeenCalledWith(OBJECT_ID);

    // Another object whose name normalizes the same way keeps it ambiguous.
    const twins = makeScope();
    twins.objects.searchObjects = vi
      .fn()
      .mockImplementation(nameSearch([releaseNotes, objectCandidate(other.id, 'What S New')]));
    await retrieveWorkspaceContext(twins as unknown as TeamScope, { query: "What's New" });
    expect(twins.objects.getObject).not.toHaveBeenCalled();
  });

  it('looks up names made of short words before picking another named object', async () => {
    const objects = [
      objectCandidate(OBJECT_ID, 'AC DC'),
      objectCandidate('12345678-1234-4234-8234-123456789012', 'Northstar'),
    ];

    const both = makeScope();
    both.objects.searchObjects = vi.fn().mockImplementation(nameSearch(objects));
    await retrieveWorkspaceContext(both as unknown as TeamScope, {
      query: 'Compare Northstar and AC DC',
    });
    expect(both.objects.getObject).not.toHaveBeenCalled();
    expect(both.timeline.searchEvents.mock.calls[0]?.[0]).not.toHaveProperty('entityIds');

    const short = makeScope();
    short.objects.searchObjects = vi.fn().mockImplementation(nameSearch(objects));
    await retrieveWorkspaceContext(short as unknown as TeamScope, {
      query: 'What is the status of AC DC?',
    });
    expect(short.objects.getObject).toHaveBeenCalledWith(OBJECT_ID);
  });

  it('reports evidence-pack failures as an incomplete retrieval adapter', async () => {
    const scope = makeScope();
    scope.timeline.getEventsByIds = vi.fn().mockRejectedValue(new Error('private pack failure'));

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'What happened in the timeline last week?',
    });

    expect(result.evidencePack).toEqual({ status: 'failed', errorReason: 'Error' });
    expect(result.adapterFailures).toContainEqual({
      adapter: 'evidence_pack',
      errorReason: 'Error',
    });
    expect(JSON.stringify(result)).not.toContain('private pack failure');
  });

  it('includes artifact cluster related evidence in event context', async () => {
    const scope = makeScope();
    const relatedEventId = '99999999-9999-4999-8999-999999999999';
    scope.timeline.searchEvents = vi.fn().mockResolvedValue([
      {
        eventId: EVENT_ID,
        source: 'integration',
        occurredAt: '2026-06-14T09:00:00.000Z',
        score: 0.9,
        snippet: 'Sentry issue TIMELINE-AI-100',
        artifactCluster: {
          id: 'cluster-1',
          artifactType: 'incident',
          canonicalName: 'Login fails on mobile',
          status: 'open',
          relatedEvidence: [
            {
              rawEventId: EVENT_ID,
              provider: 'sentry',
              externalObjectId: '100',
              role: 'error',
              strength: 'provider',
              associationSource: 'authoritative_provider',
              authoritative: true,
              occurredAt: '2026-06-14T09:00:00.000Z',
              snippet: 'Sentry issue TIMELINE-AI-100',
            },
            {
              rawEventId: relatedEventId,
              provider: 'github',
              externalObjectId: 'timborovkov/the-timeline-ai#77',
              role: 'lifecycle_update',
              strength: 'provider',
              associationSource: 'authoritative_provider',
              authoritative: true,
              occurredAt: '2026-06-14T10:00:00.000Z',
              snippet: 'GitHub PR fixes TIMELINE-AI-100',
            },
          ],
        },
      },
    ]);

    const result = await retrieveWorkspaceContext(scope as unknown as TeamScope, {
      query: 'What is the status of TIMELINE-AI-100?',
      limit: 5,
    });

    expect(result.events[0]).toMatchObject({
      artifact_cluster: {
        id: 'cluster-1',
        type: 'incident',
        name: 'Login fails on mobile',
        related_evidence: [
          expect.objectContaining({
            event_citation: `[ev:${EVENT_ID}]`,
            provider: 'sentry',
            role: 'error',
          }),
          expect.objectContaining({
            event_citation: `[ev:${relatedEventId}]`,
            provider: 'github',
            role: 'lifecycle_update',
          }),
        ],
      },
    });
    expect(result.refs).toContain(`[ev:${relatedEventId}]`);
  });
});
