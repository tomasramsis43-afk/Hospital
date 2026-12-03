-- Phase 5: inpatient — beds, admissions, nursing notes.

ALTER TABLE admissions ADD COLUMN IF NOT EXISTS attending_doctor_id INT;
ALTER TABLE admissions ADD COLUMN IF NOT EXISTS discharge_reason TEXT;

ALTER TABLE beds DROP CONSTRAINT IF EXISTS beds_status_ck;
ALTER TABLE beds ADD CONSTRAINT beds_status_ck
  CHECK (status IN ('available', 'occupied', 'reserved', 'maintenance', 'cleaning'));
ALTER TABLE beds ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();

CREATE TABLE IF NOT EXISTS nursing_notes (
  id SERIAL PRIMARY KEY,
  admission_id INT NOT NULL REFERENCES admissions(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  note TEXT NOT NULL,
  vitals JSONB NOT NULL DEFAULT '{}'::jsonb,
  nurse_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT
);
CREATE INDEX IF NOT EXISTS idx_nursing_notes_admission ON nursing_notes(admission_id, created_at DESC);

-- One active admission per patient.
CREATE UNIQUE INDEX IF NOT EXISTS uq_active_admission_patient
  ON admissions(patient_id) WHERE status = 'active';

ALTER TABLE nursing_notes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON nursing_notes;
CREATE POLICY tenant_isolation ON nursing_notes FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);

-- A small, explicit ward layout; safe to re-run.
INSERT INTO beds (code, ward, status, branch_id) VALUES
  ('M-01', 'الباطنة', 'available', 1), ('M-02', 'الباطنة', 'available', 1),
  ('M-03', 'الباطنة', 'available', 1), ('M-04', 'الباطنة', 'available', 1),
  ('S-01', 'الجراحة', 'available', 1), ('S-02', 'الجراحة', 'available', 1),
  ('S-03', 'الجراحة', 'available', 1), ('S-04', 'الجراحة', 'available', 1),
  ('ICU-01', 'العناية المركزة', 'available', 1), ('ICU-02', 'العناية المركزة', 'available', 1),
  ('P-01', 'الأطفال', 'available', 1), ('P-02', 'الأطفال', 'available', 1)
ON CONFLICT (code) DO NOTHING;
