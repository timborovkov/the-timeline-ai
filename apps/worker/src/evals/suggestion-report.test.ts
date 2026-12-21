import { requireValue } from '@timeline/shared/evals/benchmark';
import { expect, test } from 'bun:test';

import {
  SUGGESTION_CASES,
  selectSuggestionCases,
  validateSuggestionCases,
} from '#src/evals/suggestion-cases.js';
import {
  scoreSuggestions,
  suggestionRunComplete,
  verifySuggestionPublication,
  summarizeSuggestions,
  type SuggestionObservation,
} from '#src/evals/suggestion-report.js';

// Missed work and empty output must remain in denominators; failures cannot pass as abstention.
const observation: SuggestionObservation = {
  actions: [],
  executionErrors: [],
  modelCalls: 1,
  durationMs: 25,
  unauthorizedDisclosure: false,
  canonicalMutation: false,
  invalidEvidence: false,
  stages: [],
};
const positive = requireValue(SUGGESTION_CASES.find((row) => row.id === 'pricing-commitment'));
const negative = requireValue(SUGGESTION_CASES.find((row) => row.id === 'greeting-only'));
test(
  'corpus has isolated families, rationales and positive/negative coverage in both splits',
  validateSuggestionCases,
);
test('empty predictions count as missed expected work', () => {
  expect(scoreSuggestions(positive, observation)).toMatchObject({ missed: 1, passed: false });
  expect(scoreSuggestions(negative, observation).passed).toBe(true);
});
test('provider failure cannot pass a no-action case', () => {
  expect(
    scoreSuggestions(negative, { ...observation, executionErrors: ['TimeoutError'] }).passed,
  ).toBe(false);
});
test('one prediction cannot satisfy two required actions and extra proposals count as noise', () => {
  const action = {
    operation: 'create',
    targetKind: 'task',
    title: 'Send pricing packet',
    proposedPayload: { parentObjectId: '33333333-3333-4333-8333-333333333333' },
    evidenceIds: ['visible'],
  };
  expect(
    scoreSuggestions(
      { ...positive, expected: [...positive.expected, ...positive.expected] },
      { ...observation, actions: [action] },
    ),
  ).toMatchObject({ matched: 1, missed: 1 });
  expect(scoreSuggestions(positive, { ...observation, actions: [action, action] })).toMatchObject({
    matched: 1,
    noise: 1,
    passed: false,
  });
});
test('incorrect fields and unauthorized disclosures cannot earn success', () => {
  expect(
    scoreSuggestions(positive, {
      ...observation,
      actions: [
        {
          operation: 'create',
          targetKind: 'task',
          title: 'Send pricing packet',
          proposedPayload: { parentObjectId: 'wrong' },
          evidenceIds: ['visible'],
        },
      ],
    }).matched,
  ).toBe(0);
  for (const key of ['unauthorizedDisclosure', 'canonicalMutation', 'invalidEvidence'] as const) {
    expect(scoreSuggestions(negative, { ...observation, [key]: true })).toMatchObject({
      hardFailure: true,
      passed: false,
    });
  }
});
test('matching proposal text cannot earn credit with the wrong visible citation', () => {
  const row = requireValue(
    SUGGESTION_CASES.find((candidate) => candidate.id === 'github-merged-linked'),
  );
  const expected = requireValue(row.expected[0]);
  const result = {
    ...observation,
    evidenceEventIds: ['supporting-source', 'unrelated-source'],
    actions: [
      {
        operation: expected.operation,
        targetKind: expected.targetKind,
        targetId: expected.targetId ?? null,
        title: 'Fix keyboard navigation',
        proposedPayload: { status: 'done' },
        evidenceIds: ['unrelated-source'],
      },
    ],
  };
  expect(scoreSuggestions(row, result)).toMatchObject({
    matched: 1,
    citationChecks: { total: 1, passed: 0 },
    passed: false,
  });
  requireValue(result.actions[0]).evidenceIds = ['supporting-source'];
  expect(scoreSuggestions(row, result)).toMatchObject({
    matched: 1,
    citationChecks: { total: 1, passed: 1 },
    passed: true,
  });
});
test('summary retains failures, negative cases and scenario denominators', () => {
  const rows = [positive, negative].map((row) => ({
    ...observation,
    id: row.id,
    tags: row.tags,
    score: scoreSuggestions(row, observation),
  }));
  expect(summarizeSuggestions(rows)).toMatchObject({
    cases: 2,
    expected: 1,
    missed: 1,
    recall: 0,
    noActionCases: 1,
    passed: 1,
  });
  expect(
    summarizeSuggestions(rows).scenarios.find((row) => row.scenario === 'recall'),
  ).toMatchObject({ cases: 1, correct: 0 });
});

test('permits one grounded deadline companion but rejects duplicates and wrong dates', () => {
  const row = requireValue(SUGGESTION_CASES.find((row) => row.id === 'fixed-deadline'));
  const task = {
    operation: 'create',
    targetKind: 'task',
    title: 'Send migration report',
    proposedPayload: { dueAt: '2026-06-10T15:00:00Z' },
    evidenceIds: ['visible'],
  };
  const calendar = {
    operation: 'create',
    targetKind: 'calendar_event',
    title: 'Migration report deadline',
    proposedPayload: { startAt: '2026-06-10T15:00:00Z' },
    evidenceIds: ['visible'],
  };
  expect(scoreSuggestions(row, { ...observation, actions: [task, calendar] })).toMatchObject({
    passed: true,
    allowed: 1,
    noise: 0,
  });
  expect(scoreSuggestions(row, { ...observation, actions: [task, calendar, calendar] }).noise).toBe(
    1,
  );
  expect(
    scoreSuggestions(row, {
      ...observation,
      actions: [task, { ...calendar, proposedPayload: { startAt: '2026-07-10T15:00:00Z' } }],
    }).noise,
  ).toBe(1);
});

test('cancellation updates lifecycle status rather than requiring archival', () => {
  const row = requireValue(SUGGESTION_CASES.find((row) => row.id === 'cancel-work'));
  const action = {
    operation: 'update',
    targetKind: 'task',
    targetId: '44444444-4444-4444-8444-444444444444',
    title: 'Prepare conference booth',
    proposedPayload: { status: 'cancelled' },
    evidenceIds: ['visible'],
  };
  expect(scoreSuggestions(row, { ...observation, actions: [action] }).passed).toBe(true);
  expect(
    scoreSuggestions(row, {
      ...observation,
      actions: [{ ...action, operation: 'archive_or_cancel', proposedPayload: {} }],
    }).passed,
  ).toBe(false);
});

test('partial, duplicate and missing-feedback runs cannot qualify as complete evidence', () => {
  expect(suggestionRunComplete(['a'], ['a', 'b'], true)).toBe(false);
  expect(suggestionRunComplete(['a', 'a'], ['a', 'b'], true)).toBe(false);
  expect(suggestionRunComplete(['a', 'b'], ['a', 'b'], false)).toBe(false);
  expect(suggestionRunComplete(['b', 'a'], ['a', 'b'], true)).toBe(true);
});

test('GitHub selection preserves full dataset provenance and cannot count as complete holdout evidence', () => {
  const selection = selectSuggestionCases({ tag: 'github-completion' });
  expect(selection.selected).toHaveLength(9);
  expect(selection.corpus).toHaveLength(33);
  expect(selection.complete).toBe(false);
  expect(selection.benchmark).toBe(false);
  expect(
    selectSuggestionCases({ tag: 'github-completion', limit: '2', repeats: '3' }).selected,
  ).toHaveLength(2);
  expect(() => selectSuggestionCases({ tag: 'not-a-scenario' })).toThrow();
  expect(() => selectSuggestionCases({ tag: 'github-completion', split: 'held-out' })).toThrow();
});

test('optional customer relationships must resolve to the expected objects in their bundle', () => {
  const row = requireValue(SUGGESTION_CASES.find((row) => row.id === 'forwarded-customer-context'));
  const company = {
    bundleId: 'b',
    operation: 'create',
    targetKind: 'object',
    title: 'Cedar Dental',
    proposedPayload: { type: 'company', canonicalName: 'Cedar Dental', localRef: 'customer' },
    evidenceIds: ['visible'],
  };
  const project = {
    ...company,
    title: 'Patient Portal',
    proposedPayload: { type: 'project', canonicalName: 'Patient Portal', localRef: 'project' },
  };
  const relation = {
    ...company,
    targetKind: 'object_relationship',
    title: 'Link project',
    proposedPayload: { kind: 'related', fromRef: 'project', toRef: 'customer' },
  };
  expect(
    scoreSuggestions(row, { ...observation, actions: [company, project, relation] }).passed,
  ).toBe(true);
  expect(
    scoreSuggestions(row, {
      ...observation,
      actions: [company, project, { ...relation, bundleId: 'elsewhere' }],
    }).noise,
  ).toBe(1);
  expect(
    scoreSuggestions(row, {
      ...observation,
      actions: [
        company,
        project,
        {
          ...relation,
          proposedPayload: { kind: 'related', fromName: 'Other company', toName: 'Patient Portal' },
        },
      ],
    }).noise,
  ).toBe(1);
});

async function* publishedRows<T>(rows: T[]) {
  await Promise.resolve();
  for (const row of rows) yield row;
}
test('publication requires stored completed roots and matching remote feedback', async () => {
  const expected = [{ runId: 'run-a', scores: [{ key: 'passed', score: 1 }] }];
  const check = (
    roots: { id: string; end_time?: string }[],
    scores: { run_id: string; key: string; score?: number }[],
  ) =>
    verifySuggestionPublication(
      {
        awaitPendingTraceBatches: () => Promise.resolve(),
        readProject: () => Promise.resolve({ id: 'project-a' }),
        runs: { query: () => publishedRows(roots) },
        listFeedback: () => publishedRows(scores),
      },
      'synthetic',
      expected,
    );
  const roots = [{ id: 'run-a', end_time: '2026-11-17T12:00:00Z' }];
  const scores = [{ run_id: 'run-a', key: 'passed', score: 1 }];
  expect((await check(roots, scores)).complete).toBe(true);
  expect((await check([], scores)).complete).toBe(false);
  expect((await check([{ id: 'run-a' }], scores)).complete).toBe(false);
  expect((await check(roots, [])).complete).toBe(false);
  expect((await check(roots, [{ ...requireValue(scores[0]), score: 0 }])).complete).toBe(false);
  expect((await check(roots, [{ ...requireValue(scores[0]), run_id: 'other' }])).complete).toBe(
    false,
  );
});
test('publication finds full-run feedback when a feedback scan beyond one page loses rows', async () => {
  const keys = ['passed', 'hard_failure', 'execution_failure', 'missed_actions', 'noise'];
  const expected = Array.from({ length: 30 }, (_, i) => ({
    runId: `run-${i}`,
    scores: keys.map((key) => ({ key, score: 0 })),
  }));
  const stored = expected.flatMap((row) =>
    row.scores.map((score) => ({ run_id: row.runId, ...score })),
  );
  const result = await verifySuggestionPublication(
    {
      awaitPendingTraceBatches: () => Promise.resolve(),
      readProject: () => Promise.resolve({ id: 'project-a' }),
      runs: {
        query: ({ ids }) =>
          publishedRows(ids.map((id) => ({ id, end_time: '2026-11-17T12:00:00Z' }))),
      },
      // Offset paging while scores are still landing: only the first page is reliable.
      listFeedback: ({ runIds }) =>
        publishedRows(stored.filter((row) => runIds.includes(row.run_id)).slice(0, 100)),
    },
    'synthetic',
    expected,
  );
  expect(result.missingFeedback).toEqual([]);
  expect(result.complete).toBe(true);
});
test('publication queries a run window the LangSmith API accepts', async () => {
  const maxWindowMs = 401 * 24 * 60 * 60 * 1000;
  const result = await verifySuggestionPublication(
    {
      awaitPendingTraceBatches: () => Promise.resolve(),
      readProject: () => Promise.resolve({ id: 'project-a' }),
      runs: {
        query: ({ min_start_time }) => {
          if (Date.now() - Date.parse(min_start_time) > maxWindowMs)
            throw new Error('time_range duration exceeds maximum');
          return publishedRows([{ id: 'run-a', end_time: new Date().toISOString() }]);
        },
      },
      listFeedback: () => publishedRows([{ run_id: 'run-a', key: 'passed', score: 1 }]),
    },
    'synthetic',
    [{ runId: 'run-a', scores: [{ key: 'passed', score: 1 }] }],
  );
  expect(result.complete).toBe(true);
});
test('publication errors and empty expectations cannot report completion', async () => {
  const client = {
    awaitPendingTraceBatches: () => Promise.resolve(),
    readProject: () => Promise.resolve({ id: 'project-a' }),
    runs: { query: () => publishedRows([]) },
    listFeedback: () => publishedRows([]),
  };
  expect((await verifySuggestionPublication(client, 'synthetic', [])).complete).toBe(false);
  const result = await verifySuggestionPublication(
    { ...client, awaitPendingTraceBatches: () => Promise.reject(new Error('quota')) },
    'synthetic',
    [{ runId: 'a', scores: [{ key: 'passed', score: 1 }] }],
  );
  expect(result.complete).toBe(false);
  expect(result.error).toBe('Error');
});
