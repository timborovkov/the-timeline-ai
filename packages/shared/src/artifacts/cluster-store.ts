import {
  artifactClusterAnchors,
  artifactClusters,
  artifactEvidenceAssociations,
  entities,
  reconciliationOutputs,
  type Db,
} from '@timeline/db';
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';

import type {
  ArtifactAnchorInput,
  ArtifactEvidenceInput,
  ArtifactReconcileResult,
} from '#src/artifacts/index.js';
import { UUID_RE } from '#src/identifiers.js';

function normalizeAnchor(input: ArtifactAnchorInput): ArtifactAnchorInput | null {
  const type = input.type
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_.:-]+/g, '_');
  const value = input.value.trim().toLowerCase();
  if (!type || !value) return null;
  const normalized: ArtifactAnchorInput = {
    type,
    value,
    strength: input.strength ?? 'structured',
  };
  if (input.metadata !== undefined) normalized.metadata = input.metadata;
  if (input.metadataPatch !== undefined) normalized.metadataPatch = input.metadataPatch;
  return normalized;
}

export function uniqueAnchors(inputs: ArtifactAnchorInput[]): ArtifactAnchorInput[] {
  const seen = new Set<string>();
  const result: ArtifactAnchorInput[] = [];
  for (const input of inputs) {
    const anchor = normalizeAnchor(input);
    if (!anchor) continue;
    const key = `${anchor.type}\0${anchor.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(anchor);
  }
  return result;
}

export function teamScopedAnchorWhere(teamId: string, matchClauses: SQL[]): SQL | undefined {
  if (matchClauses.length === 0) return undefined;
  return and(eq(artifactClusterAnchors.teamId, teamId), or(...matchClauses));
}

export async function findClusterByAnchors(
  db: Db,
  teamId: string,
  anchors: ArtifactAnchorInput[],
): Promise<string | null> {
  const matchableAnchors = anchors.filter((anchor) => anchor.strength !== 'semantic');
  if (matchableAnchors.length === 0) return null;
  const clauses = matchableAnchors.map(
    (anchor) =>
      sql`(${artifactClusterAnchors.anchorType} = ${anchor.type} AND ${artifactClusterAnchors.anchorValue} = ${anchor.value})`,
  );
  const where = teamScopedAnchorWhere(teamId, clauses);
  if (!where) return null;
  const rows = await db
    .select({
      clusterId: artifactClusterAnchors.clusterId,
      createdAt: artifactClusterAnchors.createdAt,
    })
    .from(artifactClusterAnchors)
    .where(where)
    .orderBy(artifactClusterAnchors.createdAt)
    .limit(1);
  return rows[0]?.clusterId ?? null;
}

export async function findClusterByEntity(
  db: Db,
  teamId: string,
  entityId: string | null | undefined,
): Promise<string | null> {
  if (!entityId || !UUID_RE.test(entityId)) return null;
  const rows = await db
    .select({ id: artifactClusters.id })
    .from(artifactClusters)
    .where(
      and(
        eq(artifactClusters.teamId, teamId),
        eq(artifactClusters.canonicalEntityId, entityId),
        isNull(artifactClusters.archivedAt),
      ),
    )
    .limit(1);
  return rows[0]?.id ?? null;
}

export async function createCluster(
  db: Db,
  input: ArtifactEvidenceInput,
): Promise<ArtifactReconcileResult> {
  const inserted = await db
    .insert(artifactClusters)
    .values({
      teamId: input.teamId,
      artifactClusterKind: input.artifactClusterKind ?? 'other',
      artifactType: input.artifactType,
      canonicalName: input.canonicalName,
      status: input.status ?? 'open',
      canonicalEntityId: input.canonicalEntityId ?? null,
      metadata: input.metadata ?? {},
    })
    .onConflictDoNothing()
    .returning({ id: artifactClusters.id });
  const id = inserted[0]?.id;
  if (id) return { clusterId: id, created: true };

  const fallback = await findClusterByEntity(db, input.teamId, input.canonicalEntityId);
  if (fallback) return { clusterId: fallback, created: false };
  throw new Error('artifact_cluster_create_failed');
}

export async function clusterForLinkedObject(
  db: Db,
  input: { teamId: string; objectId: string | null },
): Promise<string | null> {
  if (!input.objectId) return null;
  const existing = await findClusterByEntity(db, input.teamId, input.objectId);
  if (existing) return existing;
  const [object] = await db
    .select({
      id: entities.id,
      type: entities.type,
      canonicalName: entities.canonicalName,
    })
    .from(entities)
    .where(and(eq(entities.id, input.objectId), eq(entities.teamId, input.teamId)))
    .limit(1);
  if (!object) return null;
  const created = await createCluster(db, {
    teamId: input.teamId,
    artifactType: object.type,
    canonicalName: object.canonicalName,
    canonicalEntityId: object.id,
    role: 'related_context',
    strength: 'hard',
  });
  return created.clusterId;
}

/**
 * Moves merged objects' evidence onto the survivor. A team has at most one
 * cluster per object, so extra clusters are folded into the one that is kept.
 */
export async function transferObjectClusters(
  tx: Pick<Db, 'delete' | 'execute' | 'select' | 'update'>,
  input: { teamId: string; fromObjectIds: string[]; toObjectId: string },
): Promise<void> {
  const clusters = await tx
    .select({ id: artifactClusters.id, objectId: artifactClusters.canonicalEntityId })
    .from(artifactClusters)
    .where(
      and(
        eq(artifactClusters.teamId, input.teamId),
        inArray(artifactClusters.canonicalEntityId, [input.toObjectId, ...input.fromObjectIds]),
      ),
    )
    .orderBy(asc(artifactClusters.createdAt), asc(artifactClusters.id))
    .for('update');
  const kept = clusters.find((cluster) => cluster.objectId === input.toObjectId) ?? clusters[0];
  if (!kept) return;

  for (const { id } of clusters) {
    if (id === kept.id) continue;
    await tx.execute(sql`
      DELETE FROM ${artifactEvidenceAssociations} AS moved
      USING ${artifactEvidenceAssociations} AS existing
      WHERE moved.team_id = ${input.teamId}
        AND moved.cluster_id = ${id}
        AND existing.team_id = moved.team_id
        AND existing.cluster_id = ${kept.id}
        AND existing.evidence_id = moved.evidence_id
        AND existing.role = moved.role
        AND existing.association_source = moved.association_source
    `);
    for (const table of [
      artifactEvidenceAssociations,
      artifactClusterAnchors,
      reconciliationOutputs,
    ]) {
      await tx
        .update(table)
        .set({ clusterId: kept.id })
        .where(and(eq(table.teamId, input.teamId), eq(table.clusterId, id)));
    }
    await tx
      .delete(artifactClusters)
      .where(and(eq(artifactClusters.teamId, input.teamId), eq(artifactClusters.id, id)));
  }
  if (kept.objectId !== input.toObjectId)
    await tx
      .update(artifactClusters)
      .set({ canonicalEntityId: input.toObjectId, updatedAt: new Date() })
      .where(and(eq(artifactClusters.teamId, input.teamId), eq(artifactClusters.id, kept.id)));
}
