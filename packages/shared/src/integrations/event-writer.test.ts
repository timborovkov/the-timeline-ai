import { Buffer } from 'node:buffer';

import { PGlite } from '@electric-sql/pglite';
import { expect, vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

await vi.mock(
  import.meta.resolve('#src/queue/queues.js'),
  async () => ({
    ...(await import('#src/queue/queues.js')),
    enqueueExtractJob: vi.fn().mockResolvedValue(undefined),
    enqueueEmbedJob: vi.fn().mockResolvedValue(undefined),
    enqueueTranscribeJob: vi.fn().mockResolvedValue(undefined),
    enqueueObjectEmbedJob: vi.fn().mockResolvedValue(undefined),
    enqueueObjectSummaryJob: vi.fn().mockResolvedValue({ enqueued: true, jobId: 'summary-job' }),
    enqueueSuggestionJob: vi.fn().mockResolvedValue({ enqueued: true, jobId: 'proposal-job' }),
    enqueueDocumentExtractJob: vi.fn().mockResolvedValue(undefined),
  }),
  () => import('#src/queue/queues.js'),
);

const {
  artifactClusterAnchors,
  artifactClusters,
  artifactEvidenceAssociations,
  billingUsageLedger,
  boardImportEffects,
  entities,
  entityRelationships,
  factEntities,
  facts,
  integrations,
  objectSummaries,
  rawEvents,
  reconciliationEvidence,
  reconciliationEvidenceAnchors,
  reconciliationOutputs,
  reconciliationRuns,
  slackConversationBindings,
  slackWorkspaces,
} = await import('@timeline/db');
const { insertRestrictedFreeBillingAccount } = await import('#src/billing/capacity.js');
const { createBillingScope } = await import('#src/billing/scope.js');
const {
  flushDeferredAcceptedSourceEnrichment,
  flushDeferredAudioTranscription,
  writeIntegrationEvents,
} = await import('#src/integrations/event-writer.js');
const {
  enqueueDocumentExtractJob,
  enqueueEmbedJob,
  enqueueExtractJob,
  enqueueObjectSummaryJob,
  enqueueSuggestionJob,
  enqueueTranscribeJob,
} = await import('#src/queue/queues.js');
const { AUTHORITY_POLICY_VERSION } = await import('#src/reconciliation/authority.js');
const { withTeam } = await import('#src/team-scope.js');
const { applyDbMigrations } = await import('#src/test/pglite.js');

const TEAM_ID = '11111111-1111-1111-1111-111111111111';
const USER_ID = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_B_ID = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const SLACK_WORKSPACE_ID = '33333333-3333-3333-3333-333333333333';

describe('writeIntegrationEvents visibility', () => {
  let pg: PGlite;
  let db: ReturnType<typeof drizzle>;

  beforeEach(async () => {
    vi.clearAllMocks();
    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg);
    await pg.exec(`
      INSERT INTO teams (id, slug, name) VALUES ('${TEAM_ID}', 'team-a', 'Team A');
      INSERT INTO users (id, email) VALUES
        ('${USER_ID}', 'owner@example.com'),
        ('${USER_B_ID}', 'b@example.com');
      INSERT INTO team_members (team_id, user_id, role) VALUES
        ('${TEAM_ID}', '${USER_ID}', 'owner'),
        ('${TEAM_ID}', '${USER_B_ID}', 'member');
    `);
  });

  afterEach(async () => {
    await pg.close();
  });

  it('keeps Granola capture idempotent and rejects stale capture after selection removal or key change', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'granola',
        displayName: 'Granola',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('missing integration');
    await pg.exec(
      `INSERT INTO integration_selections(integration_id,selection_kind,external_id) VALUES ('${integration.id}', 'granola.folder', 'fol_selected')`,
    );
    const event = {
      provider: 'granola',
      eventType: 'meeting.summary',
      externalObjectId: 'not_synthetic',
      occurredAt: new Date(),
      dedupKey: 'granola:synthetic:revision',
      contentText: 'Synthetic meeting summary',
      signalClass: 'communication' as const,
      extra: {
        url: 'https://notes.granola.ai/d/synthetic',
        granola_selected_folders: ['fol_selected'],
      },
    };
    const write = (dedupKey = event.dedupKey) =>
      writeIntegrationEvents({ db: db as never, integration, events: [{ ...event, dedupKey }] });
    await write();
    await write();
    expect(await db.select().from(rawEvents)).toHaveLength(1);
    await db
      .update(integrations)
      .set({ captureGeneration: 1 })
      .where(eq(integrations.id, integration.id));
    await expect(write('granola:stale')).rejects.toThrow('granola_capture_settings_changed');
    await db
      .update(integrations)
      .set({ captureGeneration: 0 })
      .where(eq(integrations.id, integration.id));
    await pg.exec(`DELETE FROM integration_selections WHERE integration_id='${integration.id}'`);
    await expect(write('granola:removed')).rejects.toThrow('granola_capture_selection_removed');
    expect(await db.select().from(rawEvents)).toHaveLength(1);
  });

  it('proposes a witnessed Notion date change once for its linked project and respects private evidence', async () => {
    const pageId = crypto.randomUUID(),
      projectId = crypto.randomUUID();
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'notion',
        externalAccountId: 'bot',
        displayName: 'Notion',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('Missing Notion integration');
    await pg.exec(`insert into entities(id,team_id,type,canonical_name) values ('${projectId}','${TEAM_ID}','project','Launch');
    insert into integration_selections(integration_id,selection_kind,external_id,linked_object_id)
    values ('${integration.id}','notion.page','${pageId}','${projectId}')`);
    const event = {
      provider: 'notion',
      externalObjectId: pageId,
      eventType: 'page.snapshot',
      signalClass: 'finding' as const,
      occurredAt: new Date(),
      dedupKey: 'notion:revision',
      contentText: 'Launch\nLaunch date: 2026-12-18',
      extra: { notion: { page_id: pageId, launch_date: '2026-12-18', launch_date_changed: true } },
    };
    const write = (events: Parameters<typeof writeIntegrationEvents>[0]['events']) =>
      writeIntegrationEvents({ db: db as never, integration, events });
    await write([{ ...event, visibility: 'private', dedupKey: 'notion:private' }]);
    await write([{ ...event, extra: { notion: { page_id: pageId } }, dedupKey: 'notion:rename' }]);
    const items = () =>
      pg.query<{ target_id: string; status: string }>(
        'select target_id,status from agent_suggestion_items',
      );
    expect((await items()).rows).toEqual([]);
    await write([event]);
    await write([event]);
    expect((await items()).rows).toEqual([{ target_id: projectId, status: 'pending' }]);
    const scope = withTeam(db as never, TEAM_ID, USER_ID);
    expect((await scope.objects.getObject(projectId))?.dueAt).toBeNull();
    const item = (await pg.query<{ id: string }>('select id from agent_suggestion_items')).rows[0];
    if (!item) throw new Error('Missing project date proposal');
    const latest = {
      ...event,
      occurredAt: new Date(event.occurredAt.getTime() + 1000),
      dedupKey: 'notion:later',
      contentText: 'Launch\nLaunch date: 2026-12-21',
      extra: { notion: { page_id: pageId, launch_date: '2026-12-21', launch_date_changed: true } },
    };
    await write([latest]);
    expect(await scope.suggestions.acceptSuggestionItemWithOutcome(item.id)).not.toBe('accepted');
    expect(
      (
        await pg.query<{ status: string }>(
          'select status from agent_suggestion_items where id=$1',
          [item.id],
        )
      ).rows[0]?.status,
    ).toBe('superseded');
    const newer = (
      await pg.query<{ id: string }>("select id from agent_suggestion_items where status='pending'")
    ).rows[0];
    if (!newer) throw new Error('Missing latest date update');
    await write([
      {
        ...event,
        eventType: 'comment.snapshot',
        dedupKey: 'notion:comment',
        contentText: 'Comment about launch',
        extra: { notion: { page_id: pageId } },
      },
    ]);
    expect(await scope.suggestions.acceptSuggestionItem(newer.id)).toBe(true);
    expect((await scope.objects.getObject(projectId))?.dueAt?.toISOString()).toBe(
      '2026-12-20T22:00:00.000Z',
    );
    const parent = crypto.randomUUID();
    await pg.query(
      'INSERT INTO integration_sync_state(integration_id,resource_type,cursor) VALUES($1,$2,$3)',
      [integration.id, 'notion.snapshot:' + pageId, JSON.stringify({ dataSourceId: parent })],
    );
    await pg.query(
      "INSERT INTO integration_selections(integration_id,selection_kind,external_id) VALUES($1,'notion.data_source',$2)",
      [integration.id, parent],
    );
    await write([
      {
        ...event,
        dedupKey: 'notion:next-date',
        contentText: 'Launch date: 2026-12-24',
        extra: {
          notion: { page_id: pageId, launch_date: '2026-12-24', launch_date_changed: true },
        },
      },
    ]);
    const [pending] = (
      await pg.query<{ id: string }>("SELECT id FROM agent_suggestion_items WHERE status='pending'")
    ).rows;
    if (!pending) throw new Error('Missing proposal before parent loss');
    await write([
      {
        ...event,
        externalObjectId: parent,
        dedupKey: 'notion:lost-parent',
        eventType: 'data_source.unavailable',
        signalClass: 'pulse',
        contentText: 'The selected Notion data source is no longer available.',
        extra: { notion: { data_source_id: parent } },
      },
    ]);
    expect(await scope.suggestions.acceptSuggestionItemWithOutcome(pending.id)).toBe('superseded');
  });

  it('routes Notion notifications only to selected resources in the named installation', async () => {
    const { notionWebhookHint, notionWebhookRecipients } =
      await import('#src/integrations/notion-webhooks.js');
    const bot = crypto.randomUUID(),
      source = crypto.randomUUID(),
      page = crypto.randomUUID(),
      workspace = crypto.randomUUID();
    const [account] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        provider: 'notion',
        externalAccountId: bot,
        displayName: 'Notion',
      })
      .returning();
    if (!account) throw new Error('missing integration');
    await pg.query(
      "INSERT INTO integration_selections(integration_id,selection_kind,external_id) VALUES ($1,'notion.data_source',$2)",
      [account.id, source],
    );
    const event = {
      id: crypto.randomUUID(),
      workspace_id: workspace,
      accessible_by: [{ id: bot, type: 'bot' }],
      type: 'comment.created',
      entity: { id: crypto.randomUUID(), type: 'comment' },
      data: { page_id: page },
    };
    async function recipients(payload: unknown) {
      const hint = notionWebhookHint(payload);
      if (!hint) throw new Error('expected valid hint');
      return notionWebhookRecipients(db as never, hint);
    }
    const creation = {
      id: crypto.randomUUID(),
      workspace_id: workspace,
      entity: { type: 'data_source', id: source },
      type: 'data_source.created',
    };
    expect(
      await recipients({
        ...creation,
        accessible_by: [{ id: bot, type: 'bot' }],
        entity: { type: 'data_source', id: crypto.randomUUID() },
      }),
    ).toEqual([]);
    expect(await recipients(creation)).toEqual([]);
    await pg.query(
      'INSERT INTO integration_sync_state(integration_id,resource_type,cursor) VALUES ($1,$2,$3)',
      [
        account.id,
        'notion.availability:' + source,
        JSON.stringify({ workspaceId: workspace, botId: bot }),
      ],
    );
    expect(await recipients(creation)).toMatchObject([{ integrationId: account.id }]);
    expect(await recipients({ ...creation, workspace_id: crypto.randomUUID() })).toEqual([]);
    expect(await recipients({ ...creation, accessible_by: [] })).toEqual([]);
    expect(await recipients(event)).toEqual([]);
    await pg.query(
      'INSERT INTO integration_sync_state(integration_id,resource_type,cursor) VALUES ($1,$2,$3)',
      [account.id, 'notion.snapshot:' + page, JSON.stringify({ dataSourceId: source })],
    );
    expect(await recipients(event)).toMatchObject([{ integrationId: account.id }]);
    expect(await recipients({ ...event, accessible_by: [{ type: 'person', id: bot }] })).toEqual(
      [],
    );
    expect(await recipients({ ...event, data: { page_id: crypto.randomUUID() } })).toEqual([]);
  });

  it('rejects in-flight Notion snapshots after selection revocation or a visibility change', async () => {
    const pageId = crypto.randomUUID();
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'notion',
        displayName: 'Notion',
      })
      .returning();
    if (!integration) throw new Error('Missing integration');
    const snapshot = {
      provider: 'notion',
      eventType: 'page.snapshot',
      dedupKey: 'revoked',
      occurredAt: new Date(),
      externalObjectId: pageId,
      contentText: 'restricted',
      extra: { notion: { page_id: pageId } },
    };
    const write = () =>
      writeIntegrationEvents({ db: db as never, integration, events: [snapshot] });
    await expect(write()).rejects.toThrow('notion_capture_selection_removed');
    await db
      .update(integrations)
      .set({ visibilityDefault: 'private' })
      .where(eq(integrations.id, integration.id));
    await expect(write()).rejects.toThrow('notion_capture_settings_changed');
    expect(await db.select().from(rawEvents)).toHaveLength(0);
  });

  it('keeps HubSpot deals synced through merges and releases the surviving lane on unlink', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'hubspot',
        externalAccountId: '55',
        displayName: 'CRM',
      })
      .returning();
    if (!integration) throw new Error('Missing test integration');
    const scope = withTeam(db as never, TEAM_ID, USER_ID);
    const other = withTeam(db as never, TEAM_ID, USER_B_ID);
    const boardId = '22222222-1111-4111-8111-222222222222',
      lane1 = '33333333-1111-4111-8111-222222222222',
      lane2 = '33333333-1111-4111-8111-333333333333';
    await pg.exec(`insert into integration_selections(integration_id,selection_kind,external_id) values ('${integration.id}','hubspot.pipeline','sales');
    insert into boards(id,team_id,name) values ('${boardId}','${TEAM_ID}','Sales');
    insert into board_lanes(id,team_id,board_id,name,position) values ('${lane1}','${TEAM_ID}','${boardId}','Open',0),('${lane2}','${TEAM_ID}','${boardId}','Won',1);
    insert into entities(team_id,type,canonical_name) values ('${TEAM_ID}','company','Example Co');`);
    const config = {
      integrationId: integration.id,
      boardId,
      resource: 'sales',
      projectId: null,
      issues: false,
      merges: false,
      history: false,
      stageLanes: { one: lane1, two: lane2 },
    };
    const event = (stage: string, serial: number, dealId = '1') => ({
      provider: 'hubspot',
      eventType: 'deal.updated',
      signalClass: 'captured_work' as const,
      eventClass: 'work_record' as const,
      occurredAt: new Date(1790000000000 + serial),
      dedupKey: `hubspot:55:deal:${dealId}:${serial}`,
      externalObjectId: '55:deal:' + dealId,
      contentText: 'Example renewal',
      extra: {
        hubspot: {
          id: dealId,
          title: 'Example renewal ' + dealId,
          active: true,
          pipeline_id: 'sales',
          stage_id: stage,
          stage_label: stage,
          companies: [{ id: '3', name: 'Example Co' }],
        },
      },
    });
    const write = (stage: string, serial: number, dealId = '1') =>
      writeIntegrationEvents({
        db: db as never,
        integration,
        events: [event(stage, serial, dealId)],
      });
    await write('one', 1);
    await expect(other.boardImports.preview(config)).rejects.toThrow();
    const preview = await scope.boardImports.preview(config);
    const company = preview.rows.find((r) => r.kind === 'company')?.candidates[0];
    if (!company) throw new Error('Expected existing company in preview');
    await scope.boardImports.confirm(config, preview.revision, { 'company:3': company.id });
    await pg.exec(
      `insert into integration_sync_state(integration_id,resource_type,cursor) values ('${integration.id}','hubspot.pipeline:sales','{"stages":{"one":"Open","two":"Won"}}')`,
    );
    await scope.boards.updateBoardSettings({
      id: boardId,
      lanes: [{ id: lane1, name: 'Open' }, { name: 'Replacement' }],
    });
    const missing = await scope.boardImports.preview(config);
    expect(missing.stages.two).toBe('Won');
    expect(missing.lanes.find((lane) => lane.id === lane2)).toBeUndefined();
    await expect(scope.boardImports.confirm(config, missing.revision, {})).rejects.toThrow(
      'Map each pipeline stage',
    );
    const replacementLane = missing.lanes.find((lane) => lane.name === 'Replacement');
    if (!replacementLane) throw new Error('Expected a replacementLane lane');
    config.stageLanes.two = replacementLane.id;
    const repaired = await scope.boardImports.preview(config);
    await scope.boardImports.confirm(config, repaired.revision, {});
    await scope.objects.updateObject(
      company.id,
      { canonicalName: 'Example Company' },
      { kind: 'user', userId: USER_ID },
    );
    const secondCompany = await scope.objects.createObject({
      type: 'company',
      canonicalName: 'New partner',
      actor: { kind: 'user', userId: USER_ID },
    });
    const changedDeal = event('two', 2);
    changedDeal.extra.hubspot.companies.push({ id: '4', name: secondCompany.canonicalName });
    const [stageEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [changedDeal],
    });
    if (!stageEventId) throw new Error('Expected the deal stage event');
    await write('one', 1);
    await write('one', 0);
    let board = await scope.boards.getBoard(boardId);
    expect(board?.items).toHaveLength(1);
    expect(board?.items[0]?.laneId).toBe(replacementLane.id);
    expect(await db.select().from(entities)).toHaveLength(3);
    const item = board?.items[0];
    if (!item) throw new Error('Expected imported deal card');
    const lookup = (externalObjectId: string) =>
      scope.integrations.getIntegrationResource({ provider: 'hubspot', externalObjectId });
    expect((await lookup('55:deal:1'))?.entity?.id).toBe(item.entityId);
    expect((await lookup('55:company:3'))?.entity?.id).toBe(company.id);
    expect(await lookup('99:deal:1')).toBeNull();
    expect(await lookup('55:company:4')).toBeNull();
    const dealEffect = async () =>
      (
        await db
          .select()
          .from(boardImportEffects)
          .where(eq(boardImportEffects.sourceEventId, stageEventId))
      ).find((effect) => effect.recordKey === 'deal:1');
    const partnerRelationships = () =>
      db
        .select()
        .from(entityRelationships)
        .where(eq(entityRelationships.kind, 'related'))
        .then((rows) =>
          rows.filter(
            (row) =>
              [row.fromEntityId, row.toEntityId].includes(secondCompany.id) &&
              [row.fromEntityId, row.toEntityId].includes(item.entityId),
          ),
        );
    expect(await dealEffect()).toMatchObject({ state: 'waiting', waitingOn: ['company:4'] });
    expect(await partnerRelationships()).toHaveLength(0);
    const matchPreview = await scope.boardImports.preview(config);
    expect(matchPreview.rows.find((row) => row.key === 'company:4')?.action).toBe(
      'Review possible matches',
    );
    await scope.boardImports.confirm(config, matchPreview.revision, {
      'company:4': secondCompany.id,
    });
    expect(await partnerRelationships()).toHaveLength(1);
    expect(await dealEffect()).toMatchObject({ state: 'applied', waitingOn: [] });
    await expect(
      scope.boards.updateBoardItem(item.id, { laneId: lane1 }, { kind: 'user', userId: USER_ID }),
    ).rejects.toThrow();
    const exitEvent = {
      ...event('two', 3),
      eventType: 'deal.left_pipeline',
      extra: { hubspot: { id: '1', pipeline_id: 'sales', active: false } },
    };
    await writeIntegrationEvents({ db: db as never, integration, events: [exitEvent] });
    expect((await scope.boardImports.ownership({ itemId: item.id }))[0]?.state).toBe('paused');
    await scope.boards.updateBoardItem(
      item.id,
      { laneId: lane1 },
      { kind: 'user', userId: USER_ID },
    );
    await write('two', 4);
    expect((await scope.boards.getBoard(boardId))?.items[0]?.laneId).toBe(replacementLane.id);
    const actor = { kind: 'user' as const, userId: USER_ID };
    const survivor = await scope.objects.createObject({
      type: 'deal',
      canonicalName: 'Renewal',
      actor,
    });
    const keeper = await scope.boards.addBoardItem(boardId, {
      entityId: survivor.id,
      laneId: lane1,
      actor,
    });
    await scope.objects.mergeObjects({
      survivorId: survivor.id,
      mergedIds: [item.entityId],
      actor,
    });
    expect((await scope.boards.getBoard(boardId))?.items).toMatchObject([
      { id: keeper.id, laneId: replacementLane.id },
    ]);
    await write('one', 5);
    expect((await scope.boards.getBoard(boardId))?.items).toMatchObject([
      { id: keeper.id, laneId: lane1 },
    ]);
    const [link] = await scope.boardImports.ownership({ itemId: keeper.id });
    if (!link) throw new Error('Expected synced lane on the surviving card');
    await write('one', 6, '2');
    const competingDeal = (await scope.boards.getBoard(boardId))?.items.find(
      (card) => card.entityId !== survivor.id,
    );
    if (!competingDeal) throw new Error('Expected a second synced deal');
    await expect(
      scope.objects.mergeObjects({
        survivorId: survivor.id,
        mergedIds: [competingDeal.entityId],
        actor,
      }),
    ).rejects.toThrow('Both cards have a synced lane');
    expect((await scope.boards.getBoard(boardId))?.items).toHaveLength(2);
    expect((await lookup('55:deal:1'))?.entity?.id).toBe(survivor.id);
    await scope.boards.removeBoardItem(keeper.id, actor);
    await write('two', 7);
    expect(
      (await scope.boards.getBoard(boardId))?.items.some((card) => card.entityId === survivor.id),
    ).toBe(false);
    const replacement = await scope.boards.addBoardItem(boardId, {
      entityId: survivor.id,
      laneId: lane1,
      actor,
    });
    await write('two', 8);
    expect(
      (await scope.boards.getBoard(boardId))?.items.find((card) => card.id === replacement.id)
        ?.laneId,
    ).toBe(replacementLane.id);
    expect((await scope.boardImports.ownership({ itemId: replacement.id }))[0]).toMatchObject({
      id: link.id,
      state: 'active',
    });
    await scope.boardImports.unlink(link.id);
    expect((await lookup('55:deal:1'))?.entity).toBeNull();
    await scope.boards.updateBoardItem(replacement.id, { laneId: replacementLane.id }, actor);
    await write('one', 9);
    board = await scope.boards.getBoard(boardId);
    expect(board?.items.find((card) => card.id === replacement.id)?.laneId).toBe(
      replacementLane.id,
    );
  });

  it('imports only confirmed Linear team issues, reuses issue IDs and releases status after unlink', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'linear',
        externalAccountId: 'org',
        displayName: 'Linear',
      })
      .returning();
    if (!integration) throw new Error('Expected Linear connection');
    const scope = withTeam(db as never, TEAM_ID, USER_ID);
    const boardId = '22222222-1111-4111-8111-222222222222';
    const taskId = '33333333-1111-4111-8111-222222222222';
    await pg.exec(`insert into integration_selections(integration_id,selection_kind,external_id) values ('${integration.id}','linear.team','engineering');
      insert into boards(id,team_id,name,is_shared,created_by) values ('${boardId}','${TEAM_ID}','Work',true,'${USER_ID}');
      insert into entities(id,team_id,type,canonical_name,status,metadata) values ('${taskId}','${TEAM_ID}','task','Original local title','todo','{"integration_provider":"linear","integration_external_id":"issue-A"}');`);
    const { linearProvider } = await import('#src/integrations/providers/linear.js');
    const handle = linearProvider.handleWebhook?.bind(linearProvider);
    if (!handle) throw new Error('Expected Linear webhook handler');
    const write = async (
      data: Record<string, unknown>,
      type = 'Issue',
      visibility: 'team' | 'private' = 'team',
      action = 'update',
    ) => {
      const result = await handle({
        integration,
        payload: { type, action, updatedFrom: { stateId: 'old' }, data },
      });
      const events = Array.isArray(result) ? result : result.events;
      await writeIntegrationEvents({
        db: db as never,
        integration,
        events: events.map((evt) => ({ ...evt, visibility })),
      });
    };
    const issue = {
      id: 'issue-A',
      identifier: 'ENG-1',
      title: 'New upstream title',
      url: 'https://linear.app/example/issue/ENG-1',
      team: { id: 'engineering', key: 'ENG', name: 'Engineering' },
      state: { type: 'started', name: 'In Progress' },
      updatedAt: '2026-06-01T10:00:00Z',
    };
    await write(issue);
    await write({ ...issue, id: 'issue-B', identifier: 'ENG-2', title: 'New task' });
    await write({ ...issue, id: 'issue-private', title: 'Private issue' }, 'Issue', 'private');
    await write({ ...issue, id: 'issue-X', team: { id: 'sales', key: 'S', name: 'Sales' } });
    await write(
      {
        id: 'comment',
        body: 'Reviewed',
        updatedAt: issue.updatedAt,
        issue: { id: issue.id, identifier: issue.identifier, title: issue.title },
      },
      'Comment',
    );
    expect((await scope.boards.getBoard(boardId))?.items).toHaveLength(0);
    const config = {
      integrationId: integration.id,
      resource: 'engineering',
      boardId,
      issues: true,
      merges: false,
      projectId: null,
      history: false,
      stageLanes: {},
    };
    const preview = await scope.boardImports.preview(config);
    expect(preview.rows[0]).toMatchObject({
      matched: { id: taskId, name: 'Original local title', status: 'todo' },
      nextStatus: 'doing',
    });
    expect(preview.rows.map(({ key, action, target }) => ({ key, action, target }))).toEqual([
      { key: 'issue:issue-A', action: 'Link to existing', target: taskId },
      { key: 'issue:issue-B', action: 'Create', target: null },
    ]);
    expect((await scope.objects.getObject(taskId))?.status).toBe('todo');
    await scope.boardImports.confirm(config, preview.revision, {});
    expect((await scope.boards.getBoard(boardId))?.items).toHaveLength(2);
    expect((await scope.objects.getObject(taskId))?.status).toBe('doing');
    const latest = {
      ...issue,
      state: { type: 'completed', name: 'Done' },
      updatedAt: '2026-06-02T10:00:00Z',
    };
    await write(latest);
    await write(latest);
    await write(issue);
    expect((await scope.objects.getObject(taskId))?.status).toBe('done');
    const [link] = await scope.boardImports.ownership({ entityId: taskId });
    expect(link).toMatchObject({
      provider: 'linear',
      field: 'status',
      url: issue.url,
      state: 'active',
    });
    if (!link) throw new Error('Expected status link');
    const moved = {
      ...latest,
      team: { id: 'sales', key: 'SAL', name: 'Sales' },
      updatedAt: '2026-06-02T11:00:00Z',
    };
    await write(moved);
    expect((await scope.objects.getObject(taskId))?.statusSource).toBeUndefined();
    expect((await scope.boardImports.preview(config)).rows.map((r) => r.key)).not.toContain(
      'issue:issue-A',
    );
    await write(issue);
    expect((await scope.objects.getObject(taskId))?.statusSource).toBeUndefined();
    await write({ ...latest, updatedAt: '2026-06-02T12:00:00Z' });
    expect((await scope.objects.getObject(taskId))?.statusSource).toMatchObject({
      provider: 'linear',
    });
    // Separate admins authorize each board. Move the same issue both ways to
    // exercise destination-first and source-first processing across those authors.
    const salesBoard = '44444444-1111-4111-8111-222222222222';
    await pg.exec(`update team_members set role='admin' where team_id='${TEAM_ID}' and user_id='${USER_B_ID}';
      insert into integration_selections(integration_id,selection_kind,external_id) values ('${integration.id}','linear.team','sales');
      insert into boards(id,team_id,name,is_shared,created_by) values ('${salesBoard}','${TEAM_ID}','Sales',true,'${USER_B_ID}');`);
    const salesScope = withTeam(db as never, TEAM_ID, USER_B_ID);
    const salesConfig = { ...config, resource: 'sales', boardId: salesBoard };
    const salesPreview = await salesScope.boardImports.preview(salesConfig);
    await salesScope.boardImports.confirm(salesConfig, salesPreview.revision, {});
    await write({ ...moved, state: issue.state, updatedAt: '2026-06-02T12:10:00Z' });
    expect(
      (await salesScope.boards.getBoard(salesBoard))?.items.some(
        (item) => item.entityId === taskId,
      ),
    ).toBe(true);
    expect((await scope.objects.getObject(taskId))?.status).toBe('doing');
    await write({ ...latest, updatedAt: '2026-06-02T12:20:00Z' });
    await write(moved);
    expect((await scope.objects.getObject(taskId))?.status).toBe('done');
    expect(
      (await scope.boardImports.ownership({ entityId: taskId }))
        .filter((item) => item.state === 'active')
        .map((item) => item.id),
    ).toEqual([link.id]);
    await write({ ...latest, updatedAt: '2026-06-02T13:00:00Z' }, 'Issue', 'team', 'remove');
    expect((await scope.objects.getObject(taskId))?.statusSource).toBeUndefined();
    await scope.boardImports.unlink(link.id);
    await write({
      ...latest,
      state: { type: 'canceled', name: 'Cancelled' },
      updatedAt: '2026-06-03T10:00:00Z',
    });
    expect((await scope.objects.getObject(taskId))?.status).toBe('done');
    expect((await scope.objects.getObject(taskId))?.statusSource).toBeUndefined();
    const newTask = (await scope.boards.getBoard(boardId))?.items.find(
      (item) => item.entityId !== taskId,
    );
    if (!newTask?.entityId) throw new Error('Expected imported task');
    expect((await scope.objects.getObject(newTask.entityId))?.statusSource).toMatchObject({
      provider: 'linear',
    });
    await scope.boards.archiveBoard(boardId);
    expect((await scope.objects.getObject(newTask.entityId))?.statusSource).toBeUndefined();
    const replacementBoard = '55555555-1111-4111-8111-222222222222';
    await pg.exec(
      `insert into boards(id,team_id,name,is_shared,created_by) values ('${replacementBoard}','${TEAM_ID}','Replacement',true,'${USER_ID}')`,
    );
    const replacementConfig = { ...config, boardId: replacementBoard };
    const replacementPreview = await scope.boardImports.preview(replacementConfig);
    await scope.boardImports.confirm(replacementConfig, replacementPreview.revision, {});
    expect((await scope.objects.getObject(newTask.entityId))?.statusSource).toMatchObject({
      provider: 'linear',
    });
    await scope.integrations.deleteIntegration(integration.id);
    expect((await scope.boardImports.options()).sources).toHaveLength(0);
    expect((await scope.objects.getObject(newTask.entityId))?.statusSource).toBeUndefined();
    await scope.objects.updateObject(
      newTask.entityId,
      { status: 'done' },
      { kind: 'user', userId: USER_ID },
    );
    expect((await scope.boards.getBoard(replacementBoard))?.items).toHaveLength(2);
  });

  async function githubImportFixture() {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        externalAccountId: '55',
        displayName: 'GitHub',
      })
      .returning();
    if (!integration) throw new Error('Missing test integration');
    const scope = withTeam(db as never, TEAM_ID, USER_ID);
    const boardId = '22222222-1111-4111-8111-222222222222',
      projectId = '33333333-1111-4111-8111-222222222222';
    await pg.exec(`insert into integration_selections(integration_id,selection_kind,external_id) values ('${integration.id}','github.repo','example/app');
      insert into boards(id,team_id,name,is_shared,created_by) values ('${boardId}','${TEAM_ID}','Work',false,'${USER_ID}');
      insert into entities(id,team_id,type,canonical_name) values ('${projectId}','${TEAM_ID}','project','Application');
      insert into entities(team_id,type,canonical_name) values ('${TEAM_ID}','task','Fix sync');`);
    const config = {
      integrationId: integration.id,
      boardId,
      resource: 'example/app',
      projectId,
      issues: true,
      merges: true,
      history: true,
      stageLanes: {},
    };
    const write = (
      n: number,
      action: string,
      serial: number,
      closes: string[] = [],
      visibility: 'team' | 'private' = 'team',
    ) => {
      const pr = action.startsWith('pr.'),
        date = new Date(1790000000000 + serial);
      return writeIntegrationEvents({
        db: db as never,
        integration,
        events: [
          {
            provider: 'github',
            eventType: action,
            signalClass: 'captured_work',
            eventClass: 'work_record',
            visibility,
            occurredAt: date,
            dedupKey: `github:${n}:${serial}`,
            externalObjectId: 'example/app#' + String(n),
            contentText: n === 1 ? 'Fix sync' : 'Merged work ' + String(n),
            extra: {
              github: {
                repo: 'example/app',
                id: String(n),
                number: n,
                type: pr ? 'pull_request' : 'issue',
                state: action === 'issue.reopened' ? 'open' : 'closed',
                title: n === 1 ? 'Fix sync' : 'Merged work ' + String(n),
                url: 'https://github.com/example/app/' + (pr ? 'pull/' : 'issues/') + String(n),
                merged_at: action === 'pr.merged' ? date.toISOString() : null,
                closing_issues: closes,
                state_reason: action === 'issue.closed' && serial === 7 ? 'not_planned' : null,
              },
            },
          },
        ],
      });
    };
    return { write, scope, config, boardId, projectId };
  }

  it('connects an imported task, incident, PR, chat and timestamped possible discussion with scoped evidence', async () => {
    const { scope, boardId } = await githubImportFixture();
    const insert = async (
      source: 'integration' | 'telegram' | 'meeting',
      contentText: string,
      sourceMetadata: Record<string, unknown>,
      visibility: 'team' | 'private' = 'team',
    ) => {
      const [event] = await db
        .insert(rawEvents)
        .values({
          teamId: TEAM_ID,
          source,
          contentText,
          sourceMetadata,
          visibility,
          authorUserId: USER_ID,
          visibilityOwnerUserId: visibility === 'private' ? USER_ID : null,
        })
        .returning({ id: rawEvents.id });
      if (!event) throw new Error('Missing event');
      return event.id;
    };
    const linear = {
      provider: 'linear',
      external_object_id: 'issue-a',
      linear: {
        kind: 'issue',
        identifier: 'ENG-42',
        url: 'https://linear.app/example/issue/ENG-42',
      },
    };
    const issue = await insert('integration', 'Linear ENG-42: Checkout crash', linear);
    const url = 'https://github.com/example/app/pull/17';
    const sentry = await insert('integration', 'Sentry issue APP-99', {
      provider: 'sentry',
      external_object_id: 'incident-a',
      sentry_issue_id: '123',
      sentry_short_id: 'APP-99',
      external_url: 'https://example.sentry.io/issues/123/',
    });
    const pr = await insert('integration', 'Merged the fix for ENG-42 and APP-99', {
      provider: 'github',
      external_object_id: 'example/app#17',
      github: { type: 'pull_request', url },
    });
    const chat = await insert('telegram', 'Shipped ' + url, {});
    const privateChat = await insert('telegram', 'Personal discussion ' + url, {}, 'private');
    const nearMiss = await insert('telegram', 'Another fix ' + url + '0', {});
    const meeting = await insert('meeting', 'A captured discussion', {});
    const task = await scope.objects.createObject({
      type: 'task',
      canonicalName: 'Checkout crash',
      actor: { kind: 'user', userId: USER_ID },
    });
    await pg.exec(`with r as (insert into board_import_rules(team_id,authorized_by,provider,external_account_id,resource_id,board_id)
      values ('${TEAM_ID}','${USER_ID}','linear','org','eng','${boardId}') returning id)
      insert into board_import_links(team_id,rule_id,record_key,entity_id,field,state,source_at,source_event_id)
      select '${TEAM_ID}',id,'issue:issue-a','${task.id}','status','active',now(),'${issue}' from r;
      with m as (insert into meetings(team_id,platform,meeting_url) values ('${TEAM_ID}','meet','https://meet.google.com/example') returning id)
      insert into meeting_transcript_chunks(meeting_id,team_id,text,start_ms,end_ms,raw_event_id)
      select id,'${TEAM_ID}','We saw the crash during checkout yesterday',65000,71000,'${meeting}' from m`);
    expect((await scope.timeline.resolveEvidenceObjectIds([chat])).objectIds).toContain(task.id);
    expect(await scope.timeline.importTargets([issue], true)).toEqual([]);
    const detail = await scope.objects.getObject(task.id);
    const events = detail?.connectedWork.timelineEvents ?? [];
    expect(events.find((e) => e.id === pr)?.reason).toBe('References ENG-42');
    expect(events.find((e) => e.id === chat)?.reason).toBe('References ' + url);
    expect(events.find((e) => e.id === sentry)?.reason).toContain('APP-99');
    expect(events.find((e) => e.id === meeting)).toMatchObject({
      reason: 'Possible discussion · matching wording',
      startMs: 65000,
      contentText: 'We saw the crash during checkout yesterday',
    });
    expect(events.some((e) => e.id === nearMiss)).toBe(false);
    const { buildEvidencePack } = await import('#src/evidence-pack/index.js');
    const packScope = withTeam(db as never, TEAM_ID, USER_ID, {
      qdrantStoredEventSearch: () => Promise.resolve([]),
    });
    for (const purpose of ['answer', 'proposal'] as const) {
      const pack = await buildEvidencePack(packScope, { purpose, anchorRawEventIds: [issue] });
      expect(
        pack.items.find((item) => item.rawEventId === chat)?.relationshipSignals,
      ).toContainEqual({
        kind: 'work_reference',
        strength: 'structured',
        reason: 'References ' + url,
      });
      expect(pack.items.some((item) => item.rawEventId === privateChat)).toBe(purpose === 'answer');
      expect(pack.items.some((item) => item.rawEventId === meeting)).toBe(false);
    }
    await insert('integration', 'Linear ENG-42: Unrelated', {
      ...linear,
      external_object_id: 'issue-b',
      linear: { ...linear.linear, url: 'https://linear.app/other/issue/ENG-42' },
    });
    const ambiguous = await scope.timeline.relatedWork([issue], false);
    expect(ambiguous.some((e) => e.id === pr)).toBe(false);
  });

  it('reports conflicting ownership and offers a separate task', async () => {
    const { write, scope, config } = await githubImportFixture();
    await write(1, 'issue.closed', 1);
    const first = await scope.boardImports.preview(config);
    const task = first.rows[0]?.candidates[0];
    if (!task) throw new Error('Missing match');
    await scope.boardImports.confirm(config, first.revision, { 'issue:1': task.id });
    await scope.objects.updateObject(
      task.id,
      { aliases: ['Merged work 2'] },
      { kind: 'user', userId: USER_ID },
    );
    await write(2, 'issue.reopened', 2);
    const conflict = await scope.boardImports.preview(config);
    expect(conflict.rows.find((row) => row.key === 'issue:2')).toMatchObject({
      action: 'Review possible matches',
      reason: 'Fix sync already has a synced status',
      createOption: 'separate',
      candidates: [],
    });
    expect(
      await scope.boardImports.confirm(config, conflict.revision, { 'issue:2': task.id }),
    ).toMatchObject({ waiting: 1 });
    expect((await scope.objects.getObject(task.id))?.status).toBe('done');
    const alternative = await scope.objects.createObject({
      type: 'task',
      canonicalName: 'Another fix',
      actor: { kind: 'user', userId: USER_ID },
    });
    const search = await scope.boardImports.preview({
      ...config,
      matchSearch: { 'issue:2': 'fix' },
    });
    expect(search.rows.find((row) => row.key === 'issue:2')?.candidates.map((c) => c.id)).toEqual([
      alternative.id,
    ]);
    expect(
      await scope.boardImports.confirm(config, conflict.revision, { 'issue:2': 'create' }),
    ).toMatchObject({ waiting: 0 });
  });

  it('creates one completed task for a merge with verified closing issues outside the import', async () => {
    const { write, scope, config, boardId } = await githubImportFixture();
    const mergesOnly = { ...config, issues: false };
    await write(8, 'issue.closed', 1);
    await write(9, 'pr.merged', 2, ['issue:8']);
    const preview = await scope.boardImports.preview(mergesOnly);
    expect(preview.rows).toMatchObject([{ key: 'pr:9', createOption: 'completed' }]);
    expect(
      await scope.boardImports.confirm(mergesOnly, preview.revision, { 'pr:9': 'create' }),
    ).toMatchObject({ waiting: 0 });
    const again = await scope.boardImports.preview(mergesOnly);
    await scope.boardImports.confirm(mergesOnly, again.revision, {});
    const board = await scope.boards.getBoard(boardId);
    expect(board?.items.map((item) => item.object.status)).toEqual(['done']);
  });

  it('keeps earlier cards from a sync batch when a later record fails to import', async () => {
    const { scope, config, boardId } = await githubImportFixture();
    const preview = await scope.boardImports.preview(config);
    await scope.boardImports.confirm(config, preview.revision, {});
    await pg.exec(`create function fail_second_issue() returns trigger language plpgsql as $$
      begin
        if new.canonical_name = 'Second issue' then raise exception 'import failed'; end if;
        return new;
      end $$;
      create trigger fail_second_issue before insert on entities
        for each row execute function fail_second_issue();`);
    const [integration] = await db.select().from(integrations);
    if (!integration) throw new Error('Missing test integration');
    const issue = (n: number, title: string) => ({
      provider: 'github',
      eventType: 'issue.reopened',
      signalClass: 'captured_work' as const,
      eventClass: 'work_record' as const,
      visibility: 'team' as const,
      occurredAt: new Date(1790000000000 + n),
      dedupKey: `github:batch:${n}`,
      externalObjectId: 'example/app#' + String(n),
      contentText: title,
      extra: {
        github: {
          repo: 'example/app',
          id: String(n),
          number: n,
          type: 'issue',
          state: 'open',
          title,
          url: 'https://github.com/example/app/issues/' + String(n),
          merged_at: null,
          closing_issues: [],
          state_reason: null,
        },
      },
    });
    await expect(
      writeIntegrationEvents({
        db: db as never,
        integration,
        events: [issue(11, 'First issue'), issue(12, 'Second issue')],
      }),
    ).rejects.toThrow('Second issue');
    const board = await scope.boards.getBoard(boardId);
    expect(board?.items.map((item) => item.object.canonicalName)).toEqual(['First issue']);
  });

  it('syncs GitHub issues and merged work and releases status when source visibility narrows', async () => {
    const { write, scope, config, boardId, projectId } = await githubImportFixture();
    await write(1, 'issue.closed', 1);
    await write(2, 'pr.merged', 2, ['issue:1']);
    expect(
      (await scope.boardImports.preview({ ...config, history: false })).rows.map((row) => row.key),
    ).toEqual(['issue:1']);
    const preview = await scope.boardImports.preview(config);
    const task = preview.rows.find((r) => r.key === 'issue:1')?.candidates[0];
    if (!task) throw new Error('Expected existing task in preview');
    await scope.boardImports.confirm(config, preview.revision, { 'issue:1': task.id });
    const member = withTeam(db as never, TEAM_ID, USER_B_ID);
    expect((await member.objects.getObject(task.id))?.statusSource).toBe('locked');
    expect(
      (await member.objects.listObjects({ type: 'task' })).find((row) => row.id === task.id)
        ?.statusSource,
    ).toBe('locked');
    expect(await member.boardImports.ownership({ entityId: task.id })).toEqual([]);
    const issueLookup = { provider: 'github', externalObjectId: 'example/app#1' };
    expect((await scope.integrations.getIntegrationResource(issueLookup))?.entity?.id).toBe(
      task.id,
    );
    expect((await member.integrations.getIntegrationResource(issueLookup))?.entity).toBeNull();
    await write(3, 'pr.merged', 3);
    await write(3, 'pr.merged', 3);
    await write(4, 'pr.closed', 4);
    await write(5, 'pr.merged', 5, [], 'private');
    expect((await scope.boards.getBoard(boardId))?.items).toHaveLength(2);
    expect(
      (await scope.boardImports.ownership({ entityId: task.id })).map((row) => row.field).sort(),
    ).toEqual(['reference', 'status']);
    expect((await scope.objects.getObject(task.id))?.status).toBe('done');
    await write(1, 'issue.reopened', 6);
    await write(1, 'issue.closed', 1);
    expect((await scope.objects.getObject(task.id))?.status).toBe('todo');
    await write(1, 'issue.closed', 7);
    expect((await scope.objects.getObject(task.id))?.status).toBe('cancelled');
    await write(9, 'pr.merged', 8, ['issue:8']);
    expect((await scope.boards.getBoard(boardId))?.items).toHaveLength(2);
    await write(8, 'issue.closed', 9);
    const updated = await scope.boards.getBoard(boardId);
    expect(updated?.items).toHaveLength(3);
    const linkedIssue = updated?.items.find(
      (item) => item.object.canonicalName === 'Merged work 8',
    );
    if (!linkedIssue) throw new Error('Expected task for the later issue');
    expect(
      (await scope.boardImports.ownership({ entityId: linkedIssue.entityId }))
        .map((link) => link.field)
        .sort(),
    ).toEqual(['reference', 'status']);
    const actor = { kind: 'user' as const, userId: USER_ID };
    const project = await scope.objects.createObject({
      type: 'project',
      canonicalName: 'Surviving project',
      actor,
    });
    await scope.objects.mergeObjects({ survivorId: project.id, mergedIds: [projectId], actor });
    const [eventId] = await write(1, 'issue.reopened', 10);
    if (!eventId) throw new Error('Expected a source event for the reopened issue');
    expect((await scope.objects.getObject(task.id))?.status).toBe('todo');
    await scope.timeline.setEventVisibility(eventId, { visibility: 'private' });
    expect((await member.objects.getObject(task.id))?.statusSource).toBeUndefined();
    expect(
      (await member.boardImports.ownership({ entityId: task.id })).some(
        (link) => link.field === 'status',
      ),
    ).toBe(false);
    await scope.objects.updateObject(task.id, { status: 'in_progress' }, actor);
    await write(1, 'issue.closed', 11, [], 'private');
    expect((await scope.objects.getObject(task.id))?.status).toBe('in_progress');
    const [sharedEventId] = await write(1, 'issue.closed', 12);
    expect((await scope.objects.getObject(task.id))?.status).toBe('done');
    expect(
      (await scope.boardImports.ownership({ entityId: task.id })).find(
        (link) => link.field === 'status',
      )?.state,
    ).toBe('active');
    if (!sharedEventId) throw new Error('Expected the team-visible close event');
    await scope.timeline.setEventVisibility(sharedEventId, {
      visibility: 'specific_users',
      visibilityUserIds: [USER_B_ID],
    });
    await scope.objects.updateObject(task.id, { status: 'todo' }, actor);
    expect((await scope.objects.getObject(task.id))?.status).toBe('todo');
  });

  it('does not write specific_users without user ids for per-event overrides', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:test:1',
          provider: 'github',
          externalObjectId: 'repo#1',
          eventType: 'test',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'specific override without ids',
          visibility: 'specific_users',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(row?.visibility).toBe('team');
    expect(row?.visibilityUserIds).toBeNull();
  });

  it('falls back to team visibility for specific_users defaults without user ids', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-default-specific',
        visibilityDefault: 'specific_users',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:test:default-specific',
          provider: 'github',
          externalObjectId: 'repo#default-specific',
          eventType: 'test',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'specific default without ids',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(row?.visibility).toBe('team');
    expect(row?.visibilityUserIds).toBeNull();
  });

  it('uses event-level visibility user ids for specific_users overrides', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-specific',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:test:2',
          provider: 'github',
          externalObjectId: 'repo#2',
          eventType: 'test',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'specific override with ids',
          visibility: 'specific_users',
          visibilityUserIds: [USER_B_ID],
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(row?.visibility).toBe('specific_users');
    expect(row?.visibilityUserIds).toEqual([USER_B_ID]);
  });

  it('tombstones only the deleted Monday update conversation without rewriting its raw source', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday.com',
        externalAccountId: 'acct-conversation-tombstone',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const createdAt = new Date('2026-06-20T10:05:00Z');
    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:update:item-1:update-1:created',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'update-1',
          eventType: 'update.observed',
          occurredAt: createdAt,
          contentText: 'Monday update on Acme renewal: private negotiation detail',
          extra: {
            monday_update_id: 'update-1',
            monday_conversation_kind: 'update',
          },
        },
        {
          dedupKey: 'monday:reply:item-1:update-1:reply-1:created',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'reply-1',
          eventType: 'reply.observed',
          occurredAt: createdAt,
          contentText: 'Monday reply on Acme renewal: acknowledgement',
          extra: {
            monday_update_id: 'update-1',
            monday_reply_id: 'reply-1',
            monday_conversation_kind: 'reply',
          },
        },
        {
          dedupKey: 'monday:update:item-1:update-2:created',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'update-2',
          eventType: 'update.observed',
          occurredAt: createdAt,
          contentText: 'Monday update on Acme renewal: keep me',
          extra: {
            monday_update_id: 'update-2',
            monday_conversation_kind: 'update',
          },
        },
      ],
    });

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:webhook:delete-update-1',
          provider: 'monday',
          externalObjectId: 'item-1:update:update-1',
          externalEventId: 'delete-update-1',
          eventType: 'update.deleted',
          occurredAt: new Date('2026-06-20T10:07:00Z'),
          contentText: 'Monday update deleted on Acme renewal',
          extra: { monday_update_id: 'update-1' },
          sourceTombstone: {
            kind: 'monday_conversation',
            updateId: 'update-1',
            reason: 'monday_update_deleted_at_source',
          },
        },
      ],
    });

    const rows = await db.select().from(rawEvents).orderBy(rawEvents.occurredAt);
    const deletedUpdate = rows.find(
      (row) =>
        (row.sourceMetadata as { dedup_key?: string }).dedup_key ===
        'monday:update:item-1:update-1:created',
    );
    const deletedReply = rows.find(
      (row) =>
        (row.sourceMetadata as { dedup_key?: string }).dedup_key ===
        'monday:reply:item-1:update-1:reply-1:created',
    );
    const retainedUpdate = rows.find(
      (row) =>
        (row.sourceMetadata as { dedup_key?: string }).dedup_key ===
        'monday:update:item-1:update-2:created',
    );
    const deleteAudit = rows.find(
      (row) =>
        (row.sourceMetadata as { dedup_key?: string }).dedup_key ===
        'monday:webhook:delete-update-1',
    );

    expect(deletedUpdate?.contentText).toBe(
      'Monday update on Acme renewal: private negotiation detail',
    );
    expect(deletedReply?.contentText).toBe('Monday reply on Acme renewal: acknowledgement');
    expect(deletedUpdate?.sourceMetadata).toMatchObject({
      deleted: true,
      delete_reason: 'monday_update_deleted_at_source',
    });
    expect(deletedReply?.sourceMetadata).toMatchObject({
      deleted: true,
      delete_reason: 'monday_update_deleted_at_source',
    });
    expect(retainedUpdate?.sourceMetadata).not.toMatchObject({ deleted: true });
    expect(deleteAudit?.sourceMetadata).not.toMatchObject({ deleted: true });
  });

  it('removes a retrieval-facing object summary that cites a tombstoned Monday conversation', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday.com',
        externalAccountId: 'acct-summary-tombstone',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:update:item-1:update-summary:created',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'update-summary',
          eventType: 'update.observed',
          occurredAt: new Date('2026-06-20T10:05:00Z'),
          contentText: 'Monday update: the Acme renewal is blocked on a private negotiation.',
          extra: { monday_update_id: 'update-summary' },
        },
      ],
    });
    if (!rawEventId) throw new Error('conversation insert failed');

    const [object] = await db
      .insert(entities)
      .values({ teamId: TEAM_ID, type: 'project', canonicalName: 'Acme renewal' })
      .returning();
    if (!object) throw new Error('object insert failed');
    const [fact] = await db
      .insert(facts)
      .values({
        teamId: TEAM_ID,
        rawEventId,
        statement: 'The Acme renewal is blocked on a private negotiation.',
        confidence: 1,
        modelVersion: 'test',
      })
      .returning();
    if (!fact) throw new Error('fact insert failed');
    await db.insert(factEntities).values({ factId: fact.id, entityId: object.id, role: 'subject' });
    await db.insert(objectSummaries).values({
      teamId: TEAM_ID,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'The Acme renewal is blocked on a private negotiation.',
        overviewSourceRefs: [{ kind: 'fact', id: fact.id }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'The Acme renewal is blocked on a private negotiation.',
      sourceRefs: [{ kind: 'fact', id: fact.id }],
      sourceCounts: {
        fields: 2,
        facts: 1,
        events: 1,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'test-fingerprint',
      model: 'test-summary-model',
      promptVersion: 'object-summary-v1',
      generatedAt: new Date('2026-06-20T10:06:00Z'),
    });
    const scope = withTeam(db as never, TEAM_ID, USER_ID);
    expect((await scope.objects.getObject(object.id))?.summary?.summary?.overview).toContain(
      'private negotiation',
    );

    // The writer discovers the tombstone and invalidates its summary before
    // it inserts the raw audit event. A later SQL error must roll all of that
    // work back together, rather than committing a tombstone with a stale
    // retrieval summary (or the reverse).
    await expect(
      writeIntegrationEvents({
        db: db as never,
        integration,
        events: [
          {
            dedupKey: 'monday:webhook:delete-update-summary-rolled-back',
            provider: 'monday',
            externalObjectId: 'item-1:update:update-summary',
            externalEventId: 'delete-update-summary-rolled-back',
            eventType: 'update.deleted',
            occurredAt: new Date('2026-06-20T10:06:30Z'),
            contentText: 'Monday update deleted',
            extra: { monday_update_id: 'update-summary' },
            sourceTombstone: {
              kind: 'monday_conversation',
              updateId: 'update-summary',
              reason: 'monday_update_deleted_at_source',
            },
          },
          {
            dedupKey: 'monday:invalid-visibility-rollback',
            provider: 'monday',
            externalObjectId: 'item-1',
            eventType: 'update.observed',
            occurredAt: new Date('2026-06-20T10:06:31Z'),
            contentText: 'This row deliberately fails the raw event insert.',
            visibility: 'specific_users',
            visibilityUserIds: ['not-a-uuid'],
          },
        ],
      }),
    ).rejects.toThrow();
    const [uncommittedConversation] = await db
      .select({ sourceMetadata: rawEvents.sourceMetadata })
      .from(rawEvents)
      .where(eq(rawEvents.id, rawEventId));
    expect(uncommittedConversation?.sourceMetadata).not.toMatchObject({ deleted: true });
    expect((await scope.objects.getObject(object.id))?.summary?.summary?.overview).toContain(
      'private negotiation',
    );

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:webhook:delete-update-summary',
          provider: 'monday',
          externalObjectId: 'item-1:update:update-summary',
          externalEventId: 'delete-update-summary',
          eventType: 'update.deleted',
          occurredAt: new Date('2026-06-20T10:07:00Z'),
          contentText: 'Monday update deleted',
          extra: { monday_update_id: 'update-summary' },
          sourceTombstone: {
            kind: 'monday_conversation',
            updateId: 'update-summary',
            reason: 'monday_update_deleted_at_source',
          },
        },
      ],
    });

    expect((await scope.objects.getObject(object.id))?.summary?.summary).toBeNull();
    expect(enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_ID, objectId: object.id, trigger: 'auto' },
      { delayMs: 120_000 },
    );

    // A duplicate delete audit remains a safe repair path: it re-runs the
    // idempotent invalidation even though the source row is already marked
    // deleted and the audit event is deduped.
    await db.insert(objectSummaries).values({
      teamId: TEAM_ID,
      entityId: object.id,
      status: 'ready',
      summary: {
        overview: 'Stale deleted Monday evidence must not remain retrievable.',
        overviewSourceRefs: [{ kind: 'fact', id: fact.id }],
        currentState: [],
        openQuestions: [],
        conflicts: [],
      },
      plainText: 'Stale deleted Monday evidence must not remain retrievable.',
      sourceRefs: [{ kind: 'fact', id: fact.id }],
      sourceCounts: {
        fields: 2,
        facts: 1,
        events: 1,
        notes: 0,
        relationships: 0,
        tasks: 0,
        changes: 0,
      },
      inputFingerprint: 'stale-after-tombstone',
      model: 'test-summary-model',
      promptVersion: 'object-summary-v1',
      generatedAt: new Date('2026-06-20T10:08:00Z'),
    });

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:webhook:delete-update-summary',
          provider: 'monday',
          externalObjectId: 'item-1:update:update-summary',
          externalEventId: 'delete-update-summary',
          eventType: 'update.deleted',
          occurredAt: new Date('2026-06-20T10:07:00Z'),
          contentText: 'Monday update deleted',
          extra: { monday_update_id: 'update-summary' },
          sourceTombstone: {
            kind: 'monday_conversation',
            updateId: 'update-summary',
            reason: 'monday_update_deleted_at_source',
          },
        },
      ],
    });

    expect((await scope.objects.getObject(object.id))?.summary?.summary).toBeNull();
  });

  it('removes an object summary sourced only through a Monday evidence association', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday.com',
        externalAccountId: 'acct-association-summary-tombstone',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [object] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'project',
        canonicalName: 'Association-only renewal',
        metadata: {
          integration_provider: 'monday',
          integration_external_id: 'item-association-summary',
        },
      })
      .returning();
    if (!object) throw new Error('object insert failed');

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:update:item-association-summary:update-association-summary:created',
          provider: 'monday',
          externalObjectId: 'item-association-summary',
          externalEventId: 'update-association-summary',
          eventType: 'update.observed',
          occurredAt: new Date('2026-06-20T11:00:00Z'),
          contentText: 'Monday update: the association-only renewal is blocked.',
          extra: { monday_update_id: 'update-association-summary' },
          objectMap: {
            type: 'project',
            canonicalName: 'Association-only renewal',
            externalId: 'item-association-summary',
            status: 'in_progress',
          },
        },
      ],
    });
    if (!rawEventId) throw new Error('conversation insert failed');

    const [association] = await db
      .select()
      .from(artifactEvidenceAssociations)
      .where(eq(artifactEvidenceAssociations.rawEventId, rawEventId));
    expect(association).toBeDefined();
    expect(await db.select().from(facts).where(eq(facts.rawEventId, rawEventId))).toEqual([]);
    expect(
      await db
        .select()
        .from(reconciliationOutputs)
        .where(eq(reconciliationOutputs.targetId, object.id)),
    ).toEqual([]);

    const insertReadySummary = () =>
      db.insert(objectSummaries).values({
        teamId: TEAM_ID,
        entityId: object.id,
        status: 'ready',
        summary: {
          overview: 'The association-only renewal is blocked.',
          overviewSourceRefs: [{ kind: 'timeline_event', id: rawEventId }],
          currentState: [],
          openQuestions: [],
          conflicts: [],
        },
        plainText: 'The association-only renewal is blocked.',
        sourceRefs: [{ kind: 'timeline_event', id: rawEventId }],
        sourceCounts: {
          fields: 2,
          facts: 0,
          events: 1,
          notes: 0,
          relationships: 0,
          tasks: 0,
          changes: 0,
        },
        inputFingerprint: 'association-only-summary',
        model: 'test-summary-model',
        promptVersion: 'object-summary-v1',
        generatedAt: new Date('2026-06-20T11:01:00Z'),
      });
    await insertReadySummary();

    const deleteEvent = {
      dedupKey: 'monday:webhook:delete-update-association-summary',
      provider: 'monday' as const,
      externalObjectId: 'item-association-summary:update:update-association-summary',
      externalEventId: 'delete-update-association-summary',
      eventType: 'update.deleted',
      occurredAt: new Date('2026-06-20T11:02:00Z'),
      contentText: 'Monday update deleted',
      extra: { monday_update_id: 'update-association-summary' },
      sourceTombstone: {
        kind: 'monday_conversation' as const,
        updateId: 'update-association-summary',
        reason: 'monday_update_deleted_at_source',
      },
    };
    const scope = withTeam(db as never, TEAM_ID, USER_ID);

    await writeIntegrationEvents({ db: db as never, integration, events: [deleteEvent] });

    expect((await scope.objects.getObject(object.id))?.summary?.summary).toBeNull();
    expect(enqueueObjectSummaryJob).toHaveBeenCalledWith(
      { teamId: TEAM_ID, objectId: object.id, trigger: 'auto' },
      { delayMs: 120_000 },
    );

    await insertReadySummary();
    await writeIntegrationEvents({ db: db as never, integration, events: [deleteEvent] });

    expect((await scope.objects.getObject(object.id))?.summary?.summary).toBeNull();
  });

  it('persists a Monday conversation delete for legacy rows and late stale writes in only its integration', async () => {
    const [integration, otherIntegration] = await db
      .insert(integrations)
      .values([
        {
          teamId: TEAM_ID,
          connectedByUserId: USER_ID,
          provider: 'monday',
          displayName: 'Monday primary',
          externalAccountId: 'acct-monday-primary',
          visibilityDefault: 'team',
        },
        {
          teamId: TEAM_ID,
          connectedByUserId: USER_ID,
          provider: 'monday',
          displayName: 'Monday other',
          externalAccountId: 'acct-monday-other',
          visibilityDefault: 'team',
        },
      ])
      .returning();
    if (!integration || !otherIntegration) throw new Error('integration insert failed');

    const observedAt = new Date('2026-06-20T10:05:00Z');
    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:update:item-1:legacy-update-1',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'legacy-update-1',
          eventType: 'update.observed',
          occurredAt: observedAt,
          contentText: 'Legacy immutable update body',
          // Pre-conversation-rollout rows recorded only these stable ids.
          extra: { monday_update_id: 'legacy-update-1' },
        },
        {
          dedupKey: 'monday:reply:item-1:legacy-update-1:legacy-reply-1',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'legacy-reply-1',
          eventType: 'reply.observed',
          occurredAt: observedAt,
          contentText: 'Legacy immutable reply body',
          extra: {
            monday_update_id: 'legacy-update-1',
            monday_reply_id: 'legacy-reply-1',
          },
        },
      ],
    });

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:webhook:delete-legacy-update-1',
          provider: 'monday',
          externalObjectId: 'item-1:update:legacy-update-1',
          externalEventId: 'delete-legacy-update-1',
          eventType: 'update.deleted',
          occurredAt: new Date('2026-06-20T10:06:00Z'),
          contentText: 'Monday update deleted',
          extra: { monday_update_id: 'legacy-update-1' },
          sourceTombstone: {
            kind: 'monday_conversation',
            updateId: 'legacy-update-1',
            reason: 'monday_update_deleted_at_source',
          },
        },
      ],
    });

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:update:item-1:legacy-update-1:late-sync',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'legacy-update-1',
          eventType: 'update.observed',
          occurredAt: new Date('2026-06-20T10:05:00Z'),
          contentText: 'Late stale copy must remain invisible',
          extra: { monday_update_id: 'legacy-update-1' },
        },
      ],
    });
    await writeIntegrationEvents({
      db: db as never,
      integration: otherIntegration,
      events: [
        {
          dedupKey: 'monday:update:item-1:legacy-update-1:other-integration',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'legacy-update-1',
          eventType: 'update.observed',
          occurredAt: observedAt,
          contentText: 'A separate selected Monday source must stay active',
          extra: { monday_update_id: 'legacy-update-1' },
        },
      ],
    });

    const rows = await db.select().from(rawEvents);
    const byDedupKey = new Map(
      rows.map((row) => [String((row.sourceMetadata as { dedup_key?: string }).dedup_key), row]),
    );
    expect(byDedupKey.get('monday:update:item-1:legacy-update-1')?.contentText).toBe(
      'Legacy immutable update body',
    );
    expect(byDedupKey.get('monday:update:item-1:legacy-update-1')?.sourceMetadata).toMatchObject({
      deleted: true,
    });
    expect(
      byDedupKey.get('monday:reply:item-1:legacy-update-1:legacy-reply-1')?.sourceMetadata,
    ).toMatchObject({ deleted: true });
    expect(
      byDedupKey.get('monday:update:item-1:legacy-update-1:late-sync')?.sourceMetadata,
    ).toMatchObject({ deleted: true });
    expect(
      byDedupKey.get('monday:update:item-1:legacy-update-1:other-integration')?.sourceMetadata,
    ).not.toMatchObject({ deleted: true });

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:update:item-1:legacy-update-2',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'legacy-update-2',
          eventType: 'update.observed',
          occurredAt: observedAt,
          contentText: 'Legacy update with a separately deleted reply',
          extra: { monday_update_id: 'legacy-update-2' },
        },
        {
          dedupKey: 'monday:reply:item-1:legacy-update-2:legacy-reply-2',
          provider: 'monday',
          externalObjectId: 'item-1',
          externalEventId: 'legacy-reply-2',
          eventType: 'reply.observed',
          occurredAt: observedAt,
          contentText: 'Legacy reply with a separately deleted reply',
          extra: {
            monday_update_id: 'legacy-update-2',
            monday_reply_id: 'legacy-reply-2',
          },
        },
        {
          dedupKey: 'monday:webhook:delete-legacy-reply-2',
          provider: 'monday',
          externalObjectId: 'item-1:update:legacy-update-2',
          externalEventId: 'delete-legacy-reply-2',
          eventType: 'reply.deleted',
          occurredAt: new Date('2026-06-20T10:06:00Z'),
          contentText: 'Monday reply deleted',
          extra: {
            monday_update_id: 'legacy-update-2',
            monday_reply_id: 'legacy-reply-2',
          },
          sourceTombstone: {
            kind: 'monday_conversation',
            updateId: 'legacy-update-2',
            replyId: 'legacy-reply-2',
            reason: 'monday_reply_deleted_at_source',
          },
        },
      ],
    });
    const replyDeletionRows = await db.select().from(rawEvents);
    const replyDeletionByDedupKey = new Map(
      replyDeletionRows.map((row) => [
        String((row.sourceMetadata as { dedup_key?: string }).dedup_key),
        row,
      ]),
    );
    expect(
      replyDeletionByDedupKey.get('monday:update:item-1:legacy-update-2')?.sourceMetadata,
    ).not.toMatchObject({ deleted: true });
    expect(
      replyDeletionByDedupKey.get('monday:reply:item-1:legacy-update-2:legacy-reply-2')
        ?.sourceMetadata,
    ).toMatchObject({ deleted: true, delete_reason: 'monday_reply_deleted_at_source' });
  });

  it('normalizes integration events into replay-safe reconciliation evidence and anchors', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday + Sentry',
        externalAccountId: 'acct-reconcile-shadow',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const events = [
      {
        dedupKey: 'monday:item:456:status',
        provider: 'monday',
        externalObjectId: 'board-123:item-456',
        externalEventId: 'evt-monday-1',
        eventType: 'item.status_changed',
        occurredAt: new Date('2026-06-20T09:00:00Z'),
        contentText: 'Monday item Acme implementation moved to Waiting on Customer',
        extra: {
          source_payload_ref: 's3://timeline-test/reconciliation/monday/item-456.json',
          payload_digest: 'sha256:monday-payload',
        },
        objectMap: {
          type: 'task' as const,
          canonicalName: 'Acme implementation board item',
          displayTitle: 'Acme implementation',
          externalId: 'board-123:item-456',
          status: 'in_progress' as const,
          aliases: ['ACME-IMPL'],
          url: 'https://monday.com/boards/123/pulses/456',
          metadata: { artifact_key: 'customer:acme:implementation' },
        },
      },
      {
        dedupKey: 'monday:item:999:comment',
        provider: 'monday',
        externalObjectId: 'board-123:item-999',
        externalEventId: 'evt-monday-comment-1',
        eventType: 'comment.created',
        occurredAt: new Date('2026-06-20T09:10:00Z'),
        contentText: 'Monday comment on Acme rollout notes: customer asked for rollout notes',
        extra: {
          source_payload_ref: 's3://timeline-test/reconciliation/monday/item-999-comment.json',
          payload_digest: 'sha256:monday-comment-payload',
        },
        objectMap: {
          type: 'task' as const,
          canonicalName: 'Acme rollout notes board item',
          displayTitle: 'Acme rollout notes',
          externalId: 'board-123:item-999',
          status: 'open' as const,
          metadata: { artifact_key: 'customer:acme:rollout-notes' },
        },
      },
      {
        dedupKey: 'sentry:issue:789:resolved',
        provider: 'sentry',
        signalClass: 'finding' as const,
        externalObjectId: 'issue-789',
        externalEventId: 'evt-sentry-1',
        eventType: 'issue.resolved',
        occurredAt: new Date('2026-06-20T09:05:00Z'),
        contentText: 'Sentry issue ISSUE-789 login crash resolved',
        extra: {
          source_payload_ref: 's3://timeline-test/reconciliation/sentry/issue-789.json',
          payload_digest: 'sha256:sentry-payload',
          url: 'https://sentry.example/issues/789',
        },
      },
    ];

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events,
    });
    expect(insertedIds).toHaveLength(3);
    expect(enqueueExtractJob).not.toHaveBeenCalled();
    const persisted = await db.select().from(rawEvents);
    expect(persisted).toHaveLength(3);
    for (const row of persisted) {
      const metadata = row.sourceMetadata as {
        extraction_skipped_reason?: string;
        event_type?: string;
        event_class?: string;
        signal_class?: string;
      };
      if (metadata.event_type === 'comment.created') {
        expect(metadata.extraction_skipped_reason).toBe('integration_finding_source');
        expect(metadata).toMatchObject({
          signal_class: 'finding',
          event_class: 'communication',
        });
      } else if (metadata.event_type === 'issue.resolved') {
        expect(metadata.extraction_skipped_reason).toBe('integration_finding_source');
        expect(metadata).toMatchObject({
          signal_class: 'finding',
          event_class: 'incident',
        });
      } else {
        expect(metadata.extraction_skipped_reason).toBe('integration_structured_source');
        expect(metadata).toMatchObject({
          signal_class: 'captured_work',
          event_class: 'work_record',
        });
      }
    }
    for (const rawEventId of insertedIds) {
      expect(enqueueEmbedJob).toHaveBeenCalledWith({
        scope: 'raw_event',
        teamId: TEAM_ID,
        rawEventId,
      });
    }
    expect(enqueueEmbedJob).toHaveBeenCalledTimes(3);

    const retryIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events,
    });
    expect(retryIds).toEqual([]);
    expect(enqueueExtractJob).not.toHaveBeenCalled();
    expect(enqueueEmbedJob).toHaveBeenCalledTimes(3);

    const evidenceRows = await db
      .select()
      .from(reconciliationEvidence)
      .orderBy(reconciliationEvidence.provider);
    expect(evidenceRows).toHaveLength(3);
    expect(evidenceRows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          provider: 'monday',
          externalObjectId: 'board-123:item-456',
          eventType: 'item.status_changed',
          replayState: 'full',
          sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-456.json',
          payloadDigest: 'sha256:monday-payload',
          visibility: 'team',
          visibilityOwnerUserId: USER_ID,
        }),
        expect.objectContaining({
          provider: 'monday',
          externalObjectId: 'board-123:item-999',
          eventType: 'comment.created',
          replayState: 'full',
          sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-999-comment.json',
          payloadDigest: 'sha256:monday-comment-payload',
          visibility: 'team',
          visibilityOwnerUserId: USER_ID,
        }),
        expect.objectContaining({
          provider: 'sentry',
          externalObjectId: 'issue-789',
          eventType: 'issue.resolved',
          replayState: 'full',
          sourcePayloadRef: 's3://timeline-test/reconciliation/sentry/issue-789.json',
          payloadDigest: 'sha256:sentry-payload',
        }),
      ]),
    );

    const anchors = await db.select().from(reconciliationEvidenceAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'monday:board-123:item-456',
          source: 'adapter',
        }),
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'monday:board-123:item-999',
          source: 'adapter',
        }),
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'sentry:issue-789',
          source: 'adapter',
        }),
        expect.objectContaining({
          anchorType: 'artifact_key',
          anchorValue: 'customer:acme:implementation',
          strength: 'hard',
        }),
        expect.objectContaining({
          anchorType: 'alias:task',
          anchorValue: 'acme-impl',
        }),
      ]),
    );

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          artifactClusterKind: 'customer_project',
          artifactType: 'task',
          canonicalName: 'Acme implementation',
        }),
      ]),
    );

    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toHaveLength(2);
    const lifecycleAssociation = associations.find((row) => row.role === 'lifecycle_update');
    const contextAssociation = associations.find((row) => row.role === 'related_context');
    expect(lifecycleAssociation).toMatchObject({
      role: 'lifecycle_update',
      strength: 'structured',
      associationSource: 'authoritative_provider',
      visibility: 'team',
      visibilityFloor: 'team',
      visibilityOwnerUserId: USER_ID,
      visibilityFloorOwnerUserId: USER_ID,
    });
    expect(lifecycleAssociation?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'monday',
        rawEventId: lifecycleAssociation?.rawEventId,
        sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-456.json',
      }),
    ]);
    expect(contextAssociation).toMatchObject({
      role: 'related_context',
      strength: 'structured',
      associationSource: 'hard_anchor',
      visibility: 'team',
      visibilityFloor: 'team',
      visibilityOwnerUserId: USER_ID,
      visibilityFloorOwnerUserId: USER_ID,
    });
    expect(contextAssociation?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'monday',
        rawEventId: contextAssociation?.rawEventId,
        evidenceId: evidenceRows.find((row) => row.eventType === 'comment.created')?.id,
        sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-999-comment.json',
      }),
    ]);

    const runs = await db.select().from(reconciliationRuns);
    expect(runs).toHaveLength(2);
    const directRun = runs.find((row) => row.scope === 'integration_direct_write');
    const observedRun = runs.find((row) => row.scope === 'integration_observed_association');
    expect(directRun).toMatchObject({
      teamId: TEAM_ID,
      trigger: 'raw_event',
      scope: 'integration_direct_write',
      status: 'completed',
      engineVersion: 'integration-direct-write-2026-06',
    });
    expect(observedRun).toMatchObject({
      teamId: TEAM_ID,
      trigger: 'raw_event',
      scope: 'integration_observed_association',
      status: 'completed',
      engineVersion: 'integration-observed-association-2026-06',
    });

    const outputs = await db.select().from(reconciliationOutputs);
    expect(outputs).toHaveLength(2);
    const directOutput = outputs.find((row) => row.outputKind === 'direct_write');
    const observedOutput = outputs.find((row) => row.outputKind === 'observed_association');
    expect(directOutput).toMatchObject({
      runId: directRun?.id,
      clusterId: lifecycleAssociation?.clusterId,
      outputKind: 'direct_write',
      targetKind: 'cluster_lifecycle',
      operation: 'update',
      requiresApproval: false,
      status: 'applied',
      visibility: 'team',
      visibilityOwnerUserId: USER_ID,
      visibilityFloor: 'team',
      visibilityFloorOwnerUserId: USER_ID,
    });
    expect(directOutput?.authorityDecision).toMatchObject({
      decision: 'direct_write',
      reason: 'provider_owns_external_object_state',
      provider: 'monday',
      policy_version: AUTHORITY_POLICY_VERSION,
    });
    expect(directOutput?.payload).toMatchObject({
      provider: 'monday',
      event_type: 'item.status_changed',
      object_map_external_id: 'board-123:item-456',
      object_map_status: 'in_progress',
      cluster_status: 'active',
      association_role: 'lifecycle_update',
    });
    expect(directOutput?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'monday',
        rawEventId: lifecycleAssociation?.rawEventId,
        sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-456.json',
      }),
    ]);
    expect(directOutput?.sourcePayloadRefs).toEqual([
      's3://timeline-test/reconciliation/monday/item-456.json',
    ]);

    expect(observedOutput).toMatchObject({
      runId: observedRun?.id,
      clusterId: contextAssociation?.clusterId,
      outputKind: 'observed_association',
      targetKind: 'cluster_identity',
      operation: 'link',
      requiresApproval: false,
      status: 'applied',
      visibility: 'team',
      visibilityOwnerUserId: USER_ID,
      visibilityFloor: 'team',
      visibilityFloorOwnerUserId: USER_ID,
    });
    expect(observedOutput?.authorityDecision).toMatchObject({
      decision: 'observed_association',
      reason: 'context_attached_without_canonical_state_change',
      provider: 'monday',
      policy_version: AUTHORITY_POLICY_VERSION,
    });
    expect(observedOutput?.payload).toMatchObject({
      provider: 'monday',
      event_type: 'comment.created',
      integration_id: integration.id,
      external_object_id: 'board-123:item-999',
      object_map_external_id: 'board-123:item-999',
      object_map_type: 'task',
      association_role: 'related_context',
      association_source: 'hard_anchor',
      evidence_strength: 'structured',
    });
    expect(observedOutput?.sourceRefs).toEqual([
      expect.objectContaining({
        source: 'monday',
        rawEventId: contextAssociation?.rawEventId,
        sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-999-comment.json',
      }),
    ]);
    expect(observedOutput?.sourcePayloadRefs).toEqual([
      's3://timeline-test/reconciliation/monday/item-999-comment.json',
    ]);
  });

  it('canonicalizes legacy payload identity aliases on raw event metadata', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday',
        externalAccountId: 'acct-legacy-payload-aliases',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:item:legacy-aliases',
          provider: 'monday',
          externalObjectId: 'board-123:item-legacy',
          eventType: 'item.updated',
          occurredAt: new Date('2026-06-20T09:30:00Z'),
          contentText: 'Monday item Acme implementation changed owner',
          extra: {
            source_snapshot_ref: 's3://timeline-test/reconciliation/monday/item-legacy.json',
            source_payload_digest: 'sha256:legacy-digest',
            monday_board_id: 'board-123',
          },
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    const metadata = row?.sourceMetadata as Record<string, unknown> | undefined;
    expect(metadata).toMatchObject({
      source_payload_ref: 's3://timeline-test/reconciliation/monday/item-legacy.json',
      payload_digest: 'sha256:legacy-digest',
      monday_board_id: 'board-123',
    });
    expect(metadata).not.toHaveProperty('source_snapshot_ref');
    expect(metadata).not.toHaveProperty('source_payload_digest');

    const [evidence] = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, eventId));
    expect(evidence).toMatchObject({
      replayState: 'full',
      sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-legacy.json',
      payloadDigest: 'sha256:legacy-digest',
    });
  });

  it('keeps reconciliation evidence when integration queue handoff fails', async () => {
    vi.mocked(enqueueEmbedJob).mockRejectedValueOnce(new Error('redis unavailable'));
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-queue-failure',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:repo:queue-failure',
          provider: 'github',
          externalObjectId: 'timeline/repo#101',
          eventType: 'pull_request.updated',
          occurredAt: new Date('2026-06-20T09:40:00Z'),
          contentText: 'GitHub PR updated for Acme rollout',
          extra: {
            source_payload_ref: 's3://timeline-test/github/pr-101.json',
            payload_digest: 'sha256:github-pr-101',
          },
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    expect(enqueueExtractJob).not.toHaveBeenCalled();
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      teamId: TEAM_ID,
      rawEventId: eventId,
    });

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    const metadata = row?.sourceMetadata as Record<string, unknown> | undefined;
    expect(metadata?.embedding_error).toBe('enqueue failed: redis unavailable');
    expect(metadata?.embedding_failed_at).toEqual(expect.any(String));
    expect(metadata).not.toHaveProperty('extraction_failed_at');

    const [evidence] = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, eventId));
    expect(evidence).toMatchObject({
      source: 'integration',
      provider: 'github',
      replayState: 'full',
      sourcePayloadRef: 's3://timeline-test/github/pr-101.json',
      payloadDigest: 'sha256:github-pr-101',
    });
  });

  it('skips native Slack message rows for conversationally bound channels', async () => {
    await db.insert(slackWorkspaces).values({
      id: SLACK_WORKSPACE_ID,
      slackTeamId: 'T_SLACK',
      name: 'Acme Slack',
      tokenCiphertext: Buffer.from('ciphertext'),
      tokenIv: Buffer.from('iv'),
      tokenTag: Buffer.from('tag'),
    });
    await db.insert(slackConversationBindings).values({
      workspaceId: SLACK_WORKSPACE_ID,
      teamId: TEAM_ID,
      slackConversationId: 'C_BOUND',
      conversationType: 'channel',
      title: 'bound',
      boundByUserId: USER_ID,
    });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'slack',
        displayName: 'Slack',
        externalAccountId: 'T_SLACK',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const inserted = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'slack:message:T_SLACK:C_BOUND:1700000000.000100',
          provider: 'slack',
          externalObjectId: 'C_BOUND:1700000000.000100',
          externalEventId: '1700000000.000100',
          eventType: 'message.created',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'captured by conversational Slack',
          extra: {
            slack_team_id: 'T_SLACK',
            slack_channel_id: 'C_BOUND',
            slack_message_ts: '1700000000.000100',
          },
        },
        {
          dedupKey: 'slack:reaction:T_SLACK:C_BOUND:1700000000.000100:eyes',
          provider: 'slack',
          externalObjectId: 'C_BOUND:1700000000.000100',
          externalEventId: '1700000000.000100:eyes',
          eventType: 'reaction.added',
          occurredAt: new Date('2026-05-27T09:01:00Z'),
          contentText: 'Slack reaction :eyes:',
          extra: {
            slack_team_id: 'T_SLACK',
            slack_channel_id: 'C_BOUND',
            slack_message_ts: '1700000000.000100',
          },
        },
        {
          dedupKey: 'slack:file:T_SLACK:C_BOUND:1700000000.000100:F_BOUND',
          provider: 'slack',
          externalObjectId: 'F_BOUND',
          externalEventId: '1700000000.000100:F_BOUND',
          eventType: 'file.shared',
          occurredAt: new Date('2026-05-27T09:02:00Z'),
          contentText: 'Slack file shared: roadmap.pdf',
          extra: {
            slack_team_id: 'T_SLACK',
            slack_channel_id: 'C_BOUND',
            slack_message_ts: '1700000000.000100',
            slack_file_id: 'F_BOUND',
          },
        },
      ],
    });

    expect(inserted).toHaveLength(1);
    const rows = await db.select().from(rawEvents);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.contentText).toBe('Slack reaction :eyes:');
    expect(rows[0]?.sourceMetadata).toMatchObject({
      provider: 'slack',
      event_type: 'reaction.added',
    });
  });

  it('returns an empty insert result when every native Slack event belongs to a bound channel', async () => {
    await db.insert(slackWorkspaces).values({
      id: SLACK_WORKSPACE_ID,
      slackTeamId: 'T_SLACK',
      name: 'Acme Slack',
      tokenCiphertext: Buffer.from('ciphertext'),
      tokenIv: Buffer.from('iv'),
      tokenTag: Buffer.from('tag'),
    });
    await db.insert(slackConversationBindings).values({
      workspaceId: SLACK_WORKSPACE_ID,
      teamId: TEAM_ID,
      slackConversationId: 'C_BOUND',
      conversationType: 'channel',
      title: 'bound',
      boundByUserId: USER_ID,
    });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'slack',
        displayName: 'Slack',
        externalAccountId: 'T_SLACK',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const inserted = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'slack:message:T_SLACK:C_BOUND:1700000000.000100',
          provider: 'slack',
          externalObjectId: 'C_BOUND:1700000000.000100',
          externalEventId: '1700000000.000100',
          eventType: 'message.created',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'captured by conversational Slack',
          extra: {
            slack_team_id: 'T_SLACK',
            slack_channel_id: 'C_BOUND',
            slack_message_ts: '1700000000.000100',
          },
        },
      ],
    });

    expect(inserted).toEqual([]);
    await expect(db.select().from(rawEvents)).resolves.toEqual([]);
  });

  it('still enqueues extract for conversational Slack events', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'slack',
        displayName: 'Slack',
        externalAccountId: 'T_SLACK_EXTRACT',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'slack:message:T_SLACK_EXTRACT:C_FREE:1700000000.000200',
          provider: 'slack',
          externalObjectId: 'C_FREE:1700000000.000200',
          externalEventId: '1700000000.000200',
          eventType: 'message.created',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'Ship the pricing page tomorrow',
          extra: {
            slack_team_id: 'T_SLACK_EXTRACT',
            slack_channel_id: 'C_FREE',
            slack_message_ts: '1700000000.000200',
          },
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    expect(enqueueExtractJob).toHaveBeenCalledWith({
      teamId: TEAM_ID,
      rawEventId: eventId,
    });
    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(row?.sourceMetadata).not.toHaveProperty('extraction_skipped_reason');
  });

  it('does not enqueue extract for Google Drive file-change pulses', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'google_drive',
        displayName: 'Drive',
        externalAccountId: 'drive-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'google_drive:change:file-1:2026-05-27',
          provider: 'google_drive',
          externalObjectId: 'file-1',
          eventType: 'file.changed',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'Drive file "Acme MSA.pdf" (application/pdf) was modified',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    expect(enqueueExtractJob).not.toHaveBeenCalled();
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      teamId: TEAM_ID,
      rawEventId: eventId,
    });
    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(row?.sourceMetadata).toMatchObject({
      extraction_skipped_reason: 'integration_pulse_source',
      signal_class: 'pulse',
      event_class: 'artifact',
    });
  });

  it('defers extract/embed when accepted-source billing admission fails, then flushes later', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-deferred',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:deferred:1',
          provider: 'github',
          externalObjectId: 'repo#deferred',
          eventType: 'issue.opened',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'Deferred enrichment until billing resumes',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    expect(enqueueExtractJob).not.toHaveBeenCalled();
    expect(enqueueEmbedJob).not.toHaveBeenCalled();
    const [deferred] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(deferred?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });

    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const flushed = await flushDeferredAcceptedSourceEnrichment(db as never);
    expect(flushed).toBe(1);
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      teamId: TEAM_ID,
      rawEventId: eventId,
    });
    expect(enqueueExtractJob).not.toHaveBeenCalled();
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
  });

  it('meters a refused workspace once per flush instead of once per deferred row', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-refused-backlog',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const eventIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [1, 2, 3].map((n) => ({
        dedupKey: `github:refused-backlog:${n}`,
        provider: 'github',
        externalObjectId: `repo#refused-backlog-${n}`,
        eventType: 'issue.opened',
        occurredAt: new Date(`2026-05-27T09:0${n}:00Z`),
        contentText: `Deferred while metering is refused ${n}`,
      })),
    });
    expect(eventIds).toHaveLength(3);
    // Usage is available again, but this month's Free source capacity is used
    // up, so metering refuses every accepted source in the workspace.
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
      INSERT INTO billing_usage_counters (team_id, period_ym, meter_id, native_units)
      VALUES ('${TEAM_ID}', to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 'accepted_sources', 1000);
    `);

    expect(await flushDeferredAcceptedSourceEnrichment(db as never)).toBe(0);
    const rows = await db.select().from(rawEvents).where(inArray(rawEvents.id, eventIds));
    for (const row of rows) {
      expect(row.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
    }
    const checked = rows.filter(
      (row) =>
        (row.sourceMetadata as Record<string, unknown> | null)?.billing_enrichment_checked_at,
    );
    expect(checked).toHaveLength(1);
  });

  it('retries an already-metered row after a newer row in its workspace is refused', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-metered-retry',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const event = (n: number) => ({
      dedupKey: `github:metered-retry:${n}`,
      provider: 'github',
      externalObjectId: `repo#metered-retry-${n}`,
      eventType: 'issue.opened',
      occurredAt: new Date(`2026-05-27T09:0${n}:00Z`),
      contentText: `Deferred source ${n}`,
    });
    const [meteredId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event(1)],
    });
    if (!meteredId) throw new Error('event insert failed');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    // Metering succeeds, then the enqueue fails: the row stays deferred but is paid for.
    vi.mocked(enqueueEmbedJob).mockRejectedValueOnce(new Error('redis down'));
    expect(await flushDeferredAcceptedSourceEnrichment(db as never)).toBe(0);

    // The month's source capacity then runs out and a newer source is refused.
    await pg.exec(`
      UPDATE billing_usage_counters SET native_units = 1000
      WHERE team_id = '${TEAM_ID}' AND meter_id = 'accepted_sources';
      UPDATE team_billing_accounts SET billing_state = 'restricted'
      WHERE team_id = '${TEAM_ID}';
    `);
    const [refusedId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event(2)],
    });
    if (!refusedId) throw new Error('event insert failed');
    await pg.exec(`
      UPDATE team_billing_accounts SET billing_state = 'free'
      WHERE team_id = '${TEAM_ID}';
    `);

    expect(await flushDeferredAcceptedSourceEnrichment(db as never)).toBe(1);
    const [metered] = await db.select().from(rawEvents).where(eq(rawEvents.id, meteredId));
    expect(metered?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
    const [refused] = await db.select().from(rawEvents).where(eq(rawEvents.id, refusedId));
    expect(refused?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
  });

  it('keeps accepted-source enrichment deferred while AI usage is paused, then releases it', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-usage-paused',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:usage-paused:1',
          provider: 'github',
          externalObjectId: 'repo#usage-paused',
          eventType: 'issue.opened',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'Waits for Included usage before it is enriched',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');
    // The account is in good standing again, but Free Included usage is spent:
    // the source itself would be admitted while every AI job is refused.
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    await createBillingScope({
      db: db as never,
      teamId: TEAM_ID,
      userId: USER_ID,
      ensureMember: () => Promise.resolve('owner'),
    }).settle({
      operationId: 'op-ai-spent',
      meterId: 'ai',
      nativeUnits: 10_000,
      customerChargeCents: 10_000,
    });

    expect(await flushDeferredAcceptedSourceEnrichment(db as never)).toBe(0);
    expect(enqueueExtractJob).not.toHaveBeenCalled();
    expect(enqueueEmbedJob).not.toHaveBeenCalled();
    const [waiting] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(waiting?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });

    await pg.exec(`DELETE FROM billing_usage_counters WHERE team_id = '${TEAM_ID}';`);
    expect(await flushDeferredAcceptedSourceEnrichment(db as never)).toBe(1);
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      teamId: TEAM_ID,
      rawEventId: eventId,
    });
  });

  it('keeps accepted-source enrichment deferred when Redis enqueue fails', async () => {
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-enqueue-fail',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:enqueue-fail:1',
          provider: 'github',
          externalObjectId: 'repo#enqueue-fail',
          eventType: 'issue.opened',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'Enqueue fails before the deferred marker clears',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');
    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    vi.mocked(enqueueEmbedJob).mockRejectedValueOnce(new Error('redis down'));
    const flushed = await flushDeferredAcceptedSourceEnrichment(db as never);
    expect(flushed).toBe(0);
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(kept?.sourceMetadata).toMatchObject({
      billing_enrichment_deferred: true,
      embedding_error: 'enqueue failed: redis down',
    });
    const retried = await flushDeferredAcceptedSourceEnrichment(db as never);
    expect(retried).toBe(1);
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
  });

  it('recovers an imported event that was charged but never queued', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-charged-unqueued',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    vi.mocked(enqueueEmbedJob).mockRejectedValueOnce(new Error('redis down'));
    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:charged-unqueued:1',
          provider: 'github',
          externalObjectId: 'repo#charged-unqueued',
          eventType: 'issue.opened',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'Charged before the queue accepted it',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');
    const charges = () =>
      db.select().from(billingUsageLedger).where(eq(billingUsageLedger.teamId, TEAM_ID));
    expect(await charges()).toHaveLength(1);
    vi.mocked(enqueueEmbedJob).mockClear();

    expect(await flushDeferredAcceptedSourceEnrichment(db as never)).toBe(1);
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      teamId: TEAM_ID,
      rawEventId: eventId,
    });
    expect(await charges()).toHaveLength(1);
    expect(await flushDeferredAcceptedSourceEnrichment(db as never)).toBe(0);
  });

  it('does not flush deferred inbound-email rows through accepted-source enrichment', async () => {
    await pg.exec(`
      INSERT INTO raw_events (id, team_id, source, content_text, source_metadata)
      VALUES (
        '00000000-0000-4000-8000-eeeeeeeeeee1',
        '${TEAM_ID}',
        'email',
        'deferred inbound email',
        '{"billing_enrichment_deferred": true, "message_id": "deferred@example.net"}'::jsonb
      );
    `);
    const flushed = await flushDeferredAcceptedSourceEnrichment(db as never);
    expect(flushed).toBe(0);
    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.source, 'email'));
    expect(row?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: true });
  });

  it('meters an existing accepted source when a retry hits the dedup conflict', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-replay-meter',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const rawEventId = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await pg.exec(`
      INSERT INTO raw_events (id, team_id, source, content_text, source_metadata)
      VALUES (
        '${rawEventId}',
        '${TEAM_ID}',
        'integration',
        'Committed before metering',
        '{"provider":"github","dedup_key":"github:replay-meter:1","signal_class":"captured_work"}'::jsonb
      );
    `);
    const ids = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:replay-meter:1',
          provider: 'github',
          externalObjectId: 'repo#replay',
          eventType: 'issue.opened',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'Committed before metering',
        },
      ],
    });
    expect(ids).toEqual([]);
    const ledger = await db
      .select()
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.teamId, TEAM_ID));
    expect(ledger.some((row) => row.operationId === `accepted_source:${rawEventId}`)).toBe(true);
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      teamId: TEAM_ID,
      rawEventId,
    });
  });

  it('rotates past still-blocked deferred rows to flush later events', async () => {
    const blockedTeamId = '22222222-2222-2222-2222-222222222222';
    await pg.exec(`
      INSERT INTO teams (id, slug, name) VALUES ('${blockedTeamId}', 'team-blocked', 'Blocked');
      INSERT INTO team_members (team_id, user_id, role) VALUES ('${blockedTeamId}', '${USER_ID}', 'owner');
    `);
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: blockedTeamId });
    await pg.exec(`
      INSERT INTO raw_events (id, team_id, source, content_text, source_metadata)
      SELECT ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
             '${blockedTeamId}', 'integration', 'blocked ' || g,
             '{"billing_enrichment_deferred": true}'::jsonb
      FROM generate_series(1, 50) AS g;
    `);

    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-flushable',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const [flushableId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:flushable:1',
          provider: 'github',
          externalObjectId: 'repo#flushable',
          eventType: 'issue.opened',
          occurredAt: new Date('2026-05-27T10:00:00Z'),
          contentText: 'Flushable after blocked rows',
        },
      ],
    });
    if (!flushableId) throw new Error('flushable insert failed');
    await pg.exec(`
      UPDATE raw_events
      SET source_metadata = coalesce(source_metadata, '{}'::jsonb)
        || '{"billing_enrichment_deferred": true}'::jsonb
      WHERE id = '${flushableId}';
    `);

    const flushed = await flushDeferredAcceptedSourceEnrichment(db as never, 50);
    expect(flushed).toBeGreaterThanOrEqual(1);
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.id, flushableId));
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
  });

  it('keeps deferred email audio while the parent email is still billing-deferred', async () => {
    const parentId = '00000000-0000-4000-8000-0000000000a1';
    const childId = '00000000-0000-4000-8000-0000000000a2';
    const periodYm = new Date().toISOString().slice(0, 7);
    await pg.exec(`
      INSERT INTO billing_usage_counters (team_id, period_ym, meter_id, native_units, customer_charge_cents)
      VALUES ('${TEAM_ID}', '${periodYm}', 'email_units', 500, 0);
      INSERT INTO raw_events (id, team_id, source, content_text, source_metadata)
      VALUES (
        '${parentId}',
        '${TEAM_ID}',
        'email',
        'Voice memo past the email allowance',
        '{"billing_enrichment_deferred": true, "message_id": "<audio@example.net>"}'::jsonb
      );
      INSERT INTO raw_events (id, team_id, source, content_audio_url, source_metadata)
      VALUES (
        '${childId}',
        '${TEAM_ID}',
        'email',
        'audio/${TEAM_ID}/blocked.m4a',
        '{"transcription_deferred": true, "parent_event_id": "${parentId}", "audio_filename": "blocked.m4a"}'::jsonb
      );
    `);

    const flushed = await flushDeferredAudioTranscription(db as never);
    expect(flushed).toBe(0);
    expect(enqueueTranscribeJob).not.toHaveBeenCalled();
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.id, childId));
    expect(kept?.sourceMetadata).toMatchObject({ transcription_deferred: true });

    await pg.exec(`
      UPDATE raw_events
      SET source_metadata = COALESCE(source_metadata, '{}'::jsonb)
        || '{"billing_enrichment_deferred": false}'::jsonb
      WHERE id = '${parentId}';
    `);
    const admitted = await flushDeferredAudioTranscription(db as never);
    expect(admitted).toBe(1);
    expect(enqueueTranscribeJob).toHaveBeenCalledWith({
      rawEventId: childId,
      teamId: TEAM_ID,
      audioKey: `audio/${TEAM_ID}/blocked.m4a`,
    });
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.id, childId));
    expect(cleared?.sourceMetadata).toMatchObject({ transcription_deferred: false });
  });

  it('flushes deferred email audio transcription when billing can reserve again', async () => {
    const eventId = '00000000-0000-4000-8000-000000000099';
    await pg.exec(`
      INSERT INTO raw_events (id, team_id, source, content_audio_url, source_metadata)
      VALUES (
        '${eventId}',
        '${TEAM_ID}',
        'email',
        'audio/${TEAM_ID}/memo.m4a',
        '{"transcription_deferred": true, "audio_filename": "memo.m4a"}'::jsonb
      );
    `);

    const flushed = await flushDeferredAudioTranscription(db as never);
    expect(flushed).toBe(1);
    expect(enqueueTranscribeJob).toHaveBeenCalledWith({
      rawEventId: eventId,
      teamId: TEAM_ID,
      audioKey: `audio/${TEAM_ID}/memo.m4a`,
    });
    const [clearedAudio] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(clearedAudio?.sourceMetadata).toMatchObject({ transcription_deferred: false });
  });

  it('flushes deferred Slack enrichment with suggestions, then pending document extract', async () => {
    const eventId = '00000000-0000-4000-8000-0000000000b1';
    const documentId = '00000000-0000-4000-8000-0000000000b2';
    const versionId = '00000000-0000-4000-8000-0000000000b3';
    await pg.exec(`
      INSERT INTO raw_events (id, team_id, source, content_text, source_metadata)
      VALUES (
        '${eventId}',
        '${TEAM_ID}',
        'slack',
        'Slack note that was stored before allowance returned',
        '{"billing_enrichment_deferred": true}'::jsonb
      );
      INSERT INTO documents (id, team_id, file_kind, name, source_raw_event_id)
      VALUES ('${documentId}', '${TEAM_ID}', 'captured', 'notes.pdf', '${eventId}');
      INSERT INTO document_versions (
        id, team_id, document_id, version, object_key, source_event_id, processing_status
      )
      VALUES (
        '${versionId}',
        '${TEAM_ID}',
        '${documentId}',
        1,
        'documents/${TEAM_ID}/${documentId}/v1/notes.pdf',
        '${eventId}',
        'pending'
      );
    `);

    const flushed = await flushDeferredAcceptedSourceEnrichment(db as never);
    expect(flushed).toBe(1);
    expect(enqueueExtractJob).toHaveBeenCalledWith({ teamId: TEAM_ID, rawEventId: eventId });
    expect(enqueueEmbedJob).toHaveBeenCalledWith({
      scope: 'raw_event',
      teamId: TEAM_ID,
      rawEventId: eventId,
    });
    expect(enqueueSuggestionJob).toHaveBeenCalledWith({
      teamId: TEAM_ID,
      rawEventId: eventId,
      awaitExtraction: true,
    });
    expect(enqueueDocumentExtractJob).toHaveBeenCalledWith({
      documentVersionId: versionId,
      teamId: TEAM_ID,
    });
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(cleared?.sourceMetadata).toMatchObject({ billing_enrichment_deferred: false });
  });

  it('meters non-email audio before flushing a deferred transcription', async () => {
    const eventId = '00000000-0000-4000-8000-0000000000c1';
    await insertRestrictedFreeBillingAccount({ db: db as never, teamId: TEAM_ID });
    await pg.exec(`
      INSERT INTO raw_events (id, team_id, source, content_audio_url, source_metadata)
      VALUES (
        '${eventId}',
        '${TEAM_ID}',
        'slack',
        'audio/${TEAM_ID}/slack.m4a',
        '{"transcription_deferred": true}'::jsonb
      );
    `);

    const blocked = await flushDeferredAudioTranscription(db as never);
    expect(blocked).toBe(0);
    expect(enqueueTranscribeJob).not.toHaveBeenCalled();
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(kept?.sourceMetadata).toMatchObject({ transcription_deferred: true });

    await pg.exec(`
      UPDATE team_billing_accounts
      SET billing_state = 'free', spend_cap_cents = 0
      WHERE team_id = '${TEAM_ID}';
    `);
    const flushed = await flushDeferredAudioTranscription(db as never);
    expect(flushed).toBe(1);
    expect(enqueueTranscribeJob).toHaveBeenCalledWith({
      rawEventId: eventId,
      teamId: TEAM_ID,
      audioKey: `audio/${TEAM_ID}/slack.m4a`,
    });
    const ledger = await db
      .select()
      .from(billingUsageLedger)
      .where(eq(billingUsageLedger.teamId, TEAM_ID));
    expect(
      ledger.some(
        (row) =>
          row.meterId === 'accepted_sources' && row.operationId === `accepted_source:${eventId}`,
      ),
    ).toBe(true);
  });

  it('keeps deferred transcription eligible when enqueue fails', async () => {
    const eventId = '00000000-0000-4000-8000-000000000098';
    await pg.exec(`
      INSERT INTO raw_events (id, team_id, source, content_audio_url, source_metadata)
      VALUES (
        '${eventId}',
        '${TEAM_ID}',
        'email',
        'audio/${TEAM_ID}/memo-retry.m4a',
        '{"transcription_deferred": true, "audio_filename": "memo-retry.m4a"}'::jsonb
      );
    `);
    vi.mocked(enqueueTranscribeJob).mockRejectedValueOnce(new Error('redis down'));
    const flushed = await flushDeferredAudioTranscription(db as never);
    expect(flushed).toBe(0);
    const [kept] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(kept?.sourceMetadata).toMatchObject({
      transcription_deferred: true,
      transcription_error: 'enqueue failed: redis down',
    });
    const retried = await flushDeferredAudioTranscription(db as never);
    expect(retried).toBe(1);
    const [cleared] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(cleared?.sourceMetadata).toMatchObject({ transcription_deferred: false });
  });

  it('falls back to team visibility for private integration events without a connector owner', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: null,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-ownerless',
        visibilityDefault: 'private',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [eventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:test:3',
          provider: 'github',
          externalObjectId: 'repo#3',
          eventType: 'test',
          occurredAt: new Date('2026-05-27T09:00:00Z'),
          contentText: 'private default without connector owner',
        },
      ],
    });
    if (!eventId) throw new Error('event insert failed');

    const [row] = await db.select().from(rawEvents).where(eq(rawEvents.id, eventId));
    expect(row?.visibility).toBe('team');
    expect(row?.authorUserId).toBeNull();
    expect(row?.visibilityOwnerUserId).toBeNull();
  });

  it('uses objectMap as reconciliation evidence without creating workspace objects', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-object-map-evidence-only',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:pr:202:evidence-only',
          provider: 'github',
          externalObjectId: 'timborovkov/the-timeline-ai#202',
          eventType: 'pr.merged',
          occurredAt: new Date('2026-06-17T09:00:00Z'),
          contentText: 'GitHub PR timborovkov/the-timeline-ai#202 — Add cursor pagination',
          extra: {
            github: {
              type: 'pull_request',
              repo: 'timborovkov/the-timeline-ai',
              number: 202,
            },
          },
          objectMap: {
            type: 'task',
            canonicalName: 'timborovkov/the-timeline-ai#202: Add cursor pagination',
            displayTitle: 'the-timeline-ai: Add cursor pagination',
            externalId: 'timborovkov/the-timeline-ai#202',
            status: 'done',
            url: 'https://github.com/timborovkov/the-timeline-ai/pull/202',
          },
        },
      ],
    });
    expect(insertedIds).toHaveLength(1);
    const [prRow] = await db
      .select()
      .from(rawEvents)
      .where(eq(rawEvents.id, insertedIds[0] ?? ''));
    expect(prRow?.sourceMetadata).toMatchObject({
      signal_class: 'captured_work',
      event_class: 'work_record',
    });

    await expect(db.select().from(entities)).resolves.toEqual([]);

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({
      artifactClusterKind: 'task',
      artifactType: 'task',
      canonicalName: 'the-timeline-ai: Add cursor pagination',
      status: 'resolved',
      canonicalEntityId: null,
    });

    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toEqual([
      expect.objectContaining({
        rawEventId: insertedIds[0],
        role: 'lifecycle_update',
        associationSource: 'authoritative_provider',
      }),
    ]);

    const outputs = await db.select().from(reconciliationOutputs);
    expect(outputs).toEqual([
      expect.objectContaining({
        clusterId: clusters[0]?.id,
        outputKind: 'direct_write',
        targetKind: 'cluster_lifecycle',
        status: 'applied',
      }),
    ]);
  });

  it('does not promote pulse objectMap into artifact identity', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-pulse-no-object',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:workflow_run:3201:in_progress',
          provider: 'github',
          externalObjectId: 'example-org/cedar-ai#workflow_run:3201',
          eventType: 'workflow_run.in_progress',
          occurredAt: new Date('2026-06-17T09:00:00Z'),
          contentText: 'GitHub workflow "CI" #2162 on example-org/cedar-ai in_progress',
          extra: {
            github: {
              type: 'workflow_run',
              repo: 'example-org/cedar-ai',
              head_branch: 'main',
            },
          },
          objectMap: {
            type: 'other',
            canonicalName: 'example-org/cedar-ai#workflow_run:3201',
            externalId: 'example-org/cedar-ai#workflow_run:3201',
            status: 'in_progress',
          },
        },
      ],
    });
    expect(insertedIds).toHaveLength(1);
    const [row] = await db
      .select()
      .from(rawEvents)
      .where(eq(rawEvents.id, insertedIds[0] ?? ''));
    expect(row?.sourceMetadata).toMatchObject({
      event_class: 'pulse',
      signal_class: 'pulse',
    });
    await expect(db.select().from(artifactClusters)).resolves.toEqual([]);
    await expect(db.select().from(entities)).resolves.toEqual([]);
  });

  it('keeps integration output source refs stable when a raw event has multiple evidence rows', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday',
        externalAccountId: 'acct-monday-multi-evidence',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const event = {
      dedupKey: 'monday:item:456:multi-evidence',
      provider: 'monday' as const,
      externalObjectId: 'item-456',
      eventType: 'item.updated',
      occurredAt: new Date('2026-06-17T11:00:00Z'),
      contentText: 'Monday item Acme rollout moved to working on it.',
      extra: {
        source_payload_ref: 's3://timeline-test/reconciliation/monday/item-456.json',
        payload_digest: 'sha256:monday-item-456',
      },
      objectMap: {
        type: 'project' as const,
        canonicalName: 'Acme rollout',
        displayTitle: 'Acme rollout',
        externalId: 'item-456',
        status: 'in_progress' as const,
        url: 'https://monday.com/boards/1/pulses/456',
        metadata: {
          monday_record_kind: 'item',
          monday_board_id: 'board-1',
          monday_item_id: 'item-456',
        },
      },
    };

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event],
    });
    if (!rawEventId) throw new Error('raw event insert failed');

    await db.insert(reconciliationEvidence).values({
      teamId: TEAM_ID,
      rawEventId,
      source: 'integration',
      provider: 'monday',
      externalObjectId: 'item-456',
      eventType: 'item.updated',
      occurredAt: event.occurredAt,
      visibility: 'team',
      actor: {},
      contentDigest: 'digest:monday-item-456-v2',
      sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-456.json',
      payloadDigest: 'sha256:monday-item-456',
      normalizerVersion: 'test-normalizer-v2',
      dedupeKey: `evidence:${TEAM_ID}:${rawEventId}:test-normalizer-v2`,
    });

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event],
    });

    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toHaveLength(1);

    const runs = await db.select().from(reconciliationRuns);
    expect(runs).toHaveLength(1);

    const outputs = await db.select().from(reconciliationOutputs);
    expect(outputs).toHaveLength(1);
    expect(outputs[0]).toMatchObject({
      outputKind: 'observed_association',
      targetKind: 'cluster_identity',
      status: 'applied',
      sourceRefs: [
        {
          source: 'monday',
          rawEventId,
          sourcePayloadRef: 's3://timeline-test/reconciliation/monday/item-456.json',
        },
      ],
      sourcePayloadRefs: ['s3://timeline-test/reconciliation/monday/item-456.json'],
    });
  });

  it('links legacy provider-mapped entities to clusters without rewriting the object row', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'acct-existing-object-link',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [existing] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'task',
        canonicalName: 'Use cursor pagination in the task board',
        status: 'open',
        priority: 4,
        metadata: {
          integration_provider: 'github',
          integration_external_id: 'timborovkov/the-timeline-ai#202',
          user_label: 'keep me',
        },
      })
      .returning();
    if (!existing) throw new Error('object insert failed');

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:pr:202:existing-link',
          provider: 'github',
          externalObjectId: 'timborovkov/the-timeline-ai#202',
          eventType: 'pr.closed',
          occurredAt: new Date('2026-06-17T10:00:00Z'),
          contentText: 'GitHub PR timborovkov/the-timeline-ai#202 — New provider title',
          objectMap: {
            type: 'task',
            canonicalName: 'timborovkov/the-timeline-ai#202: New provider title',
            displayTitle: 'the-timeline-ai: New provider title',
            externalId: 'timborovkov/the-timeline-ai#202',
            status: 'done',
            priority: 'urgent',
            aliases: ['GH-202'],
            metadata: {
              provider_specific_key: 'do not write to entity',
            },
          },
        },
      ],
    });

    const [row] = await db.select().from(entities).where(eq(entities.id, existing.id));
    expect(row?.canonicalName).toBe('Use cursor pagination in the task board');
    expect(row?.status).toBe('open');
    expect(row?.priority).toBe(4);
    expect(row?.aliases).toEqual([]);
    expect(row?.metadata).toEqual({
      integration_provider: 'github',
      integration_external_id: 'timborovkov/the-timeline-ai#202',
      user_label: 'keep me',
    });

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toEqual([
      expect.objectContaining({
        canonicalEntityId: existing.id,
        canonicalName: 'the-timeline-ai: New provider title',
        status: 'resolved',
      }),
    ]);
  });

  it('associates Drive events with the linked Timeline object id', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-acct-linked',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [existing] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'company',
        canonicalName: 'Northstar',
        status: 'open',
        metadata: { user_label: 'keep me' },
      })
      .returning();
    if (!existing) throw new Error('object insert failed');

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: `google_drive:file:file-1:hash:comments:permissions`,
          provider: 'google_drive',
          signalClass: 'communication',
          eventClass: 'communication',
          externalObjectId: 'file-1',
          eventType: 'file.changed',
          occurredAt: new Date('2026-06-20T10:00:00Z'),
          contentText: 'Ada (resolved): Please confirm the $48k annual term.',
          extra: {
            drive: {
              name: 'SOW',
              linked_object_id: existing.id,
            },
          },
          objectMap: {
            type: 'company',
            canonicalName: 'Northstar',
            externalId: existing.id,
            displayTitle: 'SOW',
            aliases: ['file-1'],
          },
        },
      ],
    });
    expect(insertedIds).toHaveLength(1);

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toEqual([
      expect.objectContaining({
        canonicalEntityId: existing.id,
        artifactType: 'company',
        canonicalName: 'SOW',
      }),
    ]);
  });

  it('consumes extra.drive.linked_object_id when objectMap.externalId is the Drive file', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-acct-linked-extra',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [existing] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'project',
        canonicalName: 'Northstar rollout',
        status: 'open',
      })
      .returning();
    if (!existing) throw new Error('object insert failed');

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'google_drive:file:file-9:hash:comments:permissions',
          provider: 'google_drive',
          signalClass: 'communication',
          eventClass: 'communication',
          externalObjectId: 'file-9',
          eventType: 'file.changed',
          occurredAt: new Date('2026-06-20T11:00:00Z'),
          contentText: 'Pricing section changed',
          extra: { drive: { linked_object_id: existing.id } },
          objectMap: {
            type: 'project',
            canonicalName: 'Northstar rollout',
            externalId: 'file-9',
            displayTitle: 'SOW',
          },
        },
      ],
    });

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toEqual([
      expect.objectContaining({
        canonicalEntityId: existing.id,
        artifactType: 'project',
      }),
    ]);
  });

  it('stamps and refreshes Drive inheritance metadata on the file artifact anchor', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-acct-inherit-stamp',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const [existing] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'company',
        canonicalName: 'Northstar',
        status: 'open',
      })
      .returning();
    if (!existing) throw new Error('object insert failed');

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'google_drive:file:file-stamp:hash1:comments:permissions',
          provider: 'google_drive',
          signalClass: 'communication',
          eventClass: 'communication',
          externalObjectId: 'file-stamp',
          eventType: 'file.changed',
          occurredAt: new Date('2026-06-20T10:00:00Z'),
          contentText: 'First capture',
          extra: {
            drive: {
              linked_object_id: existing.id,
              inherited_from: 'folder-1',
              inherited_candidates: ['file-stamp', 'folder-1'],
              integration_id: integration.id,
            },
          },
          objectMap: {
            type: 'company',
            canonicalName: 'Northstar',
            externalId: existing.id,
            displayTitle: 'SOW',
            aliases: ['file-stamp'],
          },
        },
      ],
    });
    const first = await db
      .select()
      .from(artifactClusterAnchors)
      .where(eq(artifactClusterAnchors.anchorType, 'provider_object'));
    const firstFile = first.find((row) => row.anchorValue === 'google_drive:file-stamp');
    expect(firstFile?.metadata).toEqual({
      drive_inherited_from: 'folder-1',
      drive_inherited_candidates: ['file-stamp', 'folder-1'],
      drive_integration_id: integration.id,
    });

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'google_drive:file:file-stamp:hash2:comments:permissions',
          provider: 'google_drive',
          signalClass: 'communication',
          eventClass: 'communication',
          externalObjectId: 'file-stamp',
          eventType: 'file.changed',
          occurredAt: new Date('2026-06-20T11:00:00Z'),
          contentText: 'Moved to folder 2',
          extra: {
            drive: {
              linked_object_id: existing.id,
              inherited_from: 'folder-2',
              inherited_candidates: ['file-stamp', 'folder-2'],
              integration_id: integration.id,
            },
          },
          objectMap: {
            type: 'company',
            canonicalName: 'Northstar',
            externalId: existing.id,
            displayTitle: 'SOW',
            aliases: ['file-stamp'],
          },
        },
      ],
    });
    const refreshed = await db
      .select()
      .from(artifactClusterAnchors)
      .where(eq(artifactClusterAnchors.anchorType, 'provider_object'));
    const refreshedFile = refreshed.find((row) => row.anchorValue === 'google_drive:file-stamp');
    expect(refreshedFile?.metadata).toEqual({
      drive_inherited_from: 'folder-2',
      drive_inherited_candidates: ['file-stamp', 'folder-2'],
      drive_integration_id: integration.id,
    });
  });

  it('rebinds a moved Drive file onto the newly resolved object without moving sibling files', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-acct-file-move',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const [northstar] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'company',
        canonicalName: 'Northstar',
        status: 'open',
      })
      .returning();
    const [acme] = await db
      .insert(entities)
      .values({
        teamId: TEAM_ID,
        type: 'company',
        canonicalName: 'Acme Labs',
        status: 'open',
      })
      .returning();
    if (!northstar || !acme) throw new Error('object insert failed');
    const [source] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_ID,
        artifactType: 'company',
        canonicalName: 'Northstar',
        canonicalEntityId: northstar.id,
      })
      .returning();
    const [target] = await db
      .insert(artifactClusters)
      .values({
        teamId: TEAM_ID,
        artifactType: 'company',
        canonicalName: 'Acme Labs',
        canonicalEntityId: acme.id,
      })
      .returning();
    if (!source || !target) throw new Error('cluster insert failed');
    await db.insert(artifactClusterAnchors).values([
      {
        teamId: TEAM_ID,
        clusterId: source.id,
        anchorType: 'provider_object',
        anchorValue: 'google_drive:file-moved',
        strength: 'hard',
        metadata: {
          drive_inherited_from: 'folder-a',
          drive_inherited_candidates: ['file-moved', 'folder-a'],
        },
      },
      {
        teamId: TEAM_ID,
        clusterId: source.id,
        anchorType: 'provider_object',
        anchorValue: 'google_drive:file-other',
        strength: 'hard',
        metadata: {
          drive_inherited_from: 'folder-a',
          drive_inherited_candidates: ['file-other', 'folder-a'],
        },
      },
    ]);

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'google_drive:file:file-moved:hash:comments:permissions',
          provider: 'google_drive',
          signalClass: 'communication',
          eventClass: 'communication',
          externalObjectId: 'file-moved',
          eventType: 'file.changed',
          occurredAt: new Date('2026-06-20T12:00:00Z'),
          contentText: 'Moved into folder B',
          extra: {
            drive: {
              linked_object_id: acme.id,
              inherited_from: 'folder-b',
              inherited_candidates: ['file-moved', 'folder-b'],
              integration_id: integration.id,
            },
          },
          objectMap: {
            type: 'company',
            canonicalName: 'Acme Labs',
            externalId: acme.id,
            displayTitle: 'SOW',
            aliases: ['file-moved'],
          },
        },
      ],
    });
    expect(rawEventId).toBeDefined();

    const anchors = await db
      .select()
      .from(artifactClusterAnchors)
      .where(eq(artifactClusterAnchors.anchorType, 'provider_object'));
    expect(anchors.find((row) => row.anchorValue === 'google_drive:file-moved')?.clusterId).toBe(
      target.id,
    );
    expect(anchors.find((row) => row.anchorValue === 'google_drive:file-other')?.clusterId).toBe(
      source.id,
    );
    expect(anchors.find((row) => row.anchorValue === 'google_drive:file-moved')?.metadata).toEqual(
      expect.objectContaining({
        drive_inherited_from: 'folder-b',
        drive_inherited_candidates: ['file-moved', 'folder-b'],
      }),
    );
    const associations = await db
      .select()
      .from(artifactEvidenceAssociations)
      .where(eq(artifactEvidenceAssociations.rawEventId, rawEventId ?? ''));
    expect(associations).toEqual([expect.objectContaining({ clusterId: target.id })]);
  });

  it('does not attach a Drive event to another team object id', async () => {
    const otherTeamId = '22222222-2222-2222-2222-222222222222';
    await pg.exec(`
      INSERT INTO teams (id, slug, name) VALUES ('${otherTeamId}', 'team-b', 'Team B');
    `);
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'google_drive',
        displayName: 'Google Drive',
        externalAccountId: 'drive-acct-foreign-link',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [foreign] = await db
      .insert(entities)
      .values({
        teamId: otherTeamId,
        type: 'company',
        canonicalName: 'Other team Northstar',
        status: 'open',
      })
      .returning();
    if (!foreign) throw new Error('object insert failed');

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'google_drive:file:file-foreign:hash:comments:permissions',
          provider: 'google_drive',
          signalClass: 'communication',
          eventClass: 'communication',
          externalObjectId: 'file-foreign',
          eventType: 'file.changed',
          occurredAt: new Date('2026-06-20T12:00:00Z'),
          contentText: 'Pricing section changed',
          extra: { drive: { linked_object_id: foreign.id } },
          objectMap: {
            type: 'company',
            canonicalName: 'Northstar',
            externalId: 'file-foreign',
            displayTitle: 'SOW',
          },
        },
      ],
    });

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toEqual([
      expect.objectContaining({
        canonicalEntityId: null,
        artifactType: 'company',
      }),
    ]);
  });

  it('clusters technical evidence across Sentry and GitHub when a shared incident key appears', async () => {
    const [sentryIntegration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'sentry',
        displayName: 'Sentry',
        externalAccountId: 'sentry-acct',
        visibilityDefault: 'team',
      })
      .returning();
    const [githubIntegration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'github-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!sentryIntegration || !githubIntegration) throw new Error('integration insert failed');

    await writeIntegrationEvents({
      db: db as never,
      integration: sentryIntegration,
      events: [
        {
          dedupKey: 'sentry:issue:100:first',
          provider: 'sentry',
          externalObjectId: '100',
          eventType: 'issue.updated',
          occurredAt: new Date('2026-06-18T10:00:00Z'),
          contentText: 'Sentry issue TIMELINE-AI-100: Login fails on mobile',
          extra: {
            sentry_issue_id: '100',
            sentry_short_id: 'TIMELINE-AI-100',
          },
          objectMap: {
            type: 'incident',
            canonicalName: 'TIMELINE-AI-100: Login fails on mobile',
            displayTitle: 'Login fails on mobile',
            externalId: '100',
            status: 'open',
            aliases: ['TIMELINE-AI-100'],
          },
        },
      ],
    });

    await writeIntegrationEvents({
      db: db as never,
      integration: githubIntegration,
      events: [
        {
          dedupKey: 'github:pr:77:fix-sentry',
          provider: 'github',
          externalObjectId: 'timborovkov/the-timeline-ai#77',
          eventType: 'pr.merged',
          occurredAt: new Date('2026-06-18T11:00:00Z'),
          contentText:
            'GitHub PR timborovkov/the-timeline-ai#77 — Fix mobile login crash\n\nFixes TIMELINE-AI-100',
          extra: {
            github: {
              type: 'pull_request',
              repo: 'timborovkov/the-timeline-ai',
              number: 77,
              url: 'https://github.com/timborovkov/the-timeline-ai/pull/77',
              state: 'closed',
              merged_at: '2026-06-18T11:00:00Z',
              head: 'fix/mobile-login',
            },
          },
          objectMap: {
            type: 'task',
            canonicalName: 'timborovkov/the-timeline-ai#77: Fix mobile login crash',
            displayTitle: 'the-timeline-ai: Fix mobile login crash',
            externalId: 'timborovkov/the-timeline-ai#77',
            status: 'done',
            url: 'https://github.com/timborovkov/the-timeline-ai/pull/77',
          },
        },
      ],
    });

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.artifactClusterKind).toBe('incident');
    expect(clusters[0]?.artifactType).toBe('incident');
    expect(clusters[0]?.status).toBe('resolved');

    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toHaveLength(2);
    expect(associations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          role: 'lifecycle_update',
          associationSource: 'authoritative_provider',
        }),
        expect.objectContaining({
          role: 'blocker',
          associationSource: 'authoritative_provider',
        }),
      ]),
    );

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'sentry_short_id',
          anchorValue: 'timeline-ai-100',
        }),
        expect.objectContaining({
          anchorType: 'github_pr',
          anchorValue: 'timborovkov/the-timeline-ai#77',
        }),
      ]),
    );
  });

  it('stores Sentry release links as provider-record artifact evidence', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'sentry',
        displayName: 'Sentry',
        externalAccountId: 'sentry-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'sentry:release:acme:web:web@1.2.3',
          provider: 'sentry',
          externalObjectId: 'acme/web/release/web@1.2.3',
          eventType: 'release.created',
          occurredAt: new Date('2026-06-20T11:00:00Z'),
          contentText: 'Sentry release web@1.2.3 for web',
          extra: {
            sentry_org_slug: 'acme',
            sentry_project_slug: 'web',
            release_version: 'web@1.2.3',
            external_url: 'https://sentry.io/organizations/acme/releases/web@1.2.3/',
          },
          objectMap: {
            type: 'other',
            canonicalName: 'Sentry release web@1.2.3',
            displayTitle: 'Release web@1.2.3',
            externalId: 'acme/web/release/web@1.2.3',
            status: 'done',
            url: 'https://sentry.io/organizations/acme/releases/web@1.2.3/',
            aliases: ['web@1.2.3'],
            metadata: {
              sentry_record_kind: 'release',
              sentry_org_slug: 'acme',
              sentry_project_slug: 'web',
              release_version: 'web@1.2.3',
            },
          },
        },
      ],
    });
    if (!rawEventId) throw new Error('raw event insert failed');

    const [evidence] = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, rawEventId));
    expect(evidence).toMatchObject({
      provider: 'sentry',
      externalObjectId: 'acme/web/release/web@1.2.3',
      eventType: 'release.created',
      sourceUrl: 'https://sentry.io/organizations/acme/releases/web@1.2.3/',
    });

    const [cluster] = await db.select().from(artifactClusters);
    expect(cluster).toMatchObject({
      artifactClusterKind: 'provider_record',
      artifactType: 'other',
      canonicalName: 'Release web@1.2.3',
      status: 'resolved',
    });

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'sentry:acme/web/release/web@1.2.3',
        }),
        expect.objectContaining({
          anchorType: 'provider_external:sentry',
          anchorValue: 'acme/web/release/web@1.2.3',
        }),
        expect.objectContaining({
          anchorType: 'alias:other',
          anchorValue: 'web@1.2.3',
        }),
        expect.objectContaining({
          anchorType: 'url',
          anchorValue: 'https://sentry.io/organizations/acme/releases/web@1.2.3',
        }),
      ]),
    );

    const [association] = await db.select().from(artifactEvidenceAssociations);
    expect(association).toMatchObject({
      role: 'update',
      associationSource: 'hard_anchor',
      rawEventId,
    });

    const [output] = await db.select().from(reconciliationOutputs);
    expect(output).toMatchObject({
      outputKind: 'observed_association',
      targetKind: 'cluster_identity',
      operation: 'link',
      status: 'applied',
      clusterId: cluster?.id,
    });
    expect(output?.authorityDecision).toMatchObject({
      decision: 'observed_association',
      reason: 'context_attached_without_canonical_state_change',
      provider: 'sentry',
    });
  });

  it('stores Sentry issue links as provider-record artifacts owned by Sentry', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'sentry',
        displayName: 'Sentry',
        externalAccountId: 'sentry-acct-issue-provider-record',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'sentry:issue:timeline-ai-123:linked',
          provider: 'sentry',
          externalObjectId: 'issue-123',
          eventType: 'issue.updated',
          occurredAt: new Date('2026-06-20T11:15:00Z'),
          contentText: 'Related Sentry issue TIMELINE-AI-123 is linked to Acme rollout.',
          extra: {
            sentry_issue_id: 'issue-123',
            sentry_short_id: 'TIMELINE-AI-123',
            external_url: 'https://sentry.io/organizations/acme/issues/123/',
          },
          objectMap: {
            type: 'other',
            canonicalName: 'Sentry issue TIMELINE-AI-123',
            displayTitle: 'TIMELINE-AI-123',
            externalId: 'issue-123',
            status: 'open',
            url: 'https://sentry.io/organizations/acme/issues/123/',
            aliases: ['TIMELINE-AI-123'],
            metadata: {
              sentry_record_kind: 'issue',
              sentry_issue_id: 'issue-123',
              sentry_short_id: 'TIMELINE-AI-123',
            },
          },
        },
      ],
    });
    if (!rawEventId) throw new Error('raw event insert failed');

    const [evidence] = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, rawEventId));
    expect(evidence).toMatchObject({
      provider: 'sentry',
      externalObjectId: 'issue-123',
      eventType: 'issue.updated',
      sourceUrl: 'https://sentry.io/organizations/acme/issues/123/',
    });

    const [cluster] = await db.select().from(artifactClusters);
    expect(cluster).toMatchObject({
      artifactClusterKind: 'provider_record',
      artifactType: 'other',
      canonicalName: 'TIMELINE-AI-123',
      canonicalEntityId: null,
      status: 'open',
    });
    expect(await db.select().from(entities)).toHaveLength(0);

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'sentry:issue-123',
        }),
        expect.objectContaining({
          anchorType: 'provider_external:sentry',
          anchorValue: 'issue-123',
        }),
        expect.objectContaining({
          anchorType: 'alias:other',
          anchorValue: 'timeline-ai-123',
        }),
        expect.objectContaining({
          anchorType: 'url',
          anchorValue: 'https://sentry.io/organizations/acme/issues/123',
        }),
      ]),
    );

    const [association] = await db.select().from(artifactEvidenceAssociations);
    expect(association).toMatchObject({
      role: 'blocker',
      associationSource: 'authoritative_provider',
      rawEventId,
      clusterId: cluster?.id,
    });

    const [output] = await db.select().from(reconciliationOutputs);
    expect(output).toMatchObject({
      outputKind: 'direct_write',
      targetKind: 'cluster_lifecycle',
      operation: 'update',
      status: 'applied',
      clusterId: cluster?.id,
    });
    expect(output?.authorityDecision).toMatchObject({
      decision: 'direct_write',
      reason: 'provider_owns_external_object_state',
      provider: 'sentry',
    });
  });

  it('stores Monday item links as provider-record artifact evidence', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday',
        externalAccountId: 'monday-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:item:board-1:item-456:2026-06-20T11:00:00.000Z',
          provider: 'monday',
          externalObjectId: 'item-456',
          eventType: 'item.updated',
          occurredAt: new Date('2026-06-20T11:00:00Z'),
          contentText: 'Monday item updated: Acme rollout\nStage: Working on it',
          extra: {
            monday_board_id: 'board-1',
            monday_board_name: 'Customer Projects',
            monday_item_id: 'item-456',
            external_url: 'https://monday.com/boards/1/pulses/456',
            columns: [{ id: 'status', title: 'Stage', type: 'status', text: 'Working on it' }],
          },
          objectMap: {
            type: 'other',
            canonicalName: 'Monday item item-456: Acme rollout',
            displayTitle: 'Acme rollout',
            externalId: 'item-456',
            status: 'in_progress',
            url: 'https://monday.com/boards/1/pulses/456',
            metadata: {
              monday_record_kind: 'item',
              monday_board_id: 'board-1',
              monday_board_name: 'Customer Projects',
              monday_item_id: 'item-456',
              monday_item_name: 'Acme rollout',
            },
          },
        },
      ],
    });
    if (!rawEventId) throw new Error('raw event insert failed');

    const [evidence] = await db
      .select()
      .from(reconciliationEvidence)
      .where(eq(reconciliationEvidence.rawEventId, rawEventId));
    expect(evidence).toMatchObject({
      provider: 'monday',
      externalObjectId: 'item-456',
      eventType: 'item.updated',
      sourceUrl: 'https://monday.com/boards/1/pulses/456',
    });

    const [cluster] = await db.select().from(artifactClusters);
    expect(cluster).toMatchObject({
      artifactClusterKind: 'provider_record',
      artifactType: 'other',
      canonicalName: 'Acme rollout',
      status: 'active',
    });

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'monday:item-456',
        }),
        expect.objectContaining({
          anchorType: 'provider_external:monday',
          anchorValue: 'item-456',
        }),
        expect.objectContaining({
          anchorType: 'url',
          anchorValue: 'https://monday.com/boards/1/pulses/456',
        }),
      ]),
    );

    const [association] = await db.select().from(artifactEvidenceAssociations);
    expect(association).toMatchObject({
      role: 'related_context',
      associationSource: 'hard_anchor',
      rawEventId,
    });

    const [output] = await db.select().from(reconciliationOutputs);
    expect(output).toMatchObject({
      outputKind: 'observed_association',
      targetKind: 'cluster_identity',
      operation: 'link',
      status: 'applied',
      clusterId: cluster?.id,
    });
    expect(output?.authorityDecision).toMatchObject({
      decision: 'observed_association',
      reason: 'context_attached_without_canonical_state_change',
      provider: 'monday',
    });
  });

  it('keeps Monday item provider records separate from customer-project clusters', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday',
        externalAccountId: 'monday-acct-project-shaped-item',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:item:board-2:item-777:2026-06-20T12:00:00.000Z',
          provider: 'monday',
          externalObjectId: 'item-777',
          eventType: 'item.updated',
          occurredAt: new Date('2026-06-20T12:00:00Z'),
          contentText: 'Monday customer-project shaped item updated: Northstar rollout',
          extra: {
            monday_board_id: 'board-2',
            monday_board_name: 'Customer Projects',
            monday_item_id: 'item-777',
            external_url: 'https://monday.com/boards/2/pulses/777',
          },
          objectMap: {
            type: 'project',
            canonicalName: 'Northstar rollout',
            displayTitle: 'Northstar rollout',
            externalId: 'item-777',
            status: 'in_progress',
            url: 'https://monday.com/boards/2/pulses/777',
            metadata: {
              monday_record_kind: 'item',
              monday_board_id: 'board-2',
              monday_board_name: 'Customer Projects',
              monday_item_id: 'item-777',
              monday_item_name: 'Northstar rollout',
            },
          },
        },
      ],
    });
    if (!rawEventId) throw new Error('raw event insert failed');

    const [cluster] = await db.select().from(artifactClusters);
    expect(cluster).toMatchObject({
      artifactClusterKind: 'provider_record',
      artifactType: 'project',
      canonicalName: 'Northstar rollout',
      canonicalEntityId: null,
    });

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'monday:item-777',
        }),
        expect.objectContaining({
          anchorType: 'provider_external:monday',
          anchorValue: 'item-777',
        }),
      ]),
    );

    const [association] = await db.select().from(artifactEvidenceAssociations);
    expect(association).toMatchObject({
      rawEventId,
      role: 'related_context',
      associationSource: 'hard_anchor',
    });

    const [output] = await db.select().from(reconciliationOutputs);
    expect(output).toMatchObject({
      outputKind: 'observed_association',
      targetKind: 'cluster_identity',
      operation: 'link',
      status: 'applied',
      clusterId: cluster?.id,
    });
  });

  it('keeps Linear projects as provider records instead of Timeline customer projects', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'linear',
        displayName: 'Linear',
        externalAccountId: 'linear-acct-project-shaped-record',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const [rawEventId] = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'linear:project:project-42:2026-06-20T12:30:00.000Z',
          provider: 'linear',
          externalObjectId: 'project-42',
          eventType: 'project.started',
          occurredAt: new Date('2026-06-20T12:30:00Z'),
          contentText: 'Linear project "Northstar rollout" started',
          extra: {
            linear: {
              kind: 'project',
              url: 'https://linear.app/acme/project/project-42',
              state: 'started',
            },
          },
          objectMap: {
            type: 'project',
            canonicalName: 'Northstar rollout',
            displayTitle: 'Northstar rollout',
            externalId: 'project-42',
            status: 'in_progress',
            url: 'https://linear.app/acme/project/project-42',
            metadata: {
              linear_record_kind: 'project',
              linear_state: 'started',
            },
          },
        },
      ],
    });
    if (!rawEventId) throw new Error('raw event insert failed');

    const [cluster] = await db.select().from(artifactClusters);
    expect(cluster).toMatchObject({
      artifactClusterKind: 'provider_record',
      artifactType: 'project',
      canonicalName: 'Northstar rollout',
      canonicalEntityId: null,
    });

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'provider_object',
          anchorValue: 'linear:project-42',
        }),
        expect.objectContaining({
          anchorType: 'provider_external:linear',
          anchorValue: 'project-42',
        }),
      ]),
    );

    const [association] = await db.select().from(artifactEvidenceAssociations);
    expect(association).toMatchObject({
      rawEventId,
      role: 'related_context',
      associationSource: 'hard_anchor',
    });

    const [output] = await db.select().from(reconciliationOutputs);
    expect(output).toMatchObject({
      outputKind: 'observed_association',
      targetKind: 'cluster_identity',
      operation: 'link',
      status: 'applied',
      clusterId: cluster?.id,
    });
    expect(output?.authorityDecision).toMatchObject({
      decision: 'observed_association',
      reason: 'context_attached_without_canonical_state_change',
      provider: 'linear',
    });
  });

  it('repairs artifact evidence on duplicate webhook replay when raw event already exists', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'github-replay-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const event = {
      dedupKey: 'github:issue:911:closed',
      provider: 'github',
      externalObjectId: 'timborovkov/the-timeline-ai#911',
      eventType: 'issue.closed',
      occurredAt: new Date('2026-06-18T12:00:00Z'),
      contentText: 'GitHub issue timborovkov/the-timeline-ai#911 closed',
      extra: {
        github: {
          type: 'issue',
          repo: 'timborovkov/the-timeline-ai',
          number: 911,
        },
      },
      objectMap: {
        type: 'task',
        canonicalName: 'timborovkov/the-timeline-ai#911: Fix artifact repair',
        displayTitle: 'the-timeline-ai: Fix artifact repair',
        externalId: 'timborovkov/the-timeline-ai#911',
        status: 'done',
      },
    } as const;

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event],
    });
    expect(insertedIds).toHaveLength(1);

    await db.delete(artifactClusters);
    expect(await db.select().from(artifactEvidenceAssociations)).toHaveLength(0);
    expect(await db.select().from(artifactClusterAnchors)).toHaveLength(0);

    const replayedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event],
    });
    expect(replayedIds).toEqual([]);

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({
      canonicalName: 'the-timeline-ai: Fix artifact repair',
      status: 'resolved',
    });
    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toEqual([
      expect.objectContaining({
        rawEventId: insertedIds[0],
        role: 'lifecycle_update',
        associationSource: 'authoritative_provider',
      }),
    ]);
  });

  it('creates and repairs link artifacts from integration event text without object mappings', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'github-link-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');
    const event = {
      dedupKey: 'github:plain-link:42',
      provider: 'github',
      externalObjectId: 'acme/app#42',
      eventType: 'plain.link',
      occurredAt: new Date('2026-06-18T13:00:00Z'),
      contentText: 'Heads up: https://github.com/acme/app/pull/42?utm_source=linear',
    } as const;

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event],
    });
    expect(insertedIds).toHaveLength(1);

    await db.delete(artifactClusters);
    expect(await db.select().from(artifactEvidenceAssociations)).toHaveLength(0);

    const replayedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [event],
    });
    expect(replayedIds).toEqual([]);

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({
      artifactType: 'link',
      canonicalName: 'github.com/acme/app/pull/42',
    });
    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toEqual([
      expect.objectContaining({
        rawEventId: insertedIds[0],
        associationSource: 'structured_anchor',
      }),
    ]);
  });

  it('records artifact evidence even when workspace object mapping is skipped by a name conflict', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'github-conflict-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    await db.insert(entities).values({
      teamId: TEAM_ID,
      type: 'task',
      canonicalName: 'timborovkov/the-timeline-ai#912: Existing manual object',
      status: 'open',
      metadata: {},
    });

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:issue:912:conflict',
          provider: 'github',
          externalObjectId: 'timborovkov/the-timeline-ai#912',
          eventType: 'issue.updated',
          occurredAt: new Date('2026-06-18T12:30:00Z'),
          contentText: 'GitHub issue timborovkov/the-timeline-ai#912 updated',
          extra: {
            github: {
              type: 'issue',
              repo: 'timborovkov/the-timeline-ai',
              number: 912,
            },
          },
          objectMap: {
            type: 'task',
            canonicalName: 'timborovkov/the-timeline-ai#912: Existing manual object',
            displayTitle: 'the-timeline-ai: Existing manual object',
            externalId: 'timborovkov/the-timeline-ai#912',
            status: 'open',
          },
        },
      ],
    });
    expect(insertedIds).toHaveLength(1);

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]).toMatchObject({
      canonicalName: 'the-timeline-ai: Existing manual object',
      status: 'open',
    });

    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toEqual([
      expect.objectContaining({
        rawEventId: insertedIds[0],
        role: 'blocker',
        associationSource: 'authoritative_provider',
      }),
    ]);
    expect(associations[0]?.metadata).toMatchObject({
      external_object_id: 'timborovkov/the-timeline-ai#912',
    });

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'github_issue',
          anchorValue: 'timborovkov/the-timeline-ai#912',
        }),
      ]),
    );
  });

  it('keeps every same-object raw event as artifact evidence within one batch', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'github',
        displayName: 'GitHub',
        externalAccountId: 'github-same-object-batch',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    const insertedIds = await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'github:issue:913:opened',
          provider: 'github',
          externalObjectId: 'timborovkov/the-timeline-ai#913',
          eventType: 'issue.updated',
          occurredAt: new Date('2026-06-18T12:00:00Z'),
          contentText: 'GitHub issue timborovkov/the-timeline-ai#913 opened',
          extra: {
            github: {
              type: 'issue',
              repo: 'timborovkov/the-timeline-ai',
              number: 913,
            },
          },
          objectMap: {
            type: 'task',
            canonicalName: 'timborovkov/the-timeline-ai#913: Preserve batch evidence',
            displayTitle: 'the-timeline-ai: Preserve batch evidence',
            externalId: 'timborovkov/the-timeline-ai#913',
            status: 'open',
          },
        },
        {
          dedupKey: 'github:issue:913:closed',
          provider: 'github',
          externalObjectId: 'timborovkov/the-timeline-ai#913',
          eventType: 'issue.closed',
          occurredAt: new Date('2026-06-18T12:05:00Z'),
          contentText: 'GitHub issue timborovkov/the-timeline-ai#913 closed',
          extra: {
            github: {
              type: 'issue',
              repo: 'timborovkov/the-timeline-ai',
              number: 913,
            },
          },
          objectMap: {
            type: 'task',
            canonicalName: 'timborovkov/the-timeline-ai#913: Preserve batch evidence',
            displayTitle: 'the-timeline-ai: Preserve batch evidence',
            externalId: 'timborovkov/the-timeline-ai#913',
            status: 'done',
          },
        },
      ],
    });
    expect(insertedIds).toHaveLength(2);

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.artifactClusterKind).toBe('task');
    expect(clusters[0]?.status).toBe('resolved');

    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations.map((association) => association.rawEventId).sort()).toEqual(
      [...insertedIds].sort(),
    );
    expect(associations.map((association) => association.role).sort()).toEqual([
      'blocker',
      'lifecycle_update',
    ]);
  });

  it('clusters non-technical work artifacts with explicit artifact keys without granting authority to context', async () => {
    const [integration] = await db
      .insert(integrations)
      .values({
        teamId: TEAM_ID,
        connectedByUserId: USER_ID,
        provider: 'monday',
        displayName: 'Monday',
        externalAccountId: 'monday-acct',
        visibilityDefault: 'team',
      })
      .returning();
    if (!integration) throw new Error('integration insert failed');

    await writeIntegrationEvents({
      db: db as never,
      integration,
      events: [
        {
          dedupKey: 'monday:contract:first',
          provider: 'monday',
          externalObjectId: 'contract-item-1',
          eventType: 'item.updated',
          occurredAt: new Date('2026-06-19T10:00:00Z'),
          contentText: 'Contract tracker item: Acme master services agreement is in legal review',
          objectMap: {
            type: 'document',
            canonicalName: 'Acme master services agreement',
            externalId: 'contract-item-1',
            status: 'in_progress',
            metadata: {
              artifact_key: 'contract:acme-msa-2026',
              contract_id: 'ACME-MSA-2026',
            },
          },
        },
        {
          dedupKey: 'monday:contract:comment',
          provider: 'monday',
          externalObjectId: 'comment-2',
          eventType: 'update.created',
          occurredAt: new Date('2026-06-19T11:00:00Z'),
          contentText:
            'Legal said the Acme MSA can go out for signature after pricing appendix update',
          objectMap: {
            type: 'document',
            canonicalName: 'Acme MSA legal update',
            externalId: 'comment-2',
            status: 'open',
            metadata: {
              artifact_key: 'contract:acme-msa-2026',
            },
          },
        },
      ],
    });

    const clusters = await db.select().from(artifactClusters);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]?.artifactClusterKind).toBe('document');
    expect(clusters[0]?.artifactType).toBe('document');

    const associations = await db.select().from(artifactEvidenceAssociations);
    expect(associations).toHaveLength(2);
    expect(
      associations.some(
        (association) => association.associationSource === 'authoritative_provider',
      ),
    ).toBe(false);
    expect(associations.map((association) => association.role)).toEqual([
      'evidence_only',
      'evidence_only',
    ]);

    const anchors = await db.select().from(artifactClusterAnchors);
    expect(anchors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          anchorType: 'artifact_key',
          anchorValue: 'contract:acme-msa-2026',
        }),
        expect.objectContaining({
          anchorType: 'contract_id',
          anchorValue: 'acme-msa-2026',
        }),
      ]),
    );
  });
});
