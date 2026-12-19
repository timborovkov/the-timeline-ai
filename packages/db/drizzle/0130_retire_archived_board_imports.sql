ALTER TABLE board_import_rules ADD COLUMN retired_at timestamptz;
--> statement-breakpoint
UPDATE board_import_rules r SET retired_at = b.archived_at FROM boards b
WHERE b.team_id = r.team_id AND b.id = r.board_id AND b.archived_at IS NOT NULL;
--> statement-breakpoint
UPDATE board_import_links l SET state = 'paused' FROM board_import_rules r
WHERE l.team_id = r.team_id AND l.rule_id = r.id AND r.retired_at IS NOT NULL AND l.state = 'active';
--> statement-breakpoint
ALTER TABLE board_import_rules DROP CONSTRAINT board_import_rules_team_id_provider_external_account_id_res_key;
--> statement-breakpoint
CREATE UNIQUE INDEX board_import_live_source ON board_import_rules(team_id, provider, external_account_id, resource_id) WHERE retired_at IS NULL;
