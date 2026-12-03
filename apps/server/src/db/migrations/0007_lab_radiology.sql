-- Phase 4: laboratory and radiology, persisted.
-- One sample per lab order, results are append-only (corrections create a new version),
-- radiology reports follow draft -> final -> verified.

CREATE TABLE IF NOT EXISTS lab_samples (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES clinical_orders(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT NOT NULL REFERENCES visits(id),
  sample_type VARCHAR(50) NOT NULL DEFAULT 'blood',
  barcode VARCHAR(40) NOT NULL UNIQUE,
  status VARCHAR(20) NOT NULL DEFAULT 'received',
  received_by INT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT,
  CONSTRAINT lab_sample_status_ck CHECK (status IN ('received', 'processing', 'completed', 'rejected'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lab_sample_order ON lab_samples(order_id) WHERE status <> 'rejected';
CREATE INDEX IF NOT EXISTS idx_lab_samples_patient ON lab_samples(patient_id);
CREATE INDEX IF NOT EXISTS idx_lab_samples_pending ON lab_samples(branch_id, status, received_at);

CREATE TABLE IF NOT EXISTS lab_results (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES clinical_orders(id),
  sample_id INT REFERENCES lab_samples(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT NOT NULL REFERENCES visits(id),
  version INT NOT NULL DEFAULT 1,
  tests JSONB NOT NULL DEFAULT '[]'::jsonb,
  critical BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(20) NOT NULL DEFAULT 'final',
  entered_by INT,
  entered_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_by INT,
  verified_at TIMESTAMPTZ,
  branch_id INT,
  CONSTRAINT lab_result_status_ck CHECK (status IN ('draft', 'final', 'verified', 'corrected'))
);
CREATE INDEX IF NOT EXISTS idx_lab_results_patient ON lab_results(patient_id, entered_at DESC);
CREATE INDEX IF NOT EXISTS idx_lab_results_order ON lab_results(order_id);

CREATE TABLE IF NOT EXISTS radiology_reports (
  id SERIAL PRIMARY KEY,
  order_id INT NOT NULL REFERENCES clinical_orders(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT NOT NULL REFERENCES visits(id),
  modality VARCHAR(20) NOT NULL,
  body_part VARCHAR(80),
  findings TEXT,
  impression TEXT,
  recommendation TEXT,
  status VARCHAR(20) NOT NULL DEFAULT 'draft',
  reported_by INT,
  reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  verified_by INT,
  verified_at TIMESTAMPTZ,
  branch_id INT,
  CONSTRAINT radiology_status_ck CHECK (status IN ('draft', 'final', 'verified'))
);
CREATE INDEX IF NOT EXISTS idx_radiology_patient ON radiology_reports(patient_id, reported_at DESC);
CREATE INDEX IF NOT EXISTS idx_radiology_order ON radiology_reports(order_id);

-- Tenant isolation, matching the pattern from 0005.
ALTER TABLE lab_samples ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON lab_samples;
CREATE POLICY tenant_isolation ON lab_samples FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);

ALTER TABLE lab_results ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON lab_results;
CREATE POLICY tenant_isolation ON lab_results FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);

ALTER TABLE radiology_reports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON radiology_reports;
CREATE POLICY tenant_isolation ON radiology_reports FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);
