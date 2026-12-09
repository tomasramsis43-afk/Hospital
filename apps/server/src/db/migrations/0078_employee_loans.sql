-- Employee advances and loans: requested by HR, approved by someone else, paid out from the
-- main safe (1110) or the bank (1200) into 1500 (custody and advances), then repaid by
-- monthly installments that payroll deducts. An advance is a loan with one installment.
CREATE TABLE IF NOT EXISTS employee_loans (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('advance', 'loan')),
  principal NUMERIC(14,2) NOT NULL CHECK (principal > 0),
  installments INT NOT NULL CHECK (installments BETWEEN 1 AND 60),
  installment_amount NUMERIC(14,2) NOT NULL CHECK (installment_amount > 0),
  start_year INT NOT NULL,
  start_month INT NOT NULL CHECK (start_month BETWEEN 1 AND 12),
  reason VARCHAR(300),
  status VARCHAR(12) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled', 'disbursed', 'settled')),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  requested_by INT REFERENCES users(id),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by INT REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note VARCHAR(300),
  disbursed_by INT REFERENCES users(id),
  disbursed_at TIMESTAMPTZ,
  disburse_method VARCHAR(10) CHECK (disburse_method IN ('cash', 'bank')),
  disburse_entry_number VARCHAR(40),
  settled_at TIMESTAMPTZ,
  CHECK (kind = 'loan' OR installments = 1)
);
CREATE INDEX IF NOT EXISTS idx_employee_loans_employee ON employee_loans (employee_id, status);
CREATE INDEX IF NOT EXISTS idx_employee_loans_branch ON employee_loans (branch_id, status);

-- One row per loan per payroll run. Rows of a draft run are rebuilt when the run is regenerated.
CREATE TABLE IF NOT EXISTS employee_loan_repayments (
  id BIGSERIAL PRIMARY KEY,
  loan_id BIGINT NOT NULL REFERENCES employee_loans(id),
  run_id INT NOT NULL REFERENCES payroll_runs(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (loan_id, run_id)
);
CREATE INDEX IF NOT EXISTS idx_employee_loan_repayments_run ON employee_loan_repayments (run_id);

ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS loan_deduction NUMERIC(14,2) NOT NULL DEFAULT 0;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['employee_loans', 'employee_loan_repayments'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I FOR ALL
      USING (current_setting('app.roles', true) LIKE '%%super_admin%%'
             OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
      WITH CHECK (current_setting('app.roles', true) LIKE '%%super_admin%%'
             OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)$p$, t);
  END LOOP;
END $$;
