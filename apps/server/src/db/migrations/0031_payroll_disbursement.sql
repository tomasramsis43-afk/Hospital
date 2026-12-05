-- Accrue salaries on payroll approval, then disburse net from treasury (cash or bank).
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('2410', 'مستحقات الرواتب', 'Payroll Payable', 'liability', true),
  ('2420', 'استقطاعات رواتب مستحقة', 'Payroll Deductions Payable', 'liability', true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ;
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS paid_by INT REFERENCES users(id);
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS payment_method VARCHAR(20);
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS accrual_entry_number VARCHAR(40);
ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS payment_entry_number VARCHAR(40);

ALTER TABLE payroll_runs DROP CONSTRAINT IF EXISTS payroll_runs_payment_method_check;
ALTER TABLE payroll_runs ADD CONSTRAINT payroll_runs_payment_method_check
  CHECK (payment_method IS NULL OR payment_method IN ('cash', 'bank'));
