CREATE INDEX IF NOT EXISTS document_versions_team_source_event_idx
  ON document_versions (team_id, source_event_id)
  WHERE source_event_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS calendar_events_team_scheduled_raw_event_idx
  ON calendar_events (team_id, scheduled_raw_event_id)
  WHERE scheduled_raw_event_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS calendar_events_team_start_at_raw_event_idx
  ON calendar_events (team_id, start_at_raw_event_id)
  WHERE start_at_raw_event_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS artifact_evidence_associations_team_raw_event_idx
  ON artifact_evidence_associations (team_id, raw_event_id)
  WHERE raw_event_id IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reconciliation_outputs_team_kind_status_idx
  ON reconciliation_outputs (team_id, output_kind, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS reconciliation_outputs_source_raw_event_ids_idx
  ON reconciliation_outputs
  USING gin (jsonb_path_query_array(source_refs, '$[*].rawEventId'));
