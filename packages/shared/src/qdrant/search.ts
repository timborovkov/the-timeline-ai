import type { Db } from '@timeline/db';

import { getBillingContext, runWithBillingContext } from '#src/billing/context.js';
import { embed as defaultEmbed, type EmbedResult } from '#src/llm/embed.js';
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

/** Query embedding and visibility-filtered vector search for one (team, user). */
export function createSemanticSearch(
  scope: { db: Db; teamId: string; userId: string },
  deps: SemanticSearchDeps,
) {
  const embedFn = deps.embed ?? defaultEmbed;
  return {
    /** Bills the query embedding as search unless the caller already runs in a billing context. */
    async embedQuery(text: string): Promise<number[]> {
      const run = () => embedFn({ text });
      const result = getBillingContext()
        ? await run()
        : await runWithBillingContext(
            { ...scope, operationClass: 'embedding', source: 'search' },
            run,
          );
      return result.vector;
    },
    search: deps.qdrantSearch ?? ((...args) => getQdrantClient().search(...args)),
  } satisfies { embedQuery: (text: string) => Promise<number[]>; search: QdrantSearchFn };
}
