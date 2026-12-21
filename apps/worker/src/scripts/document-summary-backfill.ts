import { loadEnvFile } from 'node:process';
import { pathToFileURL } from 'node:url';

import { closeDb, getDb } from '@timeline/db';
import { queue } from '@timeline/shared';
import { NIL_UUID, UUID_RE } from '@timeline/shared/identifiers';
import { closeAllRedisConnections } from '@timeline/shared/redis';
import { withTeam } from '@timeline/shared/team-scope';

// One summary reads at most 12,000 input tokens and writes at most 600.
// This is a per-document ceiling with retry headroom, not a listed price.
const ESTIMATED_COST_USD_PER_DOCUMENT = 0.01;
const DOCUMENT_SUMMARY_BACKFILL_MAX_DOCUMENTS = 1_000;
/** 1,000 documents × $0.01. Rejects a `--max-cost-usd` typo above one batch. */
export const DOCUMENT_SUMMARY_BACKFILL_MAX_BATCH_COST_USD = 10;

function argument(name: string): string | null {
  const index = process.argv.indexOf(name);
  if (index >= 0) return process.argv[index + 1] ?? null;
  const inline = process.argv.find((value) => value.startsWith(`${name}=`));
  return inline ? inline.slice(name.length + 1) : null;
}

export function estimateDocumentSummaryBackfillCost(documents: number): number {
  return Number((documents * ESTIMATED_COST_USD_PER_DOCUMENT).toFixed(6));
}

export function assertDocumentSummaryBackfillCost(input: {
  estimatedCostUsd: number;
  maxCostUsd: number | null;
}): void {
  if (input.maxCostUsd === null || !Number.isFinite(input.maxCostUsd) || input.maxCostUsd < 0) {
    throw new Error('Enqueue requires --max-cost-usd <amount>');
  }
  const maxCostUsd = Number(input.maxCostUsd.toFixed(6));
  if (maxCostUsd > DOCUMENT_SUMMARY_BACKFILL_MAX_BATCH_COST_USD) {
    throw new Error(
      `--max-cost-usd $${maxCostUsd} exceeds the $${DOCUMENT_SUMMARY_BACKFILL_MAX_BATCH_COST_USD} batch ceiling`,
    );
  }
  if (input.estimatedCostUsd > maxCostUsd) {
    throw new Error(
      `Projected cost $${input.estimatedCostUsd} exceeds --max-cost-usd $${maxCostUsd}`,
    );
  }
}

async function main(): Promise<void> {
  const envFile = process.env.TIMELINE_ENV_FILE;
  if (envFile?.trim()) loadEnvFile(envFile);
  const teamId = argument('--team-id');
  if (!teamId || !UUID_RE.test(teamId)) {
    throw new Error('Pass one team with --team-id <uuid>');
  }
  const requestedLimit = Number(argument('--limit') ?? '200');
  const limit = Math.min(
    Math.max(Number.isInteger(requestedLimit) ? requestedLimit : 200, 1),
    DOCUMENT_SUMMARY_BACKFILL_MAX_DOCUMENTS,
  );
  const execute = process.argv.includes('--enqueue') || process.argv.includes('--execute');

  const scope = withTeam(getDb(), teamId, NIL_UUID, { skipMembershipCheck: true });
  const versionIds = await scope.documents.listVersionsMissingSummary(limit);
  const estimatedCostUsd = estimateDocumentSummaryBackfillCost(versionIds.length);
  process.stdout.write(
    `${JSON.stringify({
      mode: execute ? 'enqueue' : 'dry-run',
      teamId,
      candidates: versionIds.length,
      limit,
      estimatedCostUsd,
      estimateOnly: true,
    })}\n`,
  );
  if (!execute) return;

  const maxCostArgument = argument('--max-cost-usd');
  assertDocumentSummaryBackfillCost({
    estimatedCostUsd,
    maxCostUsd: maxCostArgument === null ? null : Number(maxCostArgument),
  });

  let enqueued = 0;
  let failed = 0;
  for (const documentVersionId of versionIds) {
    try {
      await queue.enqueueDocumentExtractJob({
        kind: 'document_summary',
        teamId,
        documentVersionId,
      });
      enqueued += 1;
    } catch (error) {
      failed += 1;
      process.stderr.write(
        `${JSON.stringify({ documentVersionId, error: error instanceof Error ? error.message : String(error) })}\n`,
      );
    }
  }
  if (failed > 0) process.exitCode = 1;
  process.stdout.write(`${JSON.stringify({ teamId, enqueued, failed })}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
    .catch((error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack : String(error)}\n`);
      process.exitCode = 1;
    })
    .finally(() =>
      Promise.all([queue.closeTimelineQueues(), closeAllRedisConnections(), closeDb()]),
    );
}
