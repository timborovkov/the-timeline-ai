ALTER TYPE integration_provider ADD VALUE IF NOT EXISTS 'granola';
--> statement-breakpoint
ALTER TABLE team_provider_resource_shares ADD COLUMN capture_history text;
--> statement-breakpoint
ALTER TABLE integration_webhook_subscriptions ADD COLUMN signing_secret_ciphertext bytea, ADD COLUMN signing_secret_iv bytea, ADD COLUMN signing_secret_tag bytea;

--> statement-breakpoint
ALTER TABLE integrations ADD COLUMN capture_generation integer NOT NULL DEFAULT 0;
