-- Nursing shift handover: the outgoing nurse writes one note per inpatient (and a ward summary);
-- the incoming nurse acknowledges it, which closes the handover.
CREATE TABLE IF NOT EXISTS shift_handovers (
  id BIGSERIAL PRIMARY KEY,
  shift VARCHAR(10) NOT NULL CHECK (shift IN ('day', 'evening', 'night')),
  unit VARCHAR(60),
  summary VARCHAR(2000),
  -- [{ admissionId, patientId, patientName, mrn, bed, status: 'stable'|'watch', note }]
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  acknowledged_by INT REFERENCES users(id),
  acknowledged_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id)
);
CREATE INDEX IF NOT EXISTS idx_shift_handovers_branch ON shift_handovers(branch_id, created_at DESC);

ALTER TABLE shift_handovers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON shift_handovers;
CREATE POLICY tenant_isolation ON shift_handovers FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
