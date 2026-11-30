ALTER TABLE google_calendar_imports
  ADD COLUMN notification_version integer NOT NULL DEFAULT 0,
  ADD COLUMN watch_channel_id uuid,
  ADD COLUMN watch_token_hash text,
  ADD COLUMN watch_resource_id text,
  ADD COLUMN watch_expires_at timestamptz,
  ADD COLUMN watch_message_number text;
CREATE UNIQUE INDEX google_calendar_imports_watch_idx ON google_calendar_imports(watch_channel_id);
ALTER TABLE website_runs
  ADD COLUMN provider_crawl_id text,
  ADD COLUMN next_provider_check_at timestamptz,
  ADD COLUMN provider_notified_at timestamptz;
CREATE UNIQUE INDEX website_runs_crawl_idx ON website_runs(provider_crawl_id);
