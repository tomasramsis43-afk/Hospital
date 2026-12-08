-- Lab workflow: sample rejection, test panels, critical-result acknowledgement.

ALTER TABLE lab_samples ADD COLUMN IF NOT EXISTS reject_reason VARCHAR(300);
ALTER TABLE lab_samples ADD COLUMN IF NOT EXISTS rejected_by INT;
ALTER TABLE lab_samples ADD COLUMN IF NOT EXISTS rejected_at TIMESTAMPTZ;

-- A panel is a named bundle of catalogue tests (lab_tests.id).
CREATE TABLE IF NOT EXISTS lab_panels (
  id SERIAL PRIMARY KEY,
  name VARCHAR(200) NOT NULL UNIQUE,
  test_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
  active BOOLEAN NOT NULL DEFAULT true,
  updated_by INT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- One acknowledgement per critical result: who at the clinic received the call.
CREATE TABLE IF NOT EXISTS lab_critical_acks (
  id SERIAL PRIMARY KEY,
  result_id INT NOT NULL UNIQUE REFERENCES lab_results(id),
  notified_name VARCHAR(150) NOT NULL,
  note VARCHAR(500),
  acked_by INT,
  acked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT
);

ALTER TABLE lab_critical_acks ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON lab_critical_acks;
CREATE POLICY tenant_isolation ON lab_critical_acks FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);

CREATE INDEX IF NOT EXISTS idx_lab_results_critical ON lab_results(branch_id, entered_at DESC) WHERE critical;
CREATE INDEX IF NOT EXISTS idx_lab_results_visit ON lab_results(visit_id);
