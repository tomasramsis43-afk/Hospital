-- Coverage caps: how a contract's ceiling is read and over what it accumulates, per contract and per department.
--
-- cap_basis
--   company_share  : the ceiling limits what the company pays (company = min(rate x amount, ceiling)).
--   covered_amount : the rate applies to the first <ceiling> of the bill only; the patient pays the rest in full
--                    (company = rate x min(amount, ceiling)).
-- cap_scope
--   invoice : each invoice has the whole ceiling.
--   visit   : invoices of one visit share the ceiling.
--   year    : invoices of one patient in one contract year (from the contract's start date) share it.
--
-- A department row may carry its own ceiling (max_amount); NULL cap_basis / cap_scope there mean "as the contract".
-- The contract's own ceiling (max_coverage_amount) still applies to the whole invoice on top of department ceilings.

ALTER TABLE contracts
  ADD COLUMN IF NOT EXISTS cap_basis VARCHAR(20) NOT NULL DEFAULT 'company_share',
  ADD COLUMN IF NOT EXISTS cap_scope VARCHAR(10) NOT NULL DEFAULT 'invoice';
ALTER TABLE contracts DROP CONSTRAINT IF EXISTS contracts_cap_basis_ck;
ALTER TABLE contracts ADD CONSTRAINT contracts_cap_basis_ck CHECK (cap_basis IN ('company_share', 'covered_amount'));
ALTER TABLE contracts DROP CONSTRAINT IF EXISTS contracts_cap_scope_ck;
ALTER TABLE contracts ADD CONSTRAINT contracts_cap_scope_ck CHECK (cap_scope IN ('invoice', 'visit', 'year'));

ALTER TABLE contract_category_rates
  ADD COLUMN IF NOT EXISTS max_amount NUMERIC(14,2) CHECK (max_amount IS NULL OR max_amount >= 0),
  ADD COLUMN IF NOT EXISTS cap_basis VARCHAR(20) CHECK (cap_basis IS NULL OR cap_basis IN ('company_share', 'covered_amount')),
  ADD COLUMN IF NOT EXISTS cap_scope VARCHAR(10) CHECK (cap_scope IS NULL OR cap_scope IN ('invoice', 'visit', 'year'));

-- The part of each line the contract covered (the base the company rate was applied to), so a
-- covered-amount ceiling shared by a visit or a year knows how much of it earlier invoices used.
ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS covered_amount NUMERIC(14,2) CHECK (covered_amount IS NULL OR covered_amount >= 0);

CREATE INDEX IF NOT EXISTS idx_invoices_contract_patient ON invoices(contract_id, patient_id) WHERE contract_id IS NOT NULL;

-- Dentistry as its own department, so a contract can give it its own rate and ceiling.
ALTER TABLE services DROP CONSTRAINT IF EXISTS services_category_check;
ALTER TABLE services ADD CONSTRAINT services_category_check
  CHECK (category IN ('clinic','dental','emergency','lab','radiology','pharmacy','inpatient','intermediate','icu','nursery','dialysis','procedure','other','room','nursing'));
