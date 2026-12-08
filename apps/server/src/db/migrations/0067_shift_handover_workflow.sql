-- Two-step shift handover: the cashier submits a count (pending_handover),
-- the next cashier counts blind, which closes that shift and opens the new one.
ALTER TABLE shifts DROP CONSTRAINT IF EXISTS shifts_status_ck;
ALTER TABLE shifts ADD CONSTRAINT shifts_status_ck
  CHECK (status IN ('open', 'pending_handover', 'closed'));

DROP INDEX IF EXISTS uq_shifts_one_open_per_user;
CREATE UNIQUE INDEX IF NOT EXISTS uq_shifts_one_active_per_user
  ON shifts(user_id) WHERE status IN ('open', 'pending_handover');

ALTER TABLE shifts
  ADD COLUMN IF NOT EXISTS declared_balance NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS declared_counts JSONB,
  ADD COLUMN IF NOT EXISTS handover_at TIMESTAMPTZ;
