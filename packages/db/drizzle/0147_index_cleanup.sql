-- The onboarding checklist counts a workspace's questions, and had no index to
-- do it without reading every workspace's messages.
CREATE INDEX IF NOT EXISTS chat_messages_team_role_idx ON chat_messages (team_id, role);
--> statement-breakpoint
-- Each index below is a leading prefix of another index on the same table, so
-- it answers no query of its own and only slows writes.
DROP INDEX IF EXISTS artifact_evidence_associations_team_cluster_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS document_chunks_team_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS documents_team_folder_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS entities_team_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS entities_team_type_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS entity_relationships_from_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS entity_relationships_team_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS object_changes_team_entity_changed_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS object_notes_team_entity_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS raw_events_team_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS raw_events_team_occurred_idx;
