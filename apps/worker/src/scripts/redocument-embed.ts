/**
 * Re-embed document chunks script (Phase 9).
 *
 * Walks document_chunks for one team and enqueues per-chunk embed jobs.
 * Use after changing the embedding model catalog entry or its dimensions —
 * point ids are deterministic over (chunkId, model), so a
 * new model writes a new point alongside the old one. With
 * --target-collection, the new points land in a fresh collection that
 * the operator created at the new vector dimensions (mirrors the reembed
 * cutover pattern).
 *
 * Usage:
 *   bun run --filter @timeline/worker redocument-embed -- \
 *     --team=<uuid> [--target-collection=<name>] [--limit=N] [--dry-run]
 */
import { documentChunks, documents, getDb } from '@timeline/db';
import { queue } from '@timeline/shared';
import { UUID_RE } from '@timeline/shared/identifiers';
import { and, asc, eq, gt, isNull, or, type SQL } from 'drizzle-orm';

import { cliOptions, exitWithUsage, positiveInt, runScript } from '#src/scripts/cli.js';

const PAGE_SIZE = 500;

interface Args {
  teamId: string;
  limit: number;
  dryRun: boolean;
  targetCollection?: string;
}

function parseArgs(): Args {
  let teamId: string | undefined;
  let limit = Number.POSITIVE_INFINITY;
  let dryRun = false;
  let targetCollection: string | undefined;
  for (const { name, value } of cliOptions()) {
    if (name === 'team' && value !== undefined) teamId = value;
    else if (name === 'limit' && value !== undefined) limit = positiveInt(value) ?? limit;
    else if (name === 'dry-run' && value === undefined) dryRun = true;
    else if (name === 'target-collection' && value !== undefined) targetCollection = value;
  }
  if (!teamId || !UUID_RE.test(teamId)) {
    exitWithUsage(
      'Usage: redocument-embed --team=<uuid> [--target-collection=<name>] [--limit=N] [--dry-run]',
    );
  }
  const result: Args = { teamId, limit, dryRun };
  if (targetCollection) result.targetCollection = targetCollection;
  return result;
}

async function main(): Promise<void> {
  const args = parseArgs();
  const db = getDb();
  let cursor: { createdAt: Date; id: string } | null = null;
  let enqueued = 0;
  let scanned = 0;

  while (enqueued < args.limit) {
    const conditions: SQL[] = [
      eq(documentChunks.teamId, args.teamId),
      // Skip chunks whose parent document is soft-deleted — the agent
      // shouldn't be able to retrieve them, and the deleteDocument path
      // separately flushes existing Qdrant points.
      isNull(documents.deletedAt),
    ];
    if (cursor) {
      const tupleCondition = or(
        gt(documentChunks.createdAt, cursor.createdAt),
        and(eq(documentChunks.createdAt, cursor.createdAt), gt(documentChunks.id, cursor.id)),
      );
      if (tupleCondition) conditions.push(tupleCondition);
    }
    const page = await db
      .select({
        id: documentChunks.id,
        createdAt: documentChunks.createdAt,
      })
      .from(documentChunks)
      .innerJoin(documents, eq(documents.id, documentChunks.documentId))
      .where(and(...conditions))
      .orderBy(asc(documentChunks.createdAt), asc(documentChunks.id))
      .limit(PAGE_SIZE);
    if (page.length === 0) break;
    scanned += page.length;
    for (const row of page) {
      if (enqueued >= args.limit) break;
      if (args.dryRun) {
        console.log(`[dry-run] would enqueue embed for chunk ${row.id}`);
      } else {
        await queue.enqueueEmbedJob({
          scope: 'doc_chunk',
          teamId: args.teamId,
          documentChunkId: row.id,
          ...(args.targetCollection ? { targetCollection: args.targetCollection } : {}),
        });
      }
      enqueued++;
    }
    const last = page[page.length - 1];
    if (!last) break;
    cursor = { createdAt: last.createdAt, id: last.id };
  }

  console.log(
    `redocument-embed done: team=${args.teamId} scanned=${String(scanned)} enqueued=${String(enqueued)} dryRun=${String(args.dryRun)} targetCollection=${args.targetCollection ?? '<default>'}`,
  );
}

runScript('redocument-embed', main);
