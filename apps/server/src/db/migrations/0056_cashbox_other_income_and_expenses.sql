-- Treasury: other revenues (e.g. a doctor's commission to the hospital) and cash expenses that
-- the accountant must approve before money leaves the drawer. New tables and permissions only.

-- Catalog of other-revenue items, kept by accounting and picked by the cashier when collecting
CREATE TABLE IF NOT EXISTS other_income_items (
  id SERIAL PRIMARY KEY,
  name_ar VARCHAR(120) NOT NULL,
  account_code VARCHAR(20) NOT NULL DEFAULT '4300' REFERENCES chart_of_accounts(code),
  active BOOLEAN NOT NULL DEFAULT true,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_other_income_items_name ON other_income_items (LOWER(name_ar));

CREATE SEQUENCE IF NOT EXISTS other_receipt_seq START 1001;
CREATE SEQUENCE IF NOT EXISTS cash_expense_seq START 1001;

-- One row per collection, inside the cashier's open shift
CREATE TABLE IF NOT EXISTS other_receipts (
  id BIGSERIAL PRIMARY KEY,
  receipt_number VARCHAR(40) NOT NULL UNIQUE,
  shift_id INT NOT NULL REFERENCES shifts(id),
  item_id INT NOT NULL REFERENCES other_income_items(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(10) NOT NULL DEFAULT 'cash' CHECK (method IN ('cash','card','transfer')),
  payer_name VARCHAR(200) NOT NULL,
  notes TEXT,
  received_by INT NOT NULL REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_other_receipts_shift ON other_receipts(shift_id);

-- Expense requests: pending until the accountant approves; only approved ones leave the drawer
CREATE TABLE IF NOT EXISTS cash_expense_requests (
  id BIGSERIAL PRIMARY KEY,
  request_number VARCHAR(40) NOT NULL UNIQUE,
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  beneficiary VARCHAR(200) NOT NULL,
  reason TEXT NOT NULL,
  expense_account VARCHAR(20) NOT NULL DEFAULT '5200' REFERENCES chart_of_accounts(code),
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','cancelled')),
  requested_by INT NOT NULL REFERENCES users(id),
  requested_shift_id INT NOT NULL REFERENCES shifts(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by INT REFERENCES users(id),
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  paid_shift_id INT REFERENCES shifts(id),
  CHECK (status <> 'approved' OR (decided_by IS NOT NULL AND paid_shift_id IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_cash_expense_status ON cash_expense_requests(branch_id, status);
CREATE INDEX IF NOT EXISTS idx_cash_expense_paid_shift ON cash_expense_requests(paid_shift_id);

INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES
  ('cashbox:collect','cashbox','collect','تحصيل إيراد آخر في الخزنة',true),
  ('cashbox:expense_request','cashbox','expense_request','طلب صرف مصروف من الخزنة',true),
  ('cashbox:expense_approve','cashbox','expense_approve','اعتماد أو رفض صرف مصروف الخزنة',true)
ON CONFLICT DO NOTHING;
