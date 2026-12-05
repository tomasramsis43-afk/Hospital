-- Accounts used when a surgery is completed: team fees are an expense owed to staff until paid.
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('2400', 'مستحقات أتعاب الفريق الطبي', 'Medical Team Fees Payable', 'liability', true),
  ('5500', 'أتعاب فريق العمليات', 'Surgical Team Fees', 'expense', true)
ON CONFLICT (code) DO NOTHING;
