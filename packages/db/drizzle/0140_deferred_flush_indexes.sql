CREATE INDEX IF NOT EXISTS raw_events_billing_deferred_flush_idx
  ON raw_events ((COALESCE(source_metadata ->> 'billing_enrichment_checked_at', '')), id)
  WHERE source_metadata ->> 'billing_enrichment_deferred' = 'true';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS raw_events_transcription_deferred_flush_idx
  ON raw_events ((COALESCE(source_metadata ->> 'transcription_deferred_checked_at', '')), id)
  WHERE source_metadata ->> 'transcription_deferred' = 'true';
--> statement-breakpoint
-- Evidence upserts rewrite existing rows, so dead rows build up slowly. At the
-- default 20% trigger this table can go weeks between vacuums; use 5%.
ALTER TABLE reconciliation_evidence SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_analyze_scale_factor = 0.05);
