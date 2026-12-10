-- Contract shares per department (service category).
-- A contract can give each department its own company % and hospital %; a department with no row
-- uses the contract's own coverage_percent / hospital_share_percent. Each invoice item keeps the
-- shares it was billed with, so receipts, claims and reports can show them per line.

CREATE TABLE IF NOT EXISTS contract_category_rates (
  contract_id BIGINT NOT NULL REFERENCES contracts(id) ON DELETE CASCADE,
  category VARCHAR(30) NOT NULL,
  coverage_percent INT NOT NULL CHECK (coverage_percent BETWEEN 0 AND 100),
  hospital_share_percent INT NOT NULL DEFAULT 0 CHECK (hospital_share_percent BETWEEN 0 AND 100),
  updated_by INT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (contract_id, category),
  CONSTRAINT contract_category_rates_sum_ck CHECK (coverage_percent + hospital_share_percent <= 100)
);

ALTER TABLE contract_category_rates ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON contract_category_rates;
CREATE POLICY tenant_isolation ON contract_category_rates FOR ALL USING (
  EXISTS (SELECT 1 FROM contracts c WHERE c.id = contract_category_rates.contract_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
) WITH CHECK (
  EXISTS (SELECT 1 FROM contracts c WHERE c.id = contract_category_rates.contract_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
);

-- The shares each invoice line was billed with (NULL on invoices without a contract and on older invoices).
ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS coverage_percent INT CHECK (coverage_percent IS NULL OR coverage_percent BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS hospital_share_percent INT CHECK (hospital_share_percent IS NULL OR hospital_share_percent BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS company_share NUMERIC(14,2) CHECK (company_share IS NULL OR company_share >= 0),
  ADD COLUMN IF NOT EXISTS hospital_share NUMERIC(14,2) CHECK (hospital_share IS NULL OR hospital_share >= 0),
  ADD COLUMN IF NOT EXISTS patient_share NUMERIC(14,2) CHECK (patient_share IS NULL OR patient_share >= 0);
