ALTER TABLE "teams" ADD COLUMN IF NOT EXISTS "source_facet_generation" bigint DEFAULT 0 NOT NULL;
