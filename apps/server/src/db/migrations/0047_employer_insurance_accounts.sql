-- Employer share of social insurance: expense on payroll approval, owed to the insurance authority.
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('5310', 'حصة صاحب العمل في التأمينات الاجتماعية', 'Employer Social Insurance Expense', 'expense', true),
  ('2430', 'تأمينات اجتماعية مستحقة', 'Social Insurance Payable', 'liability', true)
ON CONFLICT (code) DO NOTHING;
