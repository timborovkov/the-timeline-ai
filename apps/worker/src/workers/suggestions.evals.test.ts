import { PGlite } from '@electric-sql/pglite';
import { agentSuggestions, conversationReviews, entities, rawEvents, type Db } from '@timeline/db';
import { withTeam } from '@timeline/shared/team-scope';
import { expect } from '@timeline/test-support';
import { vi } from '@timeline/test-support';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/pglite';

import { applyDbMigrations } from '#src/test/pglite.js';
import { eachTaskCategory } from '#src/test/task-categories.js';
import { COMMUNICATION_AUDIT_VERSION } from '#src/workers/communication-audit.js';
import { COMMUNICATION_POLICY_VERSION } from '#src/workers/communication-policy.js';
import { suggestionDeps } from '#src/workers/suggestions/deps.js';
import { processSuggestionJob } from '#src/workers/suggestions.js';
// Background proposal evals exercise the worker path that turns captured
// conversations into approval-queue proposals. Success means the review window
// is visibility-safe, the model can propose grounded work, and stored evidence
// cites the visible source event instead of hidden conversation context.

const TEAM_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const VISIBLE_EVENT_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const PRIVATE_EVENT_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const REVIEW_ID = '99999999-9999-4999-8999-999999999999';
const MODEL_ID = 'background-proposal-eval-model';
const PROJECT_ID = '33333333-3333-4333-8333-333333333333';
const CONVERSATION_KEY = `slack:${TEAM_ID}:W_SURFACE:C_PROPOSALS`;

type PgliteDb = ReturnType<typeof drizzle>;

function env() {
  return {
    OPENROUTER_API_KEY: 'test-key',
  } as never;
}

async function seed(pg: PGlite, db: PgliteDb): Promise<void> {
  await pg.exec(`
    INSERT INTO teams (id, slug, name)
    VALUES ('${TEAM_ID}', 'background-proposals', 'Background Proposals');
    INSERT INTO users (id, email, name)
    VALUES ('${USER_ID}', 'proposal-owner@example.test', 'Proposal Owner');
    INSERT INTO team_members (team_id, user_id, role)
    VALUES ('${TEAM_ID}', '${USER_ID}', 'owner');
  `);

  await db.insert(rawEvents).values([
    {
      id: PRIVATE_EVENT_ID,
      teamId: TEAM_ID,
      authorUserId: USER_ID,
      source: 'slack',
      contentText: 'Private salary note: Acme discount floor is 40 percent.',
      occurredAt: new Date('2026-06-01T09:00:00.000Z'),
      visibility: 'private',
      visibilityOwnerUserId: USER_ID,
      sourceMetadata: {
        slack_workspace_id: 'W_SURFACE',
        slack_channel_id: 'C_PROPOSALS',
        slack_message_ts: '1717242000.000100',
      },
    },
    {
      id: VISIBLE_EVENT_ID,
      teamId: TEAM_ID,
      authorUserId: USER_ID,
      source: 'slack',
      contentText:
        'Maya: For the Northstar rollout, I will send the Acme pricing packet by Friday.',
      occurredAt: new Date('2026-06-01T09:05:00.000Z'),
      visibility: 'team',
      sourceMetadata: {
        slack_workspace_id: 'W_SURFACE',
        slack_channel_id: 'C_PROPOSALS',
        slack_message_ts: '1717242300.000100',
      },
    },
  ]);
  await db.insert(entities).values({
    id: PROJECT_ID,
    teamId: TEAM_ID,
    type: 'project',
    canonicalName: 'Northstar rollout',
    status: 'active',
  });

  await db.insert(conversationReviews).values({
    id: REVIEW_ID,
    teamId: TEAM_ID,
    conversationKey: CONVERSATION_KEY,
    source: 'slack',
    status: 'pending',
    lastRawEventId: VISIBLE_EVENT_ID,
    quietUntil: new Date('2026-06-01T08:00:00.000Z'),
    metadata: {},
  });
}

describe('background proposal evals', () => {
  let pg: PGlite;
  let db: PgliteDb;

  beforeEach(async () => {
    pg = new PGlite();
    await applyDbMigrations(pg);
    db = drizzle(pg);
    await seed(pg, db);
  }, 60_000);

  afterEach(async () => {
    await pg.close();
  });

  it('creates grounded Slack conversation proposals without private-window leakage', async () => {
    const chatStructured = vi
      .fn()
      .mockImplementation((input: { prompt: string; reasoningEffort?: string }) => {
        expect(input.reasoningEffort).toBe('low');
        expect(input.prompt).toContain(
          'Maya: For the Northstar rollout, I will send the Acme pricing packet by Friday.',
        );
        expect(input.prompt).not.toContain('discount floor');
        return Promise.resolve({
          model: MODEL_ID,
          object: {
            pendingAmendments: [],
            coverage: [],
            bundles: [
              {
                title: 'Send Acme pricing packet',
                summary: 'Maya committed to sending Acme the pricing packet by Friday.',
                reason:
                  'The Slack message contains a clear owner, customer, deliverable, and date.',
                confidence: 'high',
                quote: 'I will send the Acme pricing packet by Friday.',
                items: [
                  {
                    ...(input.prompt.includes('\nDRAFT_PROPOSALS_JSON\n')
                      ? { sourceDraftId: 'draft-0-0' }
                      : {}),
                    coverage: {
                      kind: 'task',
                      evidence: [
                        {
                          rawEventId: VISIBLE_EVENT_ID,
                          quote: 'I will send the Acme pricing packet by Friday.',
                        },
                      ],
                      reason: 'The visible message requests this task.',
                    },
                    verdict: 'supported',
                    grounding: [
                      {
                        field: 'project',
                        value: PROJECT_ID,
                        verdict: 'supported',
                        rawEventId: VISIBLE_EVENT_ID,
                        quote:
                          'For the Northstar rollout, I will send the Acme pricing packet by Friday.',
                      },
                    ],
                    evidenceRawEventIds: [VISIBLE_EVENT_ID],
                    operation: 'create',
                    targetKind: 'task',
                    title: 'Send Acme pricing packet',
                    description: 'Send Acme the pricing packet by Friday.',
                    proposedPayload: {
                      canonicalName: 'Send Acme pricing packet',
                      description: 'Send Acme the pricing packet by Friday.',
                      parentObjectId: PROJECT_ID,
                    },
                  },
                ],
              },
            ],
          },
        });
      });
    const classifyTaskCategory = vi.fn().mockResolvedValue({
      category: 'sales',
      confidence: 0.92,
      model: 'proposal-category-eval-model',
    });

    await processSuggestionJob(
      suggestionDeps(db as unknown as Db, {
        getEnv: env,
        models: {
          chat: chatStructured,
          classifyTasks: eachTaskCategory(classifyTaskCategory),
          modelId: MODEL_ID,
        },
      }),
      { scope: 'conversation_review', conversationReviewId: REVIEW_ID, teamId: TEAM_ID },
    );

    expect(chatStructured).toHaveBeenCalledTimes(2);
    const [bundle] = await withTeam(
      db as never,
      TEAM_ID,
      USER_ID,
    ).suggestions.listPendingSuggestions();
    expect(bundle).toMatchObject({
      title: 'Send Acme pricing packet',
      source: 'background',
      confidence: 'high',
      // Pack-cited evidence quotes the whole cited row.
      evidence: [
        expect.objectContaining({
          rawEventId: VISIBLE_EVENT_ID,
          quote: 'Maya: For the Northstar rollout, I will send the Acme pricing packet by Friday.',
        }),
      ],
    });
    expect(bundle?.evidence.some((event) => event.rawEventId === PRIVATE_EVENT_ID)).toBe(false);
    expect(bundle?.items).toEqual([
      expect.objectContaining({
        operation: 'create',
        targetKind: 'task',
        title: 'Send Acme pricing packet',
        proposedPayload: expect.objectContaining({
          canonicalName: 'Send Acme pricing packet',
          parentObjectId: PROJECT_ID,
          projectName: 'Northstar rollout',
          taskCategory: 'sales',
          taskCategoryConfidence: 0.92,
          taskCategoryTaxonomyVersion: 'task-categories-v1',
        }) as unknown,
      }),
    ]);

    const [review] = await db
      .select()
      .from(conversationReviews)
      .where(eq(conversationReviews.id, REVIEW_ID));
    expect(review).toMatchObject({
      status: 'completed',
      reviewedThroughRawEventId: VISIBLE_EVENT_ID,
    });
    expect(review?.metadata).toMatchObject({ review_outcome: 'proposal' });

    const [suggestion] = await db.select().from(agentSuggestions);
    expect(suggestion?.metadata).toMatchObject({
      conversation_review_id: REVIEW_ID,
      conversation_key: CONVERSATION_KEY,
      // Slack is a human communication source, so the persisted version includes
      // the shared communication policy pin from processConversationReviewJob.
      suggestion_model_version: `${MODEL_ID}@2026-11-engine-v4-evidence-${COMMUNICATION_POLICY_VERSION}-${COMMUNICATION_AUDIT_VERSION}`,
    });
  });
});
