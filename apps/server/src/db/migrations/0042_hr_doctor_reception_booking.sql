CREATE EXTENSION IF NOT EXISTS btree_gist;
-- Book appointments for HR physicians without creating login users.
ALTER TABLE appointments
  ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id);
ALTER TABLE visits
  ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id);
ALTER TABLE appointments
  ADD CONSTRAINT appointments_one_doctor_source
  CHECK (num_nonnulls(doctor_id, doctor_employee_id) <= 1);
ALTER TABLE visits
  ADD CONSTRAINT visits_one_doctor_source
  CHECK (num_nonnulls(doctor_id, doctor_employee_id) <= 1);
ALTER TABLE appointments
  ADD CONSTRAINT appointments_hr_doctor_no_overlap
  EXCLUDE USING gist (
    doctor_employee_id WITH =,
    tstzrange(scheduled_at, ends_at) WITH &&
  ) WHERE (doctor_employee_id IS NOT NULL AND status IN ('booked', 'checked_in'));
CREATE INDEX IF NOT EXISTS idx_appointments_hr_doctor_day
  ON appointments(branch_id, doctor_employee_id, scheduled_at)
  WHERE doctor_employee_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_visits_hr_doctor
  ON visits(branch_id, doctor_employee_id) WHERE doctor_employee_id IS NOT NULL;
