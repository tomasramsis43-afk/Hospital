-- Full operational accounting: chart of accounts + journal vouchers
CREATE TABLE IF NOT EXISTS chart_of_accounts (
  code VARCHAR(20) PRIMARY KEY,
  name_ar VARCHAR(200) NOT NULL,
  name_en VARCHAR(200),
  account_type VARCHAR(20) NOT NULL
    CHECK (account_type IN ('asset','liability','equity','revenue','expense')),
  parent_code VARCHAR(20) REFERENCES chart_of_accounts(code),
  is_postable BOOLEAN NOT NULL DEFAULT true,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE SEQUENCE IF NOT EXISTS journal_entry_seq START 50001;

CREATE TABLE IF NOT EXISTS journal_entries (
  id BIGSERIAL PRIMARY KEY,
  entry_number VARCHAR(40) NOT NULL UNIQUE,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  description TEXT NOT NULL DEFAULT '',
  reference_type VARCHAR(40),
  reference_id VARCHAR(100),
  status VARCHAR(20) NOT NULL DEFAULT 'posted'
    CHECK (status IN ('draft','posted','voided')),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_journal_entries_branch_date ON journal_entries(branch_id, entry_date DESC);

CREATE TABLE IF NOT EXISTS journal_lines (
  id BIGSERIAL PRIMARY KEY,
  entry_id BIGINT NOT NULL REFERENCES journal_entries(id) ON DELETE CASCADE,
  account_code VARCHAR(20) NOT NULL REFERENCES chart_of_accounts(code),
  debit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  line_memo VARCHAR(300),
  CONSTRAINT journal_line_one_side_ck CHECK (
    (debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)
  )
);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_code);

-- Seed standard hospital chart (idempotent)
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('1000', 'الأصول', 'Assets', 'asset', false),
  ('1100', 'الصندوق', 'Cash', 'asset', true),
  ('1200', 'البنك', 'Bank', 'asset', true),
  ('1300', 'ذمم المرضى / العملاء', 'Accounts Receivable', 'asset', true),
  ('1400', 'مخزون الأدوية والمستلزمات', 'Inventory', 'asset', true),
  ('1500', 'عهد وسلف', 'Advances', 'asset', true),
  ('2000', 'الخصوم', 'Liabilities', 'liability', false),
  ('2100', 'ذمم الموردين', 'Accounts Payable', 'liability', true),
  ('2200', 'ضريبة القيمة المضافة', 'VAT Payable', 'liability', true),
  ('2300', 'مستحقات شركات التأمين', 'Insurance Payable', 'liability', true),
  ('3000', 'حقوق الملكية', 'Equity', 'equity', false),
  ('3100', 'رأس المال', 'Capital', 'equity', true),
  ('3200', 'أرباح مرحلة', 'Retained Earnings', 'equity', true),
  ('4000', 'الإيرادات', 'Revenue', 'revenue', false),
  ('4100', 'إيرادات الخدمات الطبية', 'Medical Services Revenue', 'revenue', true),
  ('4200', 'إيرادات الصيدلية', 'Pharmacy Revenue', 'revenue', true),
  ('4300', 'إيرادات أخرى', 'Other Revenue', 'revenue', true),
  ('5000', 'المصروفات', 'Expenses', 'expense', false),
  ('5100', 'تكلفة البضاعة المباعة', 'COGS', 'expense', true),
  ('5200', 'مصروفات تشغيل', 'Operating Expenses', 'expense', true),
  ('5300', 'رواتب وأجور', 'Salaries', 'expense', true),
  ('5400', 'إهلاك ومصروفات أخرى', 'Depreciation & Other', 'expense', true)
ON CONFLICT (code) DO NOTHING;

-- Map legacy single-line ledger into chart codes used historically
-- cash/bank/revenue remain readable in reports via mapping view logic in service

ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON journal_entries;
CREATE POLICY tenant_isolation ON journal_entries FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE journal_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON journal_lines;
CREATE POLICY tenant_isolation ON journal_lines FOR ALL USING (
  EXISTS (
    SELECT 1 FROM journal_entries e
     WHERE e.id = journal_lines.entry_id AND (
      current_setting('app.roles', true) LIKE '%super_admin%'
      OR e.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  )
) WITH CHECK (
  EXISTS (
    SELECT 1 FROM journal_entries e
     WHERE e.id = journal_lines.entry_id AND (
      current_setting('app.roles', true) LIKE '%super_admin%'
      OR e.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  )
);
