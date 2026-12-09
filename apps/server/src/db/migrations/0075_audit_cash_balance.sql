-- Every audit row also carries who did it (by name, as it was then) and the branch cash balance
-- after the movement and just before it. The hash chain payload is unchanged, so rows sealed earlier still verify.
ALTER TABLE audit_log
  ADD COLUMN IF NOT EXISTS actor_name VARCHAR(200),
  ADD COLUMN IF NOT EXISTS cash_before NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS cash_after NUMERIC(14,2);
