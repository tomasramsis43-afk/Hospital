-- 0004: billing, cashier, ledger integrity, DB-backed idempotency
CREATE SEQUENCE IF NOT EXISTS invoice_seq START 10001;
CREATE SEQUENCE IF NOT EXISTS receipt_seq START 1;

CREATE TABLE IF NOT EXISTS service_prices (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL,
  name VARCHAR(200) NOT NULL,
  price NUMERIC(14,2) NOT NULL CHECK (price >= 0),
  effective_from TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL DEFAULT 1,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_prices_lookup ON service_prices(branch_id, code, effective_from DESC);

ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS service_code VARCHAR(40);
ALTER TABLE invoice_items DROP CONSTRAINT IF EXISTS invoice_items_qty_chk;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_qty_chk CHECK (quantity > 0);
-- invoice_items.amount is the UNIT price; line total = amount * quantity

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_status_chk;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_chk
  CHECK (status IN ('pending','partial','paid','voided'));
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_paid_chk;
ALTER TABLE invoices ADD CONSTRAINT invoices_paid_chk
  CHECK (paid_amount >= 0 AND paid_amount <= total);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS voided_by INT;

ALTER TABLE shifts ADD COLUMN IF NOT EXISTS expected_balance NUMERIC(14,2);
ALTER TABLE shifts ADD COLUMN IF NOT EXISTS variance NUMERIC(14,2);
ALTER TABLE shifts DROP CONSTRAINT IF EXISTS shifts_status_chk;
ALTER TABLE shifts ADD CONSTRAINT shifts_status_chk CHECK (status IN ('open','closed'));
CREATE UNIQUE INDEX IF NOT EXISTS uq_shifts_one_open_per_user
  ON shifts(user_id) WHERE status = 'open';

CREATE TABLE IF NOT EXISTS payments (
  id SERIAL PRIMARY KEY,
  receipt_number VARCHAR(20) UNIQUE NOT NULL,
  invoice_id INT NOT NULL REFERENCES invoices(id),
  shift_id INT NOT NULL REFERENCES shifts(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(20) NOT NULL CHECK (method IN ('cash','card','transfer')),
  branch_id INT NOT NULL,
  created_by INT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_payments_shift ON payments(shift_id);

ALTER TABLE ledger_entries DROP CONSTRAINT IF EXISTS ledger_amount_chk;
ALTER TABLE ledger_entries ADD CONSTRAINT ledger_amount_chk
  CHECK (amount > 0 AND debit_account <> credit_account);

-- Financial records are append-only: corrections are new rows, never edits
CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS ledger_append_only ON ledger_entries;
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE ON ledger_entries
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
DROP TRIGGER IF EXISTS payments_append_only ON payments;
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE ON payments
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE IF NOT EXISTS idempotency_keys (
  user_id INT NOT NULL,
  key VARCHAR(100) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  status_code INT,
  response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key)
);
