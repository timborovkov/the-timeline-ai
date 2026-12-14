CREATE TABLE IF NOT EXISTS "timeline_source_facet_generations" (
  "team_id" uuid PRIMARY KEY NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "generation" bigint DEFAULT 0 NOT NULL
);
