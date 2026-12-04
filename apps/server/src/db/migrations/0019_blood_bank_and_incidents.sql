-- Phase 8 completion: blood bank units
CREATE TABLE IF NOT EXISTS blood_units (
  id BIGSERIAL PRIMARY KEY,
  blood_type VARCHAR(3) NOT NULL CHECK (blood_type IN ('A+','A-','B+','B-','AB+','AB-','O+','O-')),
  donor_id VARCHAR(80),
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expiry_date DATE NOT NULL,
  volume_ml INT NOT NULL DEFAULT 450 CHECK (volume_ml > 0 AND volume_ml <= 600),
  status VARCHAR(20) NOT NULL DEFAULT 'available'
    CHECK (status IN ('available','reserved','issued','expired','discarded')),
  issued_to INT REFERENCES patients(id),
  issued_at TIMESTAMPTZ,
  issued_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_blood_units_type_status ON blood_units(branch_id, blood_type, status);
CREATE INDEX IF NOT EXISTS idx_blood_units_expiry ON blood_units(expiry_date) WHERE status = 'available';
ALTER TABLE blood_units ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON blood_units;
CREATE POLICY tenant_isolation ON blood_units FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

CREATE TABLE IF NOT EXISTS quality_incidents (
  id BIGSERIAL PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  category VARCHAR(40) NOT NULL DEFAULT 'other'
    CHECK (category IN ('clinical','medication','fall','infection','complaint','other')),
  severity VARCHAR(20) NOT NULL DEFAULT 'minor'
    CHECK (severity IN ('minor','moderate','major','sentinel')),
  description TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','investigating','resolved','closed')),
  patient_id INT REFERENCES patients(id),
  reported_by INT REFERENCES users(id),
  resolved_at TIMESTAMPTZ,
  resolution_notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_quality_incidents_branch ON quality_incidents(branch_id, status, created_at DESC);
ALTER TABLE quality_incidents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_incidents;
CREATE POLICY tenant_isolation ON quality_incidents FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
