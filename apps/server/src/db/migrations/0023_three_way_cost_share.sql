-- Three-way cost share: company + hospital + patient
ALTER TABLE contracts
  ADD COLUMN IF NOT EXISTS hospital_share_percent INT NOT NULL DEFAULT 0
    CHECK (hospital_share_percent BETWEEN 0 AND 100);

ALTER TABLE contracts
  DROP CONSTRAINT IF EXISTS contracts_shares_sum_ck;
ALTER TABLE contracts
  ADD CONSTRAINT contracts_shares_sum_ck
  CHECK (coverage_percent + hospital_share_percent <= 100);

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS hospital_share NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (hospital_share >= 0);

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS hospital_share_percent INT
    CHECK (hospital_share_percent IS NULL OR hospital_share_percent BETWEEN 0 AND 100);

UPDATE invoices
   SET hospital_share = 0
 WHERE hospital_share IS NULL;
