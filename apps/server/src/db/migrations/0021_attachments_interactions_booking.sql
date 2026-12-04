-- EMR attachments (metadata; binary may live on object storage later)
CREATE TABLE IF NOT EXISTS emr_attachments (
  id BIGSERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT REFERENCES visits(id),
  note_id BIGINT REFERENCES emr_notes(id),
  file_name VARCHAR(255) NOT NULL,
  content_type VARCHAR(120) NOT NULL DEFAULT 'application/octet-stream',
  size_bytes INT NOT NULL DEFAULT 0 CHECK (size_bytes >= 0),
  storage_key VARCHAR(500) NOT NULL,
  description VARCHAR(500),
  uploaded_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_emr_attachments_patient ON emr_attachments(patient_id, created_at DESC);

-- Simple drug interaction rules (not a full clinical decision support DB)
CREATE TABLE IF NOT EXISTS drug_interactions (
  id BIGSERIAL PRIMARY KEY,
  drug_a VARCHAR(120) NOT NULL,
  drug_b VARCHAR(120) NOT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'moderate'
    CHECK (severity IN ('minor','moderate','major','contraindicated')),
  description TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (drug_a, drug_b)
);

-- Online appointment requests (pending staff confirmation)
CREATE TABLE IF NOT EXISTS online_appointment_requests (
  id BIGSERIAL PRIMARY KEY,
  full_name VARCHAR(200) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  national_id VARCHAR(30),
  specialty VARCHAR(80) NOT NULL,
  preferred_at TIMESTAMPTZ,
  notes TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','accepted','rejected','cancelled')),
  patient_id INT REFERENCES patients(id),
  appointment_id INT REFERENCES appointments(id),
  branch_id INT NOT NULL REFERENCES branches(id) DEFAULT 1,
  decided_by INT REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_online_appt_status ON online_appointment_requests(branch_id, status, created_at DESC);

ALTER TABLE emr_attachments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON emr_attachments;
CREATE POLICY tenant_isolation ON emr_attachments FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE online_appointment_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON online_appointment_requests;
CREATE POLICY tenant_isolation ON online_appointment_requests FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

-- Seed a few common interaction examples (illustrative only)
INSERT INTO drug_interactions (drug_a, drug_b, severity, description) VALUES
  ('warfarin', 'aspirin', 'major', 'زيادة خطر النزيف عند الجمع بين وارفارين وأسبرين'),
  ('warfarin', 'ibuprofen', 'major', 'مضادات الالتهاب غير الستيرويدية تزيد خطر النزيف مع وارفارين'),
  ('metformin', 'contrast', 'major', 'خطر الحماض اللبني مع صبغة الأشعة؛ أوقف الميتفورمين حسب البروتوكول'),
  ('ssri', 'tramadol', 'major', 'خطر متلازمة السيروتونين'),
  ('ace inhibitor', 'potassium', 'moderate', 'قد يسبب فرط بوتاسيوم الدم')
ON CONFLICT DO NOTHING;
