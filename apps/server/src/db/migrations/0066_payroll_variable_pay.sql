-- Variable pay: monthly allowances, bonuses and overtime (earnings) and penalties (deductions),
-- entered per employee and period, then folded into the payroll run.
CREATE TABLE IF NOT EXISTS payroll_adjustments (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  period_year INT NOT NULL,
  period_month INT NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('allowance', 'bonus', 'overtime', 'penalty')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  note VARCHAR(300),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_at TIMESTAMPTZ,
  voided_by INT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_payroll_adjustments_period
  ON payroll_adjustments (branch_id, period_year, period_month) WHERE voided_at IS NULL;

ALTER TABLE payroll_adjustments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON payroll_adjustments;
CREATE POLICY tenant_isolation ON payroll_adjustments FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  );

-- What each payroll line took from the adjustments.
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS variable_pay NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS penalty_deduction NUMERIC(14,2) NOT NULL DEFAULT 0;
