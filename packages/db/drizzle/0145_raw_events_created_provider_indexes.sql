-- Reads that order or bound raw_events by created_at (the arrived-in-window
-- timeline read, job recovery) had no index on it and read the whole team.
CREATE INDEX IF NOT EXISTS raw_events_team_created_idx
  ON raw_events (team_id, created_at);
--> statement-breakpoint
-- Keep the predicate identical to rawEventExtractionPending in
-- src/schema/raw-events.ts; job recovery's stuck-extraction reads use this
-- index only then.
CREATE INDEX IF NOT EXISTS raw_events_extraction_pending_idx
  ON raw_events (team_id, created_at)
  WHERE visibility = 'team'
    AND content_text IS NOT NULL
    AND source_metadata ->> 'extracted_at' IS NULL
    AND source_metadata ->> 'extraction_model_version' IS NULL
    AND source_metadata ->> 'extraction_failed_at' IS NULL
    AND source_metadata ->> 'reconcile_giveup_extract' IS NULL;
--> statement-breakpoint
-- Provider-filtered reads (timeline origin filters, integration search
-- scopes, moment lookups) page by occurred_at within one provider. Any
-- `->> 'provider' = value` filter implies the predicate, bound parameter or not.
CREATE INDEX IF NOT EXISTS raw_events_team_provider_occurred_id_idx
  ON raw_events (team_id, (source_metadata ->> 'provider'), occurred_at, id)
  WHERE source_metadata ->> 'provider' IS NOT NULL;
