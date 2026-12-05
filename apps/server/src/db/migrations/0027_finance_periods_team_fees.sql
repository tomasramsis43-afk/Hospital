-- Accounting period closing + payments of medical-team fees (settles account 2400).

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

-- Safety net below the service check: nothing can be inserted into a closed month.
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
$$ LANGUAGE plpgsql;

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
