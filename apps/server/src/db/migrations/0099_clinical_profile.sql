-- Clinical profile on the patient record and vital signs recorded at any point of care.
-- Chronic conditions and current medications are free-text lists kept with allergies;
-- the emergency contact is the person to call for the patient.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS chronic_conditions TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS current_medications TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact_name VARCHAR(160);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact_phone VARCHAR(40);
ALTER TABLE patients ADD COLUMN IF NOT EXISTS emergency_contact_relation VARCHAR(60);

-- One row per measurement set. values holds the validated keys only
-- (bpSys, bpDia, pulse, temp, rr, spo2, weightKg, heightCm, glucose, pain).
CREATE TABLE IF NOT EXISTS patient_vitals (
  id BIGSERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT REFERENCES visits(id),
  source VARCHAR(12) NOT NULL DEFAULT 'clinic' CHECK (source IN ('clinic', 'nursing', 'er')),
  vitals JSONB NOT NULL,
  note VARCHAR(500),
  recorded_by INT REFERENCES users(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL REFERENCES branches(id)
);
CREATE INDEX IF NOT EXISTS idx_patient_vitals_patient ON patient_vitals(patient_id, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_patient_vitals_visit ON patient_vitals(visit_id) WHERE visit_id IS NOT NULL;

ALTER TABLE patient_vitals ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON patient_vitals;
CREATE POLICY tenant_isolation ON patient_vitals FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
