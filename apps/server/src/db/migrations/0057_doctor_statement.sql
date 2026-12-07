-- Doctor account statement (كشف حساب الطبيب).
-- Each doctor (HR employee with is_doctor) has a payable account. A share line is created for every
-- invoice item of a visit that belongs to the doctor; the share is RELEASED (becomes due) in proportion
-- to what the patient actually paid, reversed on refunds, and paid out through the treasury
-- expense-approval cycle. Additive and re-runnable.

INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('2440', 'مستحقات الأطباء', 'Doctors Payable', 'liability', true)
ON CONFLICT (code) DO NOTHING;

-- Default percent for a doctor on any service that has no doctor-specific line below
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS doctor_default_share_percent NUMERIC(5,2);
ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_doctor_default_share_ck;
ALTER TABLE employees ADD CONSTRAINT employees_doctor_default_share_ck CHECK (
  doctor_default_share_percent IS NULL OR doctor_default_share_percent BETWEEN 0 AND 100);

-- Per doctor, per service: percentage of the net item amount, or a fixed amount per unit
CREATE TABLE IF NOT EXISTS doctor_service_shares (
  id SERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  service_id INT NOT NULL REFERENCES services(id),
  share_type VARCHAR(10) NOT NULL CHECK (share_type IN ('percent','fixed')),
  share_value NUMERIC(14,2) NOT NULL,
  branch_id INT NOT NULL REFERENCES branches(id),
  updated_by INT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (employee_id, service_id),
  CHECK ((share_type = 'percent' AND share_value BETWEEN 0 AND 100) OR (share_type = 'fixed' AND share_value >= 0))
);

-- One line per invoice item that earns the doctor a share. released_amount is the part that became due.
CREATE TABLE IF NOT EXISTS doctor_share_lines (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  invoice_id INT NOT NULL REFERENCES invoices(id),
  invoice_item_id INT NOT NULL REFERENCES invoice_items(id) ON DELETE CASCADE,
  service_id INT REFERENCES services(id),
  patient_id INT REFERENCES patients(id),
  description VARCHAR(300) NOT NULL,
  base_amount NUMERIC(14,2) NOT NULL,
  share_type VARCHAR(10) NOT NULL,
  share_value NUMERIC(14,2) NOT NULL,
  share_amount NUMERIC(14,2) NOT NULL CHECK (share_amount >= 0),
  released_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (released_amount >= 0),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (released_amount <= share_amount),
  UNIQUE (invoice_item_id)
);
CREATE INDEX IF NOT EXISTS idx_doctor_share_lines_emp ON doctor_share_lines(employee_id, created_at);
CREATE INDEX IF NOT EXISTS idx_doctor_share_lines_invoice ON doctor_share_lines(invoice_id);

-- The account itself: append-only movements. credit = owed to the doctor, debit = paid or deducted.
CREATE TABLE IF NOT EXISTS doctor_account_entries (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id),
  kind VARCHAR(20) NOT NULL CHECK (kind IN ('share_release','share_reversal','payout','bonus','deduction')),
  credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  debit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  CHECK ((credit > 0) <> (debit > 0)),
  line_id BIGINT REFERENCES doctor_share_lines(id) ON DELETE SET NULL,
  invoice_id INT REFERENCES invoices(id),
  patient_id INT REFERENCES patients(id),
  expense_request_id BIGINT REFERENCES cash_expense_requests(id),
  description VARCHAR(400) NOT NULL,
  created_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_doctor_entries_emp ON doctor_account_entries(employee_id, created_at, id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_doctor_entries_payout ON doctor_account_entries(expense_request_id)
  WHERE expense_request_id IS NOT NULL;

-- A treasury expense request can be a payout to a doctor (settled against his account when approved)
ALTER TABLE cash_expense_requests
  ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id);

INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES
  ('doctor_statement:read','doctor_statement','read','عرض كشف حساب الطبيب',true),
  ('doctor_statement:manage','doctor_statement','manage','إدارة نسب الأطباء وتسويات حسابهم',true)
ON CONFLICT DO NOTHING;
