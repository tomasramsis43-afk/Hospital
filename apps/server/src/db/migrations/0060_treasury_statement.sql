INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('1110', 'الخزنة الرئيسية', 'Main safe', 'asset', true),
  ('4390', 'زيادة الخزنة', 'Cash surplus', 'revenue', true),
  ('5450', 'عجز الخزنة', 'Cash shortage', 'expense', true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE shifts
  ADD COLUMN IF NOT EXISTS opening_counts JSONB,
  ADD COLUMN IF NOT EXISTS closing_counts JSONB,
  ADD COLUMN IF NOT EXISTS opening_variance_reason TEXT,
  ADD COLUMN IF NOT EXISTS closing_variance_reason TEXT;

CREATE SEQUENCE IF NOT EXISTS cash_deposit_seq START 1001;

CREATE TABLE IF NOT EXISTS cash_deposits (
  id SERIAL PRIMARY KEY,
  deposit_number VARCHAR(40) NOT NULL UNIQUE,
  shift_id INT NOT NULL REFERENCES shifts(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  destination VARCHAR(10) NOT NULL CHECK (destination IN ('bank','main_safe')),
  slip_number VARCHAR(60) NOT NULL,
  notes TEXT,
  created_by INT NOT NULL REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cash_deposits_shift ON cash_deposits(shift_id);

ALTER TABLE cash_expense_requests
  ADD COLUMN IF NOT EXISTS attachment_name VARCHAR(200),
  ADD COLUMN IF NOT EXISTS attachment_type VARCHAR(60),
  ADD COLUMN IF NOT EXISTS attachment_data BYTEA;

INSERT INTO settings (key, value, description) VALUES
  ('treasury', '{"drawerMax": 0, "directorApprovalAbove": 0}', 'حدود الخزنة (صفر = بدون حد)')
ON CONFLICT (key) DO NOTHING;
