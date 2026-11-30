UPDATE team_billing_accounts
SET plan_id = 'free', billing_state = CASE WHEN billing_state IN ('restricted', 'read_only', 'deletion_scheduled') THEN billing_state ELSE 'free' END,
    arrangement = 'standard', comp_reason = NULL, comp_expires_at = NULL,
    price_override_expires_at = NULL, enterprise_platform_fee_currency = NULL, spend_cap_cents = 0, included_discount_remaining_cents = 0,
    polar_product_id = NULL, polar_subscription_id = NULL, team_seat_terms = NULL,
    price_override = NULL, enterprise_platform_fee_cents = NULL, period_started_at = NULL, period_ends_at = NULL
WHERE plan_id NOT IN ('free', 'team', 'enterprise');
--> statement-breakpoint
ALTER TABLE team_billing_accounts ALTER COLUMN plan_id DROP DEFAULT;
--> statement-breakpoint
ALTER TYPE billing_plan_id RENAME TO billing_plan_id_retired;
--> statement-breakpoint
CREATE TYPE billing_plan_id AS ENUM ('free', 'team', 'enterprise');
--> statement-breakpoint
ALTER TABLE team_billing_accounts ALTER COLUMN plan_id TYPE billing_plan_id
USING (CASE WHEN plan_id IS NULL THEN NULL WHEN plan_id::text IN ('free', 'team', 'enterprise') THEN plan_id::text ELSE 'free' END)::billing_plan_id;
--> statement-breakpoint
ALTER TABLE billing_plan_history ALTER COLUMN plan_id TYPE billing_plan_id
USING (CASE WHEN plan_id IS NULL THEN NULL WHEN plan_id::text IN ('free', 'team', 'enterprise') THEN plan_id::text ELSE 'free' END)::billing_plan_id;
--> statement-breakpoint
ALTER TABLE billing_member_day_ledger ALTER COLUMN plan_id TYPE billing_plan_id
USING (CASE WHEN plan_id IS NULL THEN NULL WHEN plan_id::text IN ('free', 'team', 'enterprise') THEN plan_id::text ELSE 'free' END)::billing_plan_id;
--> statement-breakpoint
ALTER TABLE billing_usage_reservations ALTER COLUMN admitted_plan_id TYPE billing_plan_id
USING (CASE WHEN admitted_plan_id IS NULL THEN NULL WHEN admitted_plan_id::text IN ('free', 'team', 'enterprise') THEN admitted_plan_id::text ELSE 'free' END)::billing_plan_id;
--> statement-breakpoint
ALTER TABLE team_billing_accounts ALTER COLUMN plan_id SET DEFAULT 'free';
--> statement-breakpoint
DROP TYPE billing_plan_id_retired;
--> statement-breakpoint
ALTER TABLE team_billing_accounts ALTER COLUMN billing_state DROP DEFAULT;
--> statement-breakpoint
ALTER TYPE team_billing_state RENAME TO team_billing_state_retired;
--> statement-breakpoint
CREATE TYPE team_billing_state AS ENUM ('free', 'team_active', 'enterprise_active', 'balance_exhausted', 'payment_retry', 'past_due', 'grace', 'restricted', 'read_only', 'canceled', 'deletion_scheduled');
--> statement-breakpoint
ALTER TABLE team_billing_accounts ALTER COLUMN billing_state TYPE team_billing_state
USING (CASE WHEN billing_state IS NULL THEN NULL WHEN billing_state::text IN ('free', 'team_active', 'enterprise_active', 'balance_exhausted', 'payment_retry', 'past_due', 'grace', 'restricted', 'read_only', 'canceled', 'deletion_scheduled') THEN billing_state::text ELSE 'free' END)::team_billing_state;
--> statement-breakpoint
ALTER TABLE team_billing_accounts ALTER COLUMN billing_state SET DEFAULT 'free';
--> statement-breakpoint
DROP TYPE team_billing_state_retired;
