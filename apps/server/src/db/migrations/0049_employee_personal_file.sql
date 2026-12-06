-- HR personal file: the personal, professional and emergency data of every employee.
-- Additive: employees.user_id stays optional (an employee needs no system account).
ALTER TABLE employees ADD COLUMN IF NOT EXISTS national_id_enc TEXT;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS national_id_bidx TEXT;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS birth_date DATE;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS gender VARCHAR(10) CHECK (gender IN ('male', 'female'));
ALTER TABLE employees ADD COLUMN IF NOT EXISTS marital_status VARCHAR(12)
  CHECK (marital_status IN ('single', 'married', 'divorced', 'widowed'));
ALTER TABLE employees ADD COLUMN IF NOT EXISTS address VARCHAR(300);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS email VARCHAR(160);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS emergency_name VARCHAR(160);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS emergency_phone VARCHAR(30);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS emergency_relation VARCHAR(40);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS employment_type VARCHAR(20) NOT NULL DEFAULT 'permanent'
  CHECK (employment_type IN ('permanent', 'contract', 'part_time', 'visiting', 'trainee'));
ALTER TABLE employees ADD COLUMN IF NOT EXISTS insurance_number VARCHAR(40);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS license_number VARCHAR(60);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS license_expiry DATE;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS qualifications VARCHAR(400);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS termination_date DATE;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS termination_reason VARCHAR(300);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS notes VARCHAR(500);
ALTER TABLE employees ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- one person, one file per branch
CREATE UNIQUE INDEX IF NOT EXISTS uq_employee_national_id
  ON employees(branch_id, national_id_bidx) WHERE national_id_bidx IS NOT NULL;
