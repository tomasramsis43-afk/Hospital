-- Opening balance on the doctor account. Corrections are new entries (the account stays append-only).
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('3300', 'أرصدة افتتاحية', 'Opening Balances', 'equity', true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE doctor_account_entries DROP CONSTRAINT IF EXISTS doctor_account_entries_kind_check;
ALTER TABLE doctor_account_entries ADD CONSTRAINT doctor_account_entries_kind_check
  CHECK (kind IN ('share_release','share_reversal','payout','bonus','deduction','opening'));
