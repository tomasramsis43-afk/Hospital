-- Shift handover: the next cashier counts what was physically handed over.
-- opening_balance remains the actual counted cash used by drawer calculations.
ALTER TABLE shifts
  ADD COLUMN IF NOT EXISTS handover_expected_balance NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS opening_variance NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS handover_from_shift_id INT REFERENCES shifts(id),
  ADD COLUMN IF NOT EXISTS handover_from_user_id INT REFERENCES users(id);

CREATE INDEX IF NOT EXISTS idx_shifts_handover_source
  ON shifts(handover_from_shift_id);
