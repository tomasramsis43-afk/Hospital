-- Phase 9: contracts & insurance foundation
CREATE TABLE IF NOT EXISTS contracts (
  id BIGSERIAL PRIMARY KEY,
  company_name VARCHAR(200) NOT NULL,
  contract_number VARCHAR(100) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  coverage_percent INT NOT NULL DEFAULT 80 CHECK (coverage_percent BETWEEN 0 AND 100),
  max_coverage_amount NUMERIC(14,2) CHECK (max_coverage_amount >= 0),
  requires_approval_above NUMERIC(14,2) NOT NULL DEFAULT 5000 CHECK (requires_approval_above >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, contract_number)
);
CREATE INDEX IF NOT EXISTS idx_contracts_branch_active ON contracts(branch_id, active);

CREATE TABLE IF NOT EXISTS patient_contracts (
  id BIGSERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  contract_id BIGINT NOT NULL REFERENCES contracts(id),
  membership_number VARCHAR(100),
  linked_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (patient_id)
);
CREATE INDEX IF NOT EXISTS idx_patient_contracts_contract ON patient_contracts(contract_id);

ALTER TABLE contracts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contracts;
CREATE POLICY tenant_isolation ON contracts FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE patient_contracts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON patient_contracts;
CREATE POLICY tenant_isolation ON patient_contracts FOR ALL USING (
  EXISTS (SELECT 1 FROM contracts c WHERE c.id = patient_contracts.contract_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%' OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
) WITH CHECK (
  EXISTS (SELECT 1 FROM contracts c WHERE c.id = patient_contracts.contract_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%' OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
);