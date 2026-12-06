-- HR leaves: requests with approval, and an annual balance per employee.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS annual_leave_days INT NOT NULL DEFAULT 21
  CHECK (annual_leave_days BETWEEN 0 AND 60);

CREATE TABLE IF NOT EXISTS leave_requests (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  leave_type VARCHAR(20) NOT NULL
    CHECK (leave_type IN ('annual', 'casual', 'sick', 'maternity', 'unpaid', 'other_paid')),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  days INT NOT NULL CHECK (days BETWEEN 1 AND 365),
  reason VARCHAR(300),
  status VARCHAR(12) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_by INT REFERENCES users(id),
  decided_by INT REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note VARCHAR(300),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_leave_employee ON leave_requests(employee_id, status, start_date);
CREATE INDEX IF NOT EXISTS idx_leave_branch_status ON leave_requests(branch_id, status, start_date);

ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON leave_requests;
CREATE POLICY tenant_isolation ON leave_requests FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  );
