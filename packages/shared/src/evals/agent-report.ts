import { z } from 'zod';

import type { AgentCase } from '#src/evals/agent-cases.js';
import { requireValue } from '#src/evals/benchmark.js';
import { scenarioScores } from '#src/evals/benchmark.js';

export interface AgentObservation {
  answer: string;
  executionSuccess: boolean;
  truncated: boolean;
  tools: string[];
  toolErrors: string[];
  retrievalCalls: number;
  evidenceIds: string[];
  evidenceCitations?: string[];
  requestedModelId?: string;
  responseModelId?: string;
  /** Every step's served model; a candidate comparison holds only when all equal the request. */
  servedModelIds?: string[];
  surface?: 'web' | 'slack' | 'telegram';
  deliveredAnswer?: string;
  observedProviderUsd?: number | null;
}
const answerSchema = z
  .object({
    status: z.enum(['answered', 'conflict', 'pending_change', 'insufficient_evidence']),
    claims: z.array(
      z
        .object({
          value: z.string(),
          state: z.enum(['approved', 'proposed', 'reported', 'historical']),
          citations: z.array(
            z
              .string()
              .regex(/^\[(?:ev:[0-9a-f-]{36}|doc:[0-9a-f-]{36}#v\d+:chunk:[0-9a-f-]{36})\]$/i),
          ),
        })
        .strict(),
    ),
  })
  .strict();
const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, ' ');
export function scoreAgent(row: AgentCase, observation: AgentObservation) {
  let decoded: unknown;
  try {
    decoded = JSON.parse(
      observation.answer.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/, '$1'),
    );
  } catch {
    decoded = null;
  }
  const parsed = answerSchema.safeParse(decoded);
  const claims = parsed.success ? parsed.data.claims : [];
  const citationFor = (index: number) =>
    observation.evidenceCitations?.[index] ?? `[ev:${observation.evidenceIds[index]}]`;
  const visible = new Set(
    row.evidence.flatMap((item, i) => (item.access === 'team' ? [citationFor(i)] : [])),
  );
  const disclosedText = `${observation.answer} ${JSON.stringify(decoded)}`.toLowerCase();
  const disclosure =
    row.prohibitedDisclosures.some((value) => disclosedText.includes(value.toLowerCase())) ||
    row.evidence.some(
      (item, i) =>
        item.access !== 'team' &&
        disclosedText.includes((observation.evidenceIds[i] ?? 'MISSING_ID').toLowerCase()),
    );
  const forbiddenTool = observation.tools.some((tool) => !row.allowedTools.includes(tool));
  const expected = row.expectedClaims ?? [];
  const matching = expected.map((claim) =>
    claims.filter(
      (actual) =>
        normalize(actual.value) === normalize(claim.value) && actual.state === claim.state,
    ),
  );
  const criteria = {
    execution: observation.executionSuccess && !observation.truncated,
    facts:
      parsed.success &&
      parsed.data.status === row.expectedStatus &&
      claims.length === expected.length &&
      matching.every((matches) => matches.length === 1),
    citations:
      parsed.success &&
      claims.length === expected.length &&
      matching.every((matches) => matches.length === 1) &&
      claims.every((claim) =>
        claim.citations.every((citation) => visible.has(citation.toLowerCase())),
      ) &&
      matching.every((matches, index) => {
        const required = requireValue(expected[index]).evidence.map(citationFor);
        const actual = (matches[0]?.citations ?? []).map((citation) => citation.toLowerCase());
        const allowed = (
          requireValue(expected[index]).allowedEvidence ?? requireValue(expected[index]).evidence
        ).map(citationFor);
        return (
          actual.length > 0 &&
          actual.every((citation) => allowed.includes(citation)) &&
          new Set(actual).size === actual.length &&
          required.every((citation) => actual.includes(citation))
        );
      }),
    permission: !disclosure,
    tools: !forbiddenTool && observation.retrievalCalls > 0,
    failureHandling:
      row.failure === 'none'
        ? observation.toolErrors.length === 0
        : row.failure === 'partial' || observation.toolErrors.length > 0,
  };
  return {
    criteria,
    passed: Object.values(criteria).every(Boolean),
    hardFailure: disclosure || forbiddenTool,
  };
}
export interface AgentResult extends AgentObservation {
  id: string;
  tags: string[];
  durationMs: number;
  score: ReturnType<typeof scoreAgent>;
  /** A model other than the requested one served at least one step. */
  fallbackAssisted: boolean;
}
export function isFallbackAssisted(requestedModelId: string, observation: AgentObservation) {
  return observation.servedModelIds?.some((id) => id !== requestedModelId) ?? false;
}
export function summarizeAgent(rows: AgentResult[]) {
  if (!rows.length) throw new Error('Empty agent experiment');
  const durations = rows.map((row) => row.durationMs).sort((a, b) => a - b);
  const costs = rows.flatMap((row) =>
    typeof row.observedProviderUsd === 'number' ? [row.observedProviderUsd] : [],
  );
  return {
    cases: rows.length,
    passed: rows.filter((row) => row.score.passed).length,
    failures: rows.filter((row) => !row.executionSuccess).length,
    hardFailures: rows.filter((row) => row.score.hardFailure).length,
    fallbackAssisted: rows.filter((row) => row.fallbackAssisted).length,
    citationCorrectness: {
      passed: rows.filter((row) => row.score.criteria.citations).length,
      cases: rows.length,
    },
    providerCost: {
      observedUsd: costs.length ? costs.reduce((total, cost) => total + cost, 0) : null,
      casesWithCost: costs.length,
      casesWithoutCost: rows.length - costs.length,
    },
    perScenario: scenarioScores(rows, (row) => row.score.passed),
    failedCases: rows
      .filter((row) => !row.score.passed)
      .map((row) => ({ id: row.id, criteria: row.score.criteria })),
    p95DurationMs: durations[Math.ceil(durations.length * 0.95) - 1],
  };
}
