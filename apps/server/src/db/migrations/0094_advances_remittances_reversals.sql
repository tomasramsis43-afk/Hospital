-- P5 of the forensic audit: three missing facilities.
--
-- F-REV-07  Patient advances. Money taken before the service is a liability (2460) until it pays an
--           invoice. patient_deposits records money in (deposit) and money handed back (refund); an
--           invoice paid from the advance is an ordinary payment with method 'deposit' (Dr 2460 / Cr 1300),
--           so it releases doctor shares and routes the patient like any other payment. A patient's
--           advance balance = deposits - refunds - deposit payments + deposit refunds of invoices.
-- F-HR-02   Remitting payroll withholdings. Income tax and employee insurance withheld (2420) and the
--           employer's insurance (2430) are paid to the authority: Dr 2420/2430 / Cr bank or main safe.
-- F-GL-07   Reversing a manual journal. The reversal is its own entry with the lines swapped and
--           reversal_of pointing at the original; an entry is reversed at most once.

INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('2460', 'دفعات مقدمة من المرضى', 'Patient advance payments', 'liability', true)
ON CONFLICT (code) DO NOTHING;

-- ---------------------------------------------------------------- patient advances
CREATE TABLE IF NOT EXISTS patient_deposits (
  id BIGSERIAL PRIMARY KEY,
  receipt_number VARCHAR(40) NOT NULL UNIQUE,
  patient_id INT NOT NULL REFERENCES patients(id),
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('deposit', 'refund')),
  method VARCHAR(20) NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  shift_id BIGINT REFERENCES shifts(id),
  book_receipt_number VARCHAR(60),
  reason TEXT,
  approved_by INT REFERENCES users(id),
  created_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (method <> 'cash' OR shift_id IS NOT NULL),
  CHECK (kind = 'deposit' OR reason IS NOT NULL)
);
CREATE SEQUENCE IF NOT EXISTS patient_deposit_seq START 1;
CREATE INDEX IF NOT EXISTS idx_patient_deposits_patient ON patient_deposits(patient_id);
CREATE INDEX IF NOT EXISTS idx_patient_deposits_shift ON patient_deposits(shift_id) WHERE shift_id IS NOT NULL;

ALTER TABLE payments DROP CONSTRAINT IF EXISTS payments_method_check;
ALTER TABLE payments ADD CONSTRAINT payments_method_check CHECK (method IN ('cash', 'card', 'transfer', 'deposit'));

-- ---------------------------------------------------------------- withholdings remittance
CREATE TABLE IF NOT EXISTS payroll_remittances (
  id BIGSERIAL PRIMARY KEY,
  account_code VARCHAR(20) NOT NULL CHECK (account_code IN ('2420', '2430')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(10) NOT NULL CHECK (method IN ('bank', 'cash')),
  period_year INT CHECK (period_year BETWEEN 2000 AND 2100),
  period_month INT CHECK (period_month BETWEEN 1 AND 12),
  reference VARCHAR(100) NOT NULL,
  journal_entry_id BIGINT NOT NULL REFERENCES journal_entries(id),
  created_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------------------------------------------------------------- journal reversal
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS reversal_of BIGINT REFERENCES journal_entries(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_journal_entries_reversal_of ON journal_entries(reversal_of) WHERE reversal_of IS NOT NULL;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['patient_deposits', 'payroll_remittances'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I FOR ALL USING (
      current_setting('app.roles', true) LIKE '%%super_admin%%'
      OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
    ) WITH CHECK (
      current_setting('app.roles', true) LIKE '%%super_admin%%'
      OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
    )$p$, t);
  END LOOP;
END $$;
