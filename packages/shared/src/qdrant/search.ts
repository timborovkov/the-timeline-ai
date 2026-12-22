import type { Db } from '@timeline/db';

import { getBillingContext, runWithBillingContext } from '#src/billing/context.js';
import { embed as defaultEmbed, type EmbedResult } from '#src/llm/embed.js';
import { TIMELINE_MODELS } from '#src/llm/models.js';
import { getQdrantClient, type SearchHit, type SearchOpts } from '#src/qdrant/client.js';

export type QdrantSearchFn = (
  teamId: string,
  userId: string,
  vector: number[],
  opts: SearchOpts,
) => Promise<SearchHit[]>;

export interface SemanticSearchDeps {
  /** Tests pass a deterministic stub; production uses the OpenRouter-backed `llm.embed`. */
  embed?: (input: { text: string }) => Promise<EmbedResult>;
  /** Tests pass a fake; production uses the module-cached Qdrant client. */
  qdrantSearch?: QdrantSearchFn;
}

export type SemanticSearch = ReturnType<typeof createSemanticSearch>;

// Bounds memory for long-lived scopes such as a worker job that searches many distinct queries.
const MEMOIZED_QUERY_LIMIT = 32;

/**
 * Query embedding and visibility-filtered vector search for one (team, user).
 *
 * Query vectors are memoized for the life of this instance, which a team scope creates once
 * per request or job, so one agent turn embeds each query once across notes, events and
 * documents. The memo is never shared across scopes, so it cannot cross team or user lines.
 */
export function createSemanticSearch(
  scope: { db: Db; teamId: string; userId: string },
  deps: SemanticSearchDeps,
) {
  const embedFn = deps.embed ?? defaultEmbed;
  const vectors = new Map<string, Promise<number[]>>();

  /** Bills the query embedding as search unless the caller already runs in a billing context. */
  async function embedUncached(text: string): Promise<number[]> {
    const run = () => embedFn({ text });
    const result = getBillingContext()
      ? await run()
      : await runWithBillingContext(
          { ...scope, operationClass: 'embedding', source: 'search' },
          run,
        );
    return result.vector;
  }

  return {
    embedQuery(text: string): Promise<number[]> {
      const key = `${TIMELINE_MODELS.embedding.id}\0${text}`;
      const cached = vectors.get(key);
      if (cached) return cached;
      // Memoize the pending promise: retrieval searches its sources in parallel.
      const pending = embedUncached(text);
      vectors.set(key, pending);
      pending.catch(() => {
        if (vectors.get(key) === pending) vectors.delete(key);
      });
      const oldest = vectors.keys().next().value;
      if (vectors.size > MEMOIZED_QUERY_LIMIT && oldest !== undefined) vectors.delete(oldest);
      return pending;
    },
    search: deps.qdrantSearch ?? ((...args) => getQdrantClient().search(...args)),
  } satisfies { embedQuery: (text: string) => Promise<number[]>; search: QdrantSearchFn };
}
