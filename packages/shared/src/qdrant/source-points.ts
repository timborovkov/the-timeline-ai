import { EMBEDDING_MODELS_WITH_POINTS } from '#src/llm/models.js';
import { getQdrantClient } from '#src/qdrant/client.js';
import { buildPointId, type PointScope } from '#src/qdrant/point-id.js';

export interface PointSource {
  scope: PointScope;
  sourceId: string;
}

/**
 * Delete every vector for these sources under each embedding model that may still own
 * points, including the deterministic ids written before chunked source payloads.
 */
export async function deleteSourcePoints(
  teamId: string,
  sources: readonly PointSource[],
  opts: { verifyDeleted?: boolean } = {},
): Promise<void> {
  if (sources.length === 0) return;
  const client = getQdrantClient();
  const verify = opts.verifyDeleted ? { verifyDeleted: true } : {};
  for (const model of EMBEDDING_MODELS_WITH_POINTS) {
    for (const source of sources) {
      await client.deletePointsForSource({ teamId, ...source, model, ...verify });
    }
  }
  await client.deletePoints(
    EMBEDDING_MODELS_WITH_POINTS.flatMap((model) =>
      sources.map((source) => buildPointId(source.scope, source.sourceId, model)),
    ),
    verify,
  );
}
