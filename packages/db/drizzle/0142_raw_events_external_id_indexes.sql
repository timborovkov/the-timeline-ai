CREATE INDEX IF NOT EXISTS raw_events_team_external_object_idx
  ON raw_events (team_id, (source_metadata ->> 'external_object_id'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS raw_events_team_external_event_idx
  ON raw_events (team_id, (source_metadata ->> 'external_event_id'));
