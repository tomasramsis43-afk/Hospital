-- HR foundation: employees + daily attendance (MVP)
CREATE TABLE IF NOT EXISTS employees (
  id SERIAL PRIMARY KEY,
  employee_code VARCHAR(40) NOT NULL,
  full_name VARCHAR(200) NOT NULL,
  department VARCHAR(80) NOT NULL DEFAULT 'عام',
  job_title VARCHAR(120),
  phone VARCHAR(30),
  hire_date DATE,
  user_id INT REFERENCES users(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, employee_code)
);
CREATE INDEX IF NOT EXISTS idx_employees_branch ON employees(branch_id, is_active);

CREATE TABLE IF NOT EXISTS attendance_records (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  work_date DATE NOT NULL DEFAULT (CURRENT_DATE),
  check_in_at TIMESTAMPTZ,
  check_out_at TIMESTAMPTZ,
  status VARCHAR(20) NOT NULL DEFAULT 'present'
    CHECK (status IN ('present', 'absent', 'leave', 'holiday')),
  notes TEXT,
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_attendance_day ON attendance_records(branch_id, work_date);

ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON employees;
CREATE POLICY tenant_isolation ON employees FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  );
DROP POLICY IF EXISTS tenant_isolation ON attendance_records;
CREATE POLICY tenant_isolation ON attendance_records FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  );
