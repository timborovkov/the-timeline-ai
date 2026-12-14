CREATE TABLE IF NOT EXISTS "timeline_moments" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "team_id" uuid NOT NULL REFERENCES "teams"("id") ON DELETE CASCADE,
  "moment_key" text NOT NULL,
  "group_scope" text NOT NULL,
  "legacy_keys" text[] DEFAULT ARRAY[]::text[] NOT NULL,
  "kind" text NOT NULL,
  "event_class" text NOT NULL,
  "visual_weight" text NOT NULL,
  "visibility" "event_visibility" NOT NULL,
  "visibility_owner_user_id" uuid,
  "visibility_author_user_id" uuid,
  "visibility_user_ids" uuid[],
  "source" "event_source" NOT NULL,
  "source_label" text NOT NULL,
  "actor_label" text NOT NULL,
  "context_label" text NOT NULL,
  "started_at" timestamp with time zone NOT NULL,
  "ended_at" timestamp with time zone NOT NULL,
  "event_count" integer NOT NULL,
  "deterministic_title" text NOT NULL,
  "deterministic_subtitle" text,
  "deterministic_preview" text,
  "ai_title" text,
  "ai_summary" text,
  "ai_topic_labels" jsonb,
  "ai_model" text,
  "ai_prompt_version" text,
  "ai_generated_at" timestamp with time zone,
  "ai_source_fingerprint" text,
  "source_fingerprint" text NOT NULL,
  "evidence_revision" integer DEFAULT 0 NOT NULL,
  "headline_requested_at" timestamp with time zone,
  "metadata" jsonb DEFAULT '{}'::jsonb NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "timeline_moments_team_key_unq"
  ON "timeline_moments" USING btree ("team_id", "moment_key");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timeline_moments_team_ended_id_idx"
  ON "timeline_moments" USING btree ("team_id", "ended_at" DESC, "id" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timeline_moments_team_scope_ended_idx"
  ON "timeline_moments" USING btree ("team_id", "group_scope", "ended_at");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timeline_moments_team_source_ended_idx"
  ON "timeline_moments" USING btree ("team_id", "source", "ended_at" DESC);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timeline_moments_legacy_keys_idx"
  ON "timeline_moments" USING gin ("legacy_keys");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timeline_moments_headline_requested_idx"
  ON "timeline_moments" USING btree ("headline_requested_at") WHERE "headline_requested_at" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "timeline_moment_events" (
  "team_id" uuid NOT NULL,
  "moment_id" uuid NOT NULL REFERENCES "timeline_moments"("id") ON DELETE CASCADE,
  "raw_event_id" uuid NOT NULL REFERENCES "raw_events"("id") ON DELETE CASCADE,
  "occurred_at" timestamp with time zone NOT NULL,
  CONSTRAINT "timeline_moment_events_moment_id_raw_event_id_pk" PRIMARY KEY ("moment_id", "raw_event_id")
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "timeline_moment_events_team_raw_event_unq"
  ON "timeline_moment_events" USING btree ("team_id", "raw_event_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timeline_moment_events_moment_occurred_idx"
  ON "timeline_moment_events" USING btree ("moment_id", "occurred_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "timeline_moment_refresh_queue" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "team_id" uuid NOT NULL,
  "raw_event_id" uuid,
  "moment_id" uuid,
  "generation" integer DEFAULT 1 NOT NULL,
  "queued_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "timeline_moment_refresh_queue_event_unq"
  ON "timeline_moment_refresh_queue" USING btree ("raw_event_id") WHERE "raw_event_id" IS NOT NULL;
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "timeline_moment_refresh_queue_moment_unq"
  ON "timeline_moment_refresh_queue" USING btree ("moment_id") WHERE "moment_id" IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "timeline_moment_refresh_queue_team_queued_idx"
  ON "timeline_moment_refresh_queue" USING btree ("team_id", "queued_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "timeline_moment_reset_aliases" (
  "team_id" uuid NOT NULL,
  "raw_event_id" uuid NOT NULL REFERENCES "raw_events"("id") ON DELETE CASCADE,
  "keys" text[] NOT NULL,
  CONSTRAINT "timeline_moment_reset_aliases_team_id_raw_event_id_pk" PRIMARY KEY ("team_id", "raw_event_id")
);
--> statement-breakpoint
-- Every raw_events writer is covered without touching it: the trigger queues
-- the event and the shared materializer assigns it to a moment.
CREATE OR REPLACE FUNCTION queue_timeline_moment_refresh() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('timeline.lifecycle_cleanup', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'DELETE' THEN
    INSERT INTO timeline_moment_refresh_queue (team_id, moment_id)
      SELECT team_id, moment_id FROM timeline_moment_events
      WHERE team_id = OLD.team_id AND raw_event_id = OLD.id
    ON CONFLICT (moment_id) WHERE moment_id IS NOT NULL
      DO UPDATE SET generation = timeline_moment_refresh_queue.generation + 1;
    RETURN OLD;
  END IF;
  -- A change that lands while a drain holds the earlier version bumps the
  -- generation, so that drain leaves the row for the next one.
  INSERT INTO timeline_moment_refresh_queue (team_id, raw_event_id)
    VALUES (NEW.team_id, NEW.id)
  ON CONFLICT (raw_event_id) WHERE raw_event_id IS NOT NULL
    DO UPDATE SET generation = timeline_moment_refresh_queue.generation + 1;
  RETURN NEW;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER raw_events_queue_timeline_moment_insert
  AFTER INSERT ON raw_events
  FOR EACH ROW EXECUTE FUNCTION queue_timeline_moment_refresh();
--> statement-breakpoint
CREATE TRIGGER raw_events_queue_timeline_moment_update
  AFTER UPDATE ON raw_events
  FOR EACH ROW WHEN (
    OLD.visibility IS DISTINCT FROM NEW.visibility
    OR OLD.visibility_user_ids IS DISTINCT FROM NEW.visibility_user_ids
    OR OLD.visibility_owner_user_id IS DISTINCT FROM NEW.visibility_owner_user_id
    OR OLD.author_user_id IS DISTINCT FROM NEW.author_user_id
    OR OLD.occurred_at IS DISTINCT FROM NEW.occurred_at
    OR OLD.content_text IS DISTINCT FROM NEW.content_text
    OR OLD.content_audio_url IS DISTINCT FROM NEW.content_audio_url
    OR OLD.source_metadata IS DISTINCT FROM NEW.source_metadata
  )
  EXECUTE FUNCTION queue_timeline_moment_refresh();
--> statement-breakpoint
CREATE TRIGGER raw_events_queue_timeline_moment_delete
  BEFORE DELETE ON raw_events
  FOR EACH ROW EXECUTE FUNCTION queue_timeline_moment_refresh();
