-- Keep the predicate identical to billingReservationSettlementPending in
-- src/schema/billing.ts; the settlement sweep uses this index only then.
CREATE INDEX IF NOT EXISTS billing_usage_reservations_settlement_pending_idx
  ON billing_usage_reservations (team_id)
  WHERE (state = 'reserved' AND metadata ->> 'pending_settlement' = 'true')
     OR (state IN ('reserved', 'expired') AND (metadata ->> 'worker_settlement_pending' = 'true' OR metadata ->> 'provider_completed' = 'true'))
     OR metadata ->> 'pending_failed_attempt_settlement' = 'true';
