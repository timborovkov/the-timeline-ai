import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { open, readdir, readFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

import { selectModels, syncBenchmark, requireValue } from '@timeline/shared/evals/benchmark';
import { TIMELINE_MODELS } from '@timeline/shared/llm';
import { Client } from 'langsmith';
import { evaluate } from 'langsmith/evaluation';

import {
  COMMUNICATION_CASES,
  communicationConcurrency,
  selectCommunications,
  validateCommunicationCases,
} from '#src/evals/communication-cases.js';
import { createCommunicationHarness } from '#src/evals/communication-harness.js';
import {
  scoreCommunications,
  summarizeCommunications,
  type CommunicationResult,
} from '#src/evals/communication-report.js';
import type {
  CommunicationCase,
  CommunicationObservation,
} from '#src/evals/communication-types.js';
import {
  SUGGESTION_CASES,
  selectSuggestionCases,
  validateSuggestionCases,
} from '#src/evals/suggestion-cases.js';
import { createSuggestionHarness } from '#src/evals/suggestion-harness.js';
import {
  scoreSuggestions,
  suggestionRunComplete,
  verifySuggestionPublication,
  summarizeSuggestions,
  type SuggestionResult,
  type SuggestionObservation,
} from '#src/evals/suggestion-report.js';

type CommunicationHarness = Awaited<ReturnType<typeof createCommunicationHarness>>;
type SuggestionHarness = Awaited<ReturnType<typeof createSuggestionHarness>>;

const { values } = parseArgs({
  options: {
    sync: { type: 'boolean' },
    suite: { type: 'string' },
    split: { type: 'string' },
    repeats: { type: 'string' },
    limit: { type: 'string' },
    tag: { type: 'string' },
    cases: { type: 'string' },
    concurrency: { type: 'string' },
    out: { type: 'string' },
    candidate: { type: 'string', multiple: true },
  },
  strict: true,
});
if (process.env.NODE_ENV === 'production')
  throw new Error('Synthetic experiments cannot run in production');
if (!process.env.LANGSMITH_API_KEY) throw new Error('LANGSMITH_API_KEY is required');
const suite = values.suite ?? 'suggestions';
if (suite !== 'suggestions' && suite !== 'communications') throw new Error('Invalid --suite');
const communications = suite === 'communications';
if (!communications && values.cases !== undefined)
  throw new Error('--cases requires --suite=communications');
if (!communications && values.concurrency !== undefined)
  throw new Error('--concurrency requires --suite=communications');
const concurrency = communications ? communicationConcurrency(values.concurrency) : 1;
if (communications) validateCommunicationCases();
else validateSuggestionCases();
const selection = communications ? selectCommunications(values) : selectSuggestionCases(values);
const deterministic = selection.selected.every((row) => row.tags.includes('github-completion'));
if (deterministic && values.candidate?.length)
  throw new Error('--candidate requires cases that call a model');
const models = selectModels(TIMELINE_MODELS.suggestions.id, values.candidate);
if (!values.sync) {
  if (
    !values.out ||
    (!process.env.OPENROUTER_API_KEY &&
      selection.selected.some((row) => !row.tags.includes('github-completion')))
  )
    throw new Error('Require --out=<new report.json> and OPENROUTER_API_KEY');
  const file = await open(values.out, 'wx');
  await file.close();
}
// The client reads the sampling rate when constructed; local .env may sample traces.
const client = new Client({ tracingSamplingRate: 1 });
const { datasetName, corpusHash, data } = await syncBenchmark(
  client,
  suite,
  communications ? COMMUNICATION_CASES : SUGGESTION_CASES,
  selection.corpus,
  selection.split,
  (row) =>
    communications
      ? { outcome: (row as CommunicationCase).outcome, rationale: row.rationale }
      : { expected: row.expected, allowed: row.allowed ?? [], rationale: row.rationale },
);
if (!values.sync) {
  // Never connect to production stores or broad production tracing. Only this synthetic process.
  process.env.DATABASE_URL = 'postgresql://127.0.0.1/timeline_synthetic_eval';
  delete process.env.QDRANT_URL;
  if (communications) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = 'redis://127.0.0.1:1';
  process.env.AUTH_SECRET ??= randomUUID();
  process.env.LANGSMITH_TRACING = 'true';
  process.env.LANGSMITH_TRACING_SAMPLING_RATE = '1';
  process.env.WORKSPACE_EVALUATION_TRACING_READY = 'false';
  const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  const dirty = Boolean(
    execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim(),
  );
  if (selection.split === 'held-out' && dirty)
    throw new Error('Commit fixtures and scoring before held-out evaluation');
  const implementationHash = createHash('sha256');
  for (const path of [
    '../workers/suggestions.ts',
    ...(await readdir(new URL('../workers/suggestions/', import.meta.url), { recursive: true }))
      .filter((name) => name.endsWith('.ts'))
      .sort()
      .map((name) => `../workers/suggestions/${name}`),
    '../workers/communication-policy.ts',
    '../workers/communication-grounding.ts',
    '../workers/communication-audit.ts',
    '../evals/communication-gap-cases.ts',
    '../evals/communication-completeness-cases.ts',
    '../../../../packages/shared/src/suggestions/linked-hubs.ts',
    '../evals/communication-harness.ts',
    '../evals/communication-cases.ts',
    '../../../../packages/shared/src/suggestions/hub-context.ts',
    '../evals/communication-report.ts',
    '../../../../packages/shared/src/suggestions/index.ts',
    '../../../../packages/shared/src/suggestions/context.ts',
    '../../../../packages/shared/src/suggestions/types.ts',
    '../../../../packages/shared/src/suggestions/errors.ts',
    '../../../../packages/shared/src/suggestions/predicates.ts',
    '../../../../packages/shared/src/suggestions/evidence.ts',
    '../../../../packages/shared/src/suggestions/lifecycle-payload.ts',
    '../../../../packages/shared/src/suggestions/calendar-resolution.ts',
    '../../../../packages/shared/src/suggestions/payload-refs.ts',
    '../../../../packages/shared/src/suggestions/pending-identity.ts',
    '../../../../packages/shared/src/suggestions/projection.ts',
    '../../../../packages/shared/src/suggestions/suggested-projects.ts',
    '../../../../packages/shared/src/suggestions/resolution.ts',
    '../../../../packages/shared/src/suggestions/read.ts',
    '../../../../packages/shared/src/suggestions/relationship-endpoints.ts',
    '../../../../packages/shared/src/suggestions/locks.ts',
    '../../../../packages/shared/src/suggestions/stale.ts',
    '../../../../packages/shared/src/suggestions/reject.ts',
    '../../../../packages/shared/src/suggestions/dedupe.ts',
    '../../../../packages/shared/src/suggestions/canonical-changes.ts',
    '../../../../packages/shared/src/suggestions/task-evidence.ts',
    '../../../../packages/shared/src/suggestions/apply/index.ts',
    '../../../../packages/shared/src/suggestions/apply/payload.ts',
    '../../../../packages/shared/src/suggestions/apply/results.ts',
    '../../../../packages/shared/src/suggestions/apply/object.ts',
    '../../../../packages/shared/src/suggestions/apply/object-create.ts',
    '../../../../packages/shared/src/suggestions/apply/memory.ts',
    '../../../../packages/shared/src/suggestions/apply/board.ts',
    '../../../../packages/shared/src/suggestions/apply/calendar.ts',
    '../../../../packages/shared/src/suggestions/auto-approval.ts',
    '../../../../packages/shared/src/suggestions/acceptance.ts',
    '../../../../packages/shared/src/suggestions/record-maintenance.ts',
    '../../../../packages/shared/src/suggestions/artifacts.ts',
    '../../../../packages/shared/src/suggestions/projection-repair.ts',
    '../../../../packages/shared/src/suggestions/create.ts',
    '../../../../packages/shared/src/suggestions/revise.ts',
    '../../../../packages/shared/src/suggestions/proposal-payload.ts',
    '../../../../packages/shared/src/suggestions/kinds/index.ts',
    '../../../../packages/shared/src/suggestions/kinds/fields.ts',
    '../../../../packages/shared/src/suggestions/kinds/object.ts',
    '../../../../packages/shared/src/suggestions/kinds/calendar.ts',
    '../../../../packages/shared/src/suggestions/kinds/memory.ts',
    '../../../../packages/shared/src/suggestions/kinds/board.ts',
    '../../../../packages/shared/src/conversation-review/index.ts',
  ])
    implementationHash.update(await readFile(new URL(path, import.meta.url)));
  const implementationDigest = implementationHash.digest('hex');
  // Each concurrent communication case owns a separate database and queue.
  const harnesses = [];
  for (let index = 0; index < concurrency; index++)
    harnesses.push(
      communications ? await createCommunicationHarness() : await createSuggestionHarness(),
    );
  const available = [...harnesses];
  const reports: {
    model: string;
    repetition: number;
    experiment: string;
    complete: boolean;
    benchmarkEvidence: boolean;
    feedbackComplete: boolean;
    localFeedbackComplete: boolean;
    publication: Awaited<ReturnType<typeof verifySuggestionPublication>>;
    summary: ReturnType<typeof summarizeSuggestions>;
    rows: SuggestionResult[];
  }[] = [];
  let inProgress: { model: string; repetition: number; rows: SuggestionResult[] } | null = null;
  let checkpointChain = Promise.resolve();
  const checkpoint = () => {
    const content = `${JSON.stringify({ suite, datasetName, corpusHash, implementationDigest, revision, dirty, concurrency, split: selection.split, caseFilter: values.cases ?? null, evaluatedAt: new Date().toISOString(), reports, inProgress }, null, 2)}\n`;
    checkpointChain = checkpointChain.then(() => writeFile(requireValue(values.out), content));
    return checkpointChain;
  };
  try {
    let publicationIncomplete = false;
    for (
      let repetition = 1;
      repetition <= selection.repeats && !publicationIncomplete;
      repetition++
    ) {
      for (const model of models) {
        const rows: SuggestionResult[] = [];
        inProgress = { model, repetition, rows };
        await checkpoint();
        const experiment = await evaluate(
          async (inputs: { caseId: string }) => {
            const row = requireValue(selection.selected.find((item) => item.id === inputs.caseId));
            let observation: SuggestionObservation;
            const started = performance.now();
            const harness = requireValue(available.shift());
            try {
              observation = communications
                ? await (harness as CommunicationHarness).run(row as CommunicationCase, {
                    modelId: model,
                  })
                : await (harness as SuggestionHarness).run(row, undefined, model);
            } catch {
              observation = {
                actions: [],
                executionErrors: ['HarnessError'],
                modelCalls: 0,
                durationMs: performance.now() - started,
                unauthorizedDisclosure: false,
                canonicalMutation: false,
                invalidEvidence: false,
                stages: ['harness-failure'],
                ...(communications
                  ? {
                      nodes: [],
                      edges: [],
                      acceptanceErrors: 0,
                      acceptanceFailureReasons: [],
                      duplicateProposals: 0,
                      packetLoss: [],
                      protectedPendingChanged: false,
                      uncertaintyMissing: false,
                      capturedEvents: 0,
                      queuedJobs: 0,
                      source: row.source,
                      familyId: row.familyId,
                    }
                  : {}),
              };
            }
            available.push(harness);
            const result = {
              ...observation,
              id: row.id,
              tags: row.tags,
              score: communications
                ? scoreCommunications(
                    row as CommunicationCase,
                    observation as CommunicationObservation,
                  )
                : scoreSuggestions(row, observation),
            };
            rows.push(result);
            await checkpoint();
            return result;
          },
          {
            client,
            data: data(selection.selected),
            experimentPrefix: `${suite}-${selection.split}-${model.replaceAll('/', '-')}`,
            maxConcurrency: harnesses.length,
            metadata: {
              revision,
              dirty,
              corpusHash,
              implementationDigest,
              split: selection.split,
              repetition,
              partial: !selection.complete,
              benchmark: selection.benchmark,
              evaluatedAt: new Date().toISOString(),
              evaluatorVersion: communications ? 8 : 3,
              requestedModel: deterministic ? 'none-deterministic' : model,
              scenarioFilter: values.tag ?? null,
              caseFilter: values.cases ?? null,
              synthetic: true,
              retrieval: 'database-only',
              pipeline: communications
                ? 'capture-to-approved-graph'
                : 'raw-event-to-visible-proposal',
              suite,
              concurrency: harnesses.length,
            },
            disableEvaluatorTracing: true,
            evaluators: [
              ({ outputs }: { outputs: Record<string, unknown> }) => {
                const { score } = outputs as unknown as SuggestionResult;
                return {
                  results: [
                    { key: 'passed', score: Number(score.passed) },
                    { key: 'hard_failure', score: Number(score.hardFailure) },
                    { key: 'execution_failure', score: Number(score.executionFailure) },
                    { key: 'missed_actions', score: score.missed },
                    { key: 'noise', score: score.noise },
                  ],
                };
              },
            ],
          },
        );
        const localFeedbackComplete =
          experiment.results.length === selection.selected.length &&
          experiment.results.every((result) => result.evaluationResults.results.length === 5);
        const expectedPublication = experiment.results.map((result) => ({
          runId: result.run.id,
          scores: result.evaluationResults.results.map(({ key, score }) => ({ key, score })),
        }));
        let publication = await verifySuggestionPublication(
          client,
          experiment.experimentName,
          expectedPublication,
        );
        // Allow bounded indexing delay; missing remote data never becomes a passing gate.
        // Full runs have needed over a minute for feedback to index; wait up to ~3.5 min.
        for (let attempt = 1; !publication.complete && attempt < 8; attempt++) {
          await new Promise((resolve) =>
            setTimeout(resolve, Math.min(5_000 * 2 ** (attempt - 1), 60_000)),
          );
          publication = await verifySuggestionPublication(
            client,
            experiment.experimentName,
            expectedPublication,
          );
        }
        const feedbackComplete = localFeedbackComplete && publication.complete;
        const complete = suggestionRunComplete(
          rows.map((row) => row.id),
          selection.corpus.map((row) => row.id),
          feedbackComplete,
          selection.complete,
        );
        const summary = communications
          ? summarizeCommunications(rows as CommunicationResult[])
          : summarizeSuggestions(rows);
        reports.push({
          model,
          repetition,
          experiment: experiment.experimentName,
          complete,
          benchmarkEvidence: selection.benchmark && complete,
          feedbackComplete,
          localFeedbackComplete,
          publication,
          summary,
          rows,
        });
        inProgress = null;
        await checkpoint();
        console.log(
          JSON.stringify({ model, repetition, experiment: experiment.experimentName, summary }),
        );
        if (!publication.complete) {
          publicationIncomplete = true;
          break;
        }
      }
    }
  } finally {
    await checkpoint();
    await Promise.all(harnesses.map((harness) => harness.close()));
    await client.awaitPendingTraceBatches();
  }
  if (
    reports.some(
      (report) => !report.feedbackComplete || report.summary.passed !== report.summary.cases,
    )
  )
    process.exitCode = 1;
  // Queue clients keep reconnecting to the unreachable synthetic Redis and hold the process open.
  process.exit();
}
