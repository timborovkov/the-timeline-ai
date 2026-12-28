import type { PGlite } from '@electric-sql/pglite';
import type { Db } from '@timeline/db';
import { expect } from '@timeline/test-support';
import type { UIMessage } from 'ai';
import { beforeAll, beforeEach, afterAll, describe, it } from 'bun:test';
import { drizzle } from 'drizzle-orm/pglite';

import { withTeam } from '#src/team-scope.js';
import { createResettablePGliteTestDb, type ResettablePGliteTestDb } from '#src/test/pglite.js';

// Persisted chat preserves completed/pending tools and admits each approval only once.
const TEAM_A = '11111111-1111-1111-1111-111111111111';
const TEAM_B = '22222222-2222-2222-2222-222222222222';
const USER_OWNER = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const USER_MEMBER = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const USER_OTHER_TEAM = 'cccccccc-cccc-cccc-cccc-cccccccccccc';

let pg: PGlite;
let db: Db;
let testDb: ResettablePGliteTestDb;

async function seedWorkspace(target: PGlite): Promise<void> {
  await target.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES
      ('${TEAM_A}', 'team-a', 'Team A'),
      ('${TEAM_B}', 'team-b', 'Team B');

    INSERT INTO users (id, email)
    VALUES
      ('${USER_OWNER}', 'owner@test.local'),
      ('${USER_MEMBER}', 'member@test.local'),
      ('${USER_OTHER_TEAM}', 'other@test.local');

    INSERT INTO team_members (team_id, user_id, role)
    VALUES
      ('${TEAM_A}', '${USER_OWNER}', 'owner'),
      ('${TEAM_A}', '${USER_MEMBER}', 'member'),
      ('${TEAM_B}', '${USER_OTHER_TEAM}', 'owner');
  `);
}

beforeAll(async () => {
  testDb = await createResettablePGliteTestDb(seedWorkspace);
  pg = testDb.pg;
  db = drizzle(pg) as unknown as Db;
}, 60_000);
beforeEach(async () => {
  await testDb.reset();
});
afterAll(async () => {
  await testDb.close();
});
const user: UIMessage = {
  id: 'user-turn',
  role: 'user',
  parts: [{ type: 'text', text: 'Create a CRM board' }],
};
const pending: UIMessage = {
  id: 'assistant-turn',
  role: 'assistant',
  parts: [
    { type: 'text', text: 'Ready to create it.' },
    {
      type: 'tool-execute_board_create',
      toolCallId: 'call-1',
      input: { name: 'CRM' },
      state: 'approval-requested',
      approval: { id: 'approval-1' },
    },
  ],
};
function decision(approved = true): UIMessage {
  const message = structuredClone(pending);
  Object.assign(required(message.parts[1]), {
    state: 'approval-responded',
    approval: { id: 'approval-1', approved },
  });
  return message;
}
describe('chat turn persistence and approval claims', () => {
  it('saves a guarded turn idempotently and rejects stale parallel or approval writes', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession({});
    const expectedRevision = await scope.chatTurnRevision(session.id);
    const request = {
      userMessage: user,
      assistantMessage: pending,
      save: { id: 'first', expectedRevision },
    };
    expect(await scope.persistChatTurn(session.id, request)).toBe('saved');
    expect(await scope.persistChatTurn(session.id, request)).toBe('saved');
    expect(
      await scope.persistChatTurn(session.id, {
        ...request,
        assistantMessage: { ...pending, id: 'another-turn' },
        save: { id: 'second', expectedRevision },
      }),
    ).toBe('conflict');
    const beforeApproval = await scope.chatTurnRevision(session.id);
    const claim = await scope.claimChatApprovals(session.id, decision());
    expect(
      await scope.persistChatTurn(session.id, {
        ...request,
        save: { id: 'stale-approval', expectedRevision: beforeApproval },
      }),
    ).toBe('conflict');
    expect(
      await scope.persistChatTurn(session.id, {
        assistantMessage: { ...pending, id: 'newer-turn' },
      }),
    ).toBe('saved');
    const continuation = {
      assistantMessage: claim.message,
      save: { id: 'completed-approval', expectedRevision: claim.revision, replace: true },
    };
    expect(await scope.persistChatTurn(session.id, continuation)).toBe('saved');
    expect(await scope.persistChatTurn(session.id, continuation)).toBe('saved');
    expect((await scope.getChatSession(session.id))?.messages).toHaveLength(3);
  });

  it('saves the next question when the stopped answer before it lands late', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    const expectedRevision = await scope.chatTurnRevision(session.id);
    const text = (id: string, role: 'user' | 'assistant'): UIMessage => ({
      id,
      role,
      parts: [{ type: 'text', text: id }],
    });
    expect(
      await scope.persistChatTurn(session.id, {
        userMessage: text('question-1', 'user'),
        assistantMessage: text('stopped', 'assistant'),
        metadata: { interrupted: true, stopped_user_message_id: 'question-1' },
        save: { id: 'stopped-save', expectedRevision },
      }),
    ).toBe('saved');
    const next = {
      userMessage: text('question-2', 'user'),
      assistantMessage: text('answer-2', 'assistant'),
    };
    // A tab that never saw the stopped question still conflicts.
    expect(
      await scope.persistChatTurn(session.id, {
        ...next,
        save: { id: 'other-tab', expectedRevision, knownUserMessageIds: ['question-2'] },
      }),
    ).toBe('conflict');
    expect(
      await scope.persistChatTurn(session.id, {
        ...next,
        save: {
          id: 'next-save',
          expectedRevision,
          knownUserMessageIds: ['question-1', 'question-2'],
        },
      }),
    ).toBe('saved');
    const saved = await scope.getChatSession(session.id);
    expect(
      saved?.messages.map(
        (message) => (message.content as { ui_message: UIMessage }).ui_message.id,
      ),
    ).toEqual(['question-1', 'stopped', 'question-2', 'answer-2']);
  });

  it('deduplicates users and replaces continued assistant messages without losing tool results', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    await scope.persistChatTurn(session.id, { userMessage: user, assistantMessage: pending });
    const claimId = 'first-claim';
    const { message: approved } = await scope.claimChatApprovals(session.id, decision(), claimId);
    expect(approved.parts[1]).toMatchObject({
      state: 'approval-responded',
      approval: { approved: true },
    });
    const completed = structuredClone(approved);
    const key = { messageId: pending.id, toolCallId: 'call-1', claimId };
    await expect(
      scope.startChatApprovalStep(session.id, key, {
        name: 'execute_board_create',
        input: { name: 'CRM' },
      }),
    ).resolves.toEqual(expect.any(String));
    await expect(
      scope.finishChatApprovalStep(session.id, key, 'completed', {
        ok: true,
        board_id: 'created',
      }),
    ).resolves.toEqual(expect.any(String));
    Object.assign(required(completed.parts[1]), {
      state: 'output-available',
      output: { ok: true, board_id: 'created' },
    });
    completed.parts.push({ type: 'text', text: 'Created CRM.' });
    await scope.persistChatTurn(session.id, {
      userMessage: user,
      assistantMessage: completed,
      metadata: { usage: { totalTokens: 10 } },
    });
    const loaded = await scope.getChatSession(session.id);
    expect(loaded?.messages).toHaveLength(2);
    expect(loaded?.messages[1]?.content).toMatchObject({
      version: 2,
      ui_message: completed,
      usage: { totalTokens: 10 },
    });
    expect(await scope.hasCompletedChatAnswer()).toBe(true);
    await expect(scope.claimChatApprovals(session.id, decision())).rejects.toThrow(
      'Approval no longer available',
    );
  });
  it('rejects forged inputs, IDs and decisions from other users or teams', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    await scope.persistChatTurn(session.id, { userMessage: user, assistantMessage: pending });
    const forged = decision();
    Object.assign(required(forged.parts[1]), { input: { name: 'Another board' } });
    await expect(scope.claimChatApprovals(session.id, forged)).rejects.toThrow('does not match');
    const wrongId = decision();
    Object.assign(required(wrongId.parts[1]), { approval: { id: 'invented', approved: true } });
    await expect(scope.claimChatApprovals(session.id, wrongId)).rejects.toThrow('does not match');
    for (const denied of [
      withTeam(db, TEAM_A, USER_MEMBER).objects,
      withTeam(db, TEAM_B, USER_OTHER_TEAM).objects,
    ]) {
      await expect(denied.claimChatApprovals(session.id, decision())).rejects.toThrow(
        'Session not found',
      );
      await expect(
        denied.persistChatTurn(session.id, { assistantMessage: pending }),
      ).rejects.toThrow('Session not found');
    }
    expect(
      (await scope.claimChatApprovals(session.id, decision(false))).message.parts[1],
    ).toMatchObject({
      approval: { approved: false },
    });
  });
  it('returns the newest saved memory summary only to the session owner', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    expect(await scope.latestChatMemorySummary(session.id)).toBeNull();
    const answer = (id: string): UIMessage => ({
      id,
      role: 'assistant',
      parts: [{ type: 'text', text: 'Noted.' }],
    });
    await scope.persistChatTurn(session.id, {
      userMessage: user,
      assistantMessage: answer('first-answer'),
      metadata: { memory_summary: { summary: 'older', coversThroughMessageId: 'a' } },
    });
    await scope.persistChatTurn(session.id, {
      userMessage: { ...user, id: 'second-user' },
      assistantMessage: answer('second-answer'),
      metadata: { memory_summary: { summary: 'newer', coversThroughMessageId: 'b' } },
    });
    await scope.persistChatTurn(session.id, {
      userMessage: { ...user, id: 'third-user' },
      assistantMessage: answer('third-answer'),
    });

    expect(await scope.latestChatMemorySummary(session.id)).toEqual({
      summary: 'newer',
      coversThroughMessageId: 'b',
    });
    expect(
      await withTeam(db, TEAM_A, USER_MEMBER).objects.latestChatMemorySummary(session.id),
    ).toBeNull();
    await expect(
      withTeam(db, TEAM_B, USER_OTHER_TEAM).objects.latestChatMemorySummary(session.id),
    ).resolves.toBeNull();
  });
  it('rejects approvals superseded by a newer turn', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    await scope.persistChatTurn(session.id, { assistantMessage: pending });
    await scope.persistChatTurn(session.id, {
      userMessage: {
        id: 'new-user',
        role: 'user',
        parts: [{ type: 'text', text: 'Do not create it.' }],
      },
      assistantMessage: {
        id: 'new-assistant',
        role: 'assistant',
        parts: [{ type: 'text', text: 'Understood.' }],
      },
    });
    await expect(scope.claimChatApprovals(session.id, decision())).rejects.toThrow(
      'Approval no longer available',
    );
  });
  it('allows only one concurrent claim and keeps interrupted execution claimed', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    await scope.persistChatTurn(session.id, { assistantMessage: pending });
    const results = await Promise.allSettled([
      scope.claimChatApprovals(session.id, decision()),
      scope.claimChatApprovals(session.id, decision()),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    await expect(scope.claimChatApprovals(session.id, decision())).rejects.toThrow();
  });

  it('reissues only unstarted steps and preserves outcomes across an interrupted stream', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    const assistantMessage = structuredClone(pending);
    assistantMessage.parts.push({
      type: 'tool-execute_board_create',
      toolCallId: 'call-2',
      input: { name: 'Operations' },
      state: 'approval-requested',
      approval: { id: 'approval-2' },
    });
    await scope.persistChatTurn(session.id, { assistantMessage });
    const approved = decision();
    approved.parts.push({
      type: 'tool-execute_board_create',
      toolCallId: 'call-2',
      input: { name: 'Operations' },
      state: 'approval-responded',
      approval: { id: 'approval-2', approved: true },
    });
    await scope.claimChatApprovals(session.id, approved, 'first-claim');
    const first = { messageId: pending.id, toolCallId: 'call-1', claimId: 'first-claim' };
    const second = { ...first, toolCallId: 'call-2' };
    const tool = { name: 'execute_board_create', input: { name: 'CRM' } };
    await expect(scope.startChatApprovalStep(session.id, first, tool)).resolves.toEqual(
      expect.any(String),
    );
    await expect(scope.startChatApprovalStep(session.id, first, tool)).resolves.toBeNull();
    await expect(scope.prepareChatApprovalResume(session.id, pending.id)).rejects.toThrow();
    await expect(
      scope.finishChatApprovalStep(session.id, first, 'completed', {
        ok: true,
        board_id: 'crm',
      }),
    ).resolves.toEqual(expect.any(String));
    const resumed = await scope.prepareChatApprovalResume(session.id, pending.id);
    expect(resumed.parts[1]).toMatchObject({
      state: 'output-available',
      output: { board_id: 'crm' },
    });
    expect(resumed.parts[2]).toMatchObject({ state: 'approval-requested' });
    await expect(
      scope.startChatApprovalStep(session.id, second, {
        name: 'execute_board_create',
        input: { name: 'Operations' },
      }),
    ).resolves.toBeNull();
    await scope.persistChatTurn(session.id, {
      assistantMessage: approved,
      approvalClaimId: 'first-claim',
    });
    expect((await scope.getChatSession(session.id))?.messages[0]?.content).toMatchObject({
      approval_claim_id: null,
      approval_steps: { 'call-1': 'completed', 'call-2': 'queued' },
      ui_message: resumed,
    });
    Object.assign(required(resumed.parts[2]), { state: 'approval-responded' });
    const step = required(resumed.parts[2]);
    if (!('approval' in step)) throw new Error('Missing reissued approval');
    Object.assign(step.approval, { approved: true });
    await scope.claimChatApprovals(session.id, resumed, 'second-claim');
    const resumedKey = { ...second, claimId: 'second-claim' };
    await expect(
      scope.startChatApprovalStep(session.id, resumedKey, {
        name: 'execute_board_create',
        input: { name: 'Operations' },
      }),
    ).resolves.toEqual(expect.any(String));
    await expect(
      scope.finishChatApprovalStep(session.id, resumedKey, 'needs-check', { error: 'unknown' }),
    ).resolves.toEqual(expect.any(String));
    await expect(scope.prepareChatApprovalResume(session.id, pending.id)).rejects.toThrow();
  });

  it('saves an approved-tool continuation using checkpoint revisions and still detects concurrent writes', async () => {
    const scope = withTeam(db, TEAM_A, USER_OWNER).objects;
    const session = await scope.createChatSession();
    await scope.persistChatTurn(session.id, { userMessage: user, assistantMessage: pending });
    const claimId = 'checkpoint-claim';
    const claim = await scope.claimChatApprovals(session.id, decision(), claimId);
    const key = { messageId: pending.id, toolCallId: 'call-1', claimId };
    const started = await scope.startChatApprovalStep(session.id, key, {
      name: 'execute_board_create',
      input: { name: 'CRM' },
    });
    expect(started).toEqual(expect.any(String));
    expect(started).not.toBe(claim.revision);
    const finished = await scope.finishChatApprovalStep(session.id, key, 'completed', {
      ok: true,
      board_id: 'created',
    });
    expect(finished).toEqual(expect.any(String));
    expect(finished).not.toBe(started);
    const completed = structuredClone(claim.message);
    Object.assign(required(completed.parts[1]), {
      state: 'output-available',
      output: { ok: true, board_id: 'created' },
    });
    completed.parts.push({ type: 'text', text: 'Created CRM.' });
    // Stale claim revision must conflict after checkpoints mutated the row.
    expect(
      await scope.persistChatTurn(session.id, {
        assistantMessage: completed,
        approvalClaimId: claimId,
        save: { id: 'stale-claim-revision', expectedRevision: claim.revision, replace: true },
      }),
    ).toBe('conflict');
    expect(
      await scope.persistChatTurn(session.id, {
        assistantMessage: completed,
        approvalClaimId: claimId,
        save: { id: 'after-checkpoints', expectedRevision: finished, replace: true },
      }),
    ).toBe('saved');
    expect(
      await scope.persistChatTurn(session.id, {
        assistantMessage: completed,
        approvalClaimId: claimId,
        save: { id: 'after-checkpoints', expectedRevision: finished, replace: true },
      }),
    ).toBe('saved');
    const afterSaveRevision = await scope.chatTurnRevision(session.id);
    expect(afterSaveRevision).toEqual(expect.any(String));
    expect(afterSaveRevision).not.toBe(finished);

    // A concurrent writer updating the same assistant row invalidates the carried revision.
    expect(
      await scope.persistChatTurn(session.id, {
        assistantMessage: {
          ...completed,
          parts: [{ type: 'text', text: 'Concurrent overwrite.' }],
        },
      }),
    ).toBe('saved');
    expect(
      await scope.persistChatTurn(session.id, {
        assistantMessage: completed,
        approvalClaimId: claimId,
        save: {
          id: 'after-concurrent',
          expectedRevision: afterSaveRevision,
          replace: true,
        },
      }),
    ).toBe('conflict');
  });
});

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error('Required test fixture missing');
  return value;
}
