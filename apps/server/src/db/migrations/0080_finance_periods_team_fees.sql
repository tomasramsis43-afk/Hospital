-- Accounting period closing and payments of the medical-team fees that completed surgeries
-- accrue in account 2400. Recovered from the feat/finance-reports branch, which was merged into
-- feat/surgery-fees-ledger after that branch had already reached main.

CREATE TABLE IF NOT EXISTS accounting_periods (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  period_year INT NOT NULL CHECK (period_year BETWEEN 2000 AND 2100),
  period_month INT NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  status VARCHAR(10) NOT NULL DEFAULT 'closed' CHECK (status IN ('closed', 'open')),
  closed_by INT REFERENCES users(id),
  closed_at TIMESTAMPTZ,
  reopened_by INT REFERENCES users(id),
  reopened_at TIMESTAMPTZ,
  reopen_reason TEXT,
  UNIQUE (branch_id, period_year, period_month)
);

-- Safety net below the service check: nothing can be posted into a closed month.
CREATE OR REPLACE FUNCTION refuse_closed_period() RETURNS trigger AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM accounting_periods p
     WHERE p.branch_id = NEW.branch_id AND p.status = 'closed'
       AND p.period_year = EXTRACT(YEAR FROM NEW.entry_date)::int
       AND p.period_month = EXTRACT(MONTH FROM NEW.entry_date)::int
  ) THEN
    RAISE EXCEPTION 'الفترة المحاسبية مقفلة' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_journal_entries_closed_period ON journal_entries;
CREATE TRIGGER trg_journal_entries_closed_period
  BEFORE INSERT ON journal_entries FOR EACH ROW EXECUTE FUNCTION refuse_closed_period();

CREATE TABLE IF NOT EXISTS team_fee_payments (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(10) NOT NULL CHECK (method IN ('cash', 'bank')),
  note VARCHAR(300),
  journal_entry_id BIGINT REFERENCES journal_entries(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_team_fee_payments_user ON team_fee_payments(user_id);

-- Branch isolation, in the same form as the other cash tables (0005): a request that set its
-- branch sees only that branch. other_receipts and cash_expense_requests carry branch_id but had
-- no policy, unlike every other cash table.
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['accounting_periods', 'team_fee_payments', 'other_receipts', 'cash_expense_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I FOR ALL
      USING (current_setting('app.roles', true) LIKE '%%super_admin%%'
             OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
             OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
      WITH CHECK (current_setting('app.roles', true) LIKE '%%super_admin%%'
             OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
             OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)$p$, t);
  END LOOP;
END $$;
