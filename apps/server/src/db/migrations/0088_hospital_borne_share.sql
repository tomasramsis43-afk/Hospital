-- The share of an insured invoice that the hospital carries (finding F-INS-01).
-- The invoice accrual debited receivables with the whole total, but the patient pays only the
-- patient share and the company only the company share: the hospital share stayed in 1300 for
-- ever as a debt nobody owes. It now goes to 4160, a contra-revenue account, at issue.
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('4160', 'تحمل المستشفى من فواتير التعاقدات', 'Hospital-borne share of contract invoices', 'revenue', true)
ON CONFLICT (code) DO NOTHING;
