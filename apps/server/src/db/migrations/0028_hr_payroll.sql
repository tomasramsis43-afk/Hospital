-- Payroll MVP linked to employees + attendance
ALTER TABLE employees ADD COLUMN IF NOT EXISTS base_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0);

CREATE TABLE IF NOT EXISTS payroll_runs (
  id SERIAL PRIMARY KEY,
  period_year INT NOT NULL,
  period_month INT NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  status VARCHAR(20) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'approved', 'paid')),
  total_gross NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_deductions NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_net NUMERIC(14,2) NOT NULL DEFAULT 0,
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  approved_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  approved_at TIMESTAMPTZ,
  UNIQUE (branch_id, period_year, period_month)
);

CREATE TABLE IF NOT EXISTS payroll_lines (
  id BIGSERIAL PRIMARY KEY,
  run_id INT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id INT NOT NULL REFERENCES employees(id),
  base_salary NUMERIC(14,2) NOT NULL DEFAULT 0,
  present_days INT NOT NULL DEFAULT 0,
  absent_days INT NOT NULL DEFAULT 0,
  gross NUMERIC(14,2) NOT NULL DEFAULT 0,
  deductions NUMERIC(14,2) NOT NULL DEFAULT 0,
  net NUMERIC(14,2) NOT NULL DEFAULT 0,
  UNIQUE (run_id, employee_id)
);
CREATE INDEX IF NOT EXISTS idx_payroll_runs_branch ON payroll_runs(branch_id, period_year DESC, period_month DESC);

ALTER TABLE payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON payroll_runs;
CREATE POLICY tenant_isolation ON payroll_runs FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  );
DROP POLICY IF EXISTS tenant_isolation ON payroll_lines;
CREATE POLICY tenant_isolation ON payroll_lines FOR ALL
  USING (
    EXISTS (
      SELECT 1 FROM payroll_runs r
      WHERE r.id = payroll_lines.run_id
        AND (
          current_setting('app.roles', true) LIKE '%super_admin%'
          OR r.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
        )
    )
  );
