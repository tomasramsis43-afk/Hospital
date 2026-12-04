-- Phase 10: quality & accreditation indicators (GAHAR / JCI foundation)
CREATE TABLE IF NOT EXISTS quality_indicators (
  id BIGSERIAL PRIMARY KEY,
  code VARCHAR(80) NOT NULL,
  name VARCHAR(200) NOT NULL,
  value NUMERIC(14,4) NOT NULL,
  period VARCHAR(20) NOT NULL CHECK (period IN ('monthly','quarterly','yearly')),
  notes TEXT,
  recorded_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_quality_indicators_code_period ON quality_indicators(code, period, recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_quality_indicators_branch ON quality_indicators(branch_id, recorded_at DESC);

ALTER TABLE quality_indicators ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON quality_indicators;
CREATE POLICY tenant_isolation ON quality_indicators FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);