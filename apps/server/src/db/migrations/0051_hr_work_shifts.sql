-- HR work shifts: shift templates and a day-by-day roster per employee.
-- (The older "shifts" table is the cashier till shift; this is staff scheduling.)
CREATE TABLE IF NOT EXISTS work_shifts (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  name VARCHAR(60) NOT NULL,
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (start_time <> end_time),
  UNIQUE (branch_id, name)
);

CREATE TABLE IF NOT EXISTS shift_assignments (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  shift_id INT NOT NULL REFERENCES work_shifts(id),
  work_date DATE NOT NULL,
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX IF NOT EXISTS idx_shift_assign_day ON shift_assignments(branch_id, work_date, shift_id);

ALTER TABLE work_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE shift_assignments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON work_shifts;
CREATE POLICY tenant_isolation ON work_shifts FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
         OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
         OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int);
DROP POLICY IF EXISTS tenant_isolation ON shift_assignments;
CREATE POLICY tenant_isolation ON shift_assignments FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
         OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
         OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int);

-- the three usual hospital shifts for the main branch
INSERT INTO work_shifts (branch_id, name, start_time, end_time) VALUES
  (1, 'صباحي', '08:00', '16:00'),
  (1, 'مسائي', '16:00', '00:00'),
  (1, 'سهر', '00:00', '08:00')
ON CONFLICT (branch_id, name) DO NOTHING;
