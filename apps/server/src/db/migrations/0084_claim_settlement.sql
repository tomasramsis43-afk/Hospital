-- Insurance claim settlement at the amount actually received (finding F-INS-02).
-- Marking a claim paid used to book the whole company share to the bank. A company that pays
-- 600 of an 800 claim and rejects 200 was booked as 800 received. The settlement now records the
-- amount received and the shortfall (rejections and contractual discounts) with its reason; the
-- shortfall goes to 4150, a contra-revenue account, so revenue is reduced and the bank is right.

INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('4150', 'رفض وخصومات مطالبات التأمين', 'Insurance claim rejections and allowances', 'revenue', true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE insurance_claims ADD COLUMN IF NOT EXISTS received_amount NUMERIC(14,2) CHECK (received_amount >= 0);
ALTER TABLE insurance_claims ADD COLUMN IF NOT EXISTS shortfall_amount NUMERIC(14,2) CHECK (shortfall_amount >= 0);
ALTER TABLE insurance_claims ADD COLUMN IF NOT EXISTS shortfall_reason TEXT;
ALTER TABLE insurance_claims ADD COLUMN IF NOT EXISTS settled_by INT REFERENCES users(id);
ALTER TABLE insurance_claims ADD COLUMN IF NOT EXISTS settled_at TIMESTAMPTZ;
