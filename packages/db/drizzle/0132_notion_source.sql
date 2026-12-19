ALTER TYPE integration_provider ADD VALUE IF NOT EXISTS 'notion';
--> statement-breakpoint
CREATE INDEX raw_events_notion_page_observed_idx
  ON raw_events (team_id, (source_metadata ->> 'integration_id'), (source_metadata -> 'notion' ->> 'page_id'), created_at DESC, id DESC)
  WHERE source_metadata ->> 'provider' = 'notion';
