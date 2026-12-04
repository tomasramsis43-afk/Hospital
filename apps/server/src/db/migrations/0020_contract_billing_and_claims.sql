-- Phase 9 completion: insurance shares on invoices, per-contract prices, monthly claims
-- Equipment maintenance foundation (phase 8 remainder)

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS contract_id BIGINT REFERENCES contracts(id),
  ADD COLUMN IF NOT EXISTS coverage_percent INT CHECK (coverage_percent IS NULL OR coverage_percent BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS company_share NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (company_share >= 0),
  ADD COLUMN IF NOT EXISTS patient_share NUMERIC(14,2);

-- patient_share can be backfilled; for new rows set in application
UPDATE invoices SET patient_share = total - company_share WHERE patient_share IS NULL;

CREATE TABLE IF NOT EXISTS contract_service_prices (
  id BIGSERIAL PRIMARY KEY,
  contract_id BIGINT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  service_id INT NOT NULL REFERENCES services(id),
  price NUMERIC(14,2) NOT NULL CHECK (price >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, service_id)
);
CREATE INDEX IF NOT EXISTS idx_contract_service_prices_contract ON contract_service_prices(contract_id);

CREATE TABLE IF NOT EXISTS insurance_claims (
  id BIGSERIAL PRIMARY KEY,
  contract_id BIGINT NOT NULL REFERENCES contracts(id),
  period_year INT NOT NULL CHECK (period_year BETWEEN 2000 AND 2100),
  period_month INT NOT NULL CHECK (period_month BETWEEN 1 AND 12),
  total_invoices INT NOT NULL DEFAULT 0,
  total_company_share NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_patient_share NUMERIC(14,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','paid','rejected')),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  submitted_at TIMESTAMPTZ,
  UNIQUE (contract_id, period_year, period_month, branch_id)
);
CREATE INDEX IF NOT EXISTS idx_insurance_claims_branch ON insurance_claims(branch_id, period_year DESC, period_month DESC);

CREATE TABLE IF NOT EXISTS equipment_assets (
  id BIGSERIAL PRIMARY KEY,
  code VARCHAR(80) NOT NULL,
  name VARCHAR(200) NOT NULL,
  category VARCHAR(40) NOT NULL DEFAULT 'general',
  location VARCHAR(200),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','retired')),
  next_maintenance_date DATE,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE TABLE IF NOT EXISTS equipment_maintenance (
  id BIGSERIAL PRIMARY KEY,
  asset_id BIGINT NOT NULL REFERENCES equipment_assets(id) ON DELETE CASCADE,
  performed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  maintenance_type VARCHAR(40) NOT NULL DEFAULT 'routine'
    CHECK (maintenance_type IN ('routine','repair','calibration','inspection')),
  notes TEXT,
  next_due DATE,
  performed_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_equipment_maintenance_asset ON equipment_maintenance(asset_id, performed_at DESC);

ALTER TABLE contract_service_prices ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_service_prices;
CREATE POLICY tenant_isolation ON contract_service_prices FOR ALL USING (
  EXISTS (SELECT 1 FROM contracts c WHERE c.id = contract_service_prices.contract_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
) WITH CHECK (
  EXISTS (SELECT 1 FROM contracts c WHERE c.id = contract_service_prices.contract_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
);

ALTER TABLE insurance_claims ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON insurance_claims;
CREATE POLICY tenant_isolation ON insurance_claims FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE equipment_assets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON equipment_assets;
CREATE POLICY tenant_isolation ON equipment_assets FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE equipment_maintenance ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON equipment_maintenance;
CREATE POLICY tenant_isolation ON equipment_maintenance FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
