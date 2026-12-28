-- Merging objects used to leave linked evidence, comment mentions and handoffs
-- on the object that disappeared. Move them to the object that survived.
-- Inactive workspaces are skipped because their write guard would reject the
-- update and fail the deploy. Nothing is deleted: evidence the survivor already
-- has stays on the old cluster.
CREATE TEMP TABLE merged_object_survivors AS
WITH RECURSIVE chain AS (
  SELECT e.id AS merged_id, e.team_id, e.merged_into_id AS survivor_id, 1 AS depth
  FROM entities e
  JOIN teams t ON t.id = e.team_id
  WHERE e.merged_into_id IS NOT NULL
    AND t.disabled_at IS NULL AND t.deletion_started_at IS NULL AND t.deleted_at IS NULL
  UNION ALL
  SELECT chain.merged_id, chain.team_id, next.merged_into_id, chain.depth + 1
  FROM chain
  JOIN entities next ON next.id = chain.survivor_id AND next.team_id = chain.team_id
  WHERE next.merged_into_id IS NOT NULL AND chain.depth < 50
)
SELECT DISTINCT ON (chain.merged_id) chain.merged_id, chain.team_id, chain.survivor_id
FROM chain
JOIN entities survivor ON survivor.id = chain.survivor_id
  AND survivor.team_id = chain.team_id
  AND survivor.merged_into_id IS NULL
ORDER BY chain.merged_id, chain.depth DESC;
--> statement-breakpoint
CREATE TEMP TABLE merged_object_clusters AS
SELECT c.id AS cluster_id, c.team_id, s.survivor_id,
  COALESCE(
    own.id,
    first_value(c.id) OVER (PARTITION BY s.survivor_id ORDER BY c.created_at, c.id)
  ) AS kept_id
FROM merged_object_survivors s
JOIN artifact_clusters c ON c.team_id = s.team_id AND c.canonical_entity_id = s.merged_id
LEFT JOIN artifact_clusters own
  ON own.team_id = s.team_id AND own.canonical_entity_id = s.survivor_id;
--> statement-breakpoint
UPDATE artifact_evidence_associations a
SET cluster_id = movable.kept_id
FROM (
  SELECT DISTINCT ON (m.kept_id, x.evidence_id, x.role, x.association_source) x.id, m.kept_id
  FROM merged_object_clusters m
  JOIN artifact_evidence_associations x ON x.team_id = m.team_id AND x.cluster_id = m.cluster_id
  WHERE m.cluster_id <> m.kept_id
    AND NOT EXISTS (
      SELECT 1 FROM artifact_evidence_associations existing
      WHERE existing.team_id = x.team_id
        AND existing.cluster_id = m.kept_id
        AND existing.evidence_id = x.evidence_id
        AND existing.role = x.role
        AND existing.association_source = x.association_source
    )
  ORDER BY m.kept_id, x.evidence_id, x.role, x.association_source, x.created_at, x.id
) movable
WHERE a.id = movable.id;
--> statement-breakpoint
UPDATE artifact_cluster_anchors a
SET cluster_id = m.kept_id
FROM merged_object_clusters m
WHERE a.team_id = m.team_id AND a.cluster_id = m.cluster_id AND m.cluster_id <> m.kept_id;
--> statement-breakpoint
UPDATE reconciliation_outputs o
SET cluster_id = m.kept_id
FROM merged_object_clusters m
WHERE o.team_id = m.team_id AND o.cluster_id = m.cluster_id AND m.cluster_id <> m.kept_id;
--> statement-breakpoint
UPDATE artifact_clusters c
SET canonical_entity_id = m.survivor_id, updated_at = now()
FROM merged_object_clusters m
WHERE c.id = m.cluster_id AND m.cluster_id = m.kept_id;
--> statement-breakpoint
UPDATE object_note_mentions n
SET entity_id = s.survivor_id
FROM merged_object_survivors s
WHERE n.team_id = s.team_id AND n.entity_id = s.merged_id;
--> statement-breakpoint
UPDATE handoff_snapshots h
SET project_id = s.survivor_id
FROM merged_object_survivors s
WHERE h.team_id = s.team_id AND h.project_id = s.merged_id;
--> statement-breakpoint
DROP TABLE merged_object_clusters;
--> statement-breakpoint
DROP TABLE merged_object_survivors;
