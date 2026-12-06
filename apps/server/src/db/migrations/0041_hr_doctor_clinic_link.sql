-- HR employees may be physicians even when they do not have a system login.
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS is_doctor BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS specialties TEXT[] NOT NULL DEFAULT ARRAY[]::text[];

-- Keep legacy user-backed schedules intact while allowing HR-only doctors.
ALTER TABLE clinic_schedules ALTER COLUMN doctor_id DROP NOT NULL;
ALTER TABLE clinic_schedules
  ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id);
ALTER TABLE clinic_schedules
  ADD CONSTRAINT clinic_schedules_one_doctor_source
  CHECK (num_nonnulls(doctor_id, doctor_employee_id) = 1);
CREATE UNIQUE INDEX IF NOT EXISTS uq_clinic_schedule_employee_day
  ON clinic_schedules(doctor_employee_id, weekday)
  WHERE is_active AND doctor_employee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_employees_hr_doctors
  ON employees(branch_id, full_name) WHERE is_active AND is_doctor;
