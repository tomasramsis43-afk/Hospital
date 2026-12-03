-- Phase 2/3: money. Idempotency, invoices, payments, shifts, ledger on real tables

CREATE TABLE idempotency_keys (
  user_id INT NOT NULL,
  key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  method VARCHAR(10) NOT NULL,
  path VARCHAR(200) NOT NULL,
  status_code INT,          -- NULL while the first request is still running
  response JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key)
);
CREATE INDEX idx_idempotency_created ON idempotency_keys(created_at);

CREATE SEQUENCE invoice_seq START 10001;
CREATE SEQUENCE receipt_seq START 1;

ALTER TABLE invoices ADD COLUMN version INT NOT NULL DEFAULT 1;
ALTER TABLE invoices ADD COLUMN voided_by INT;
ALTER TABLE invoices ADD CONSTRAINT invoices_status_ck CHECK (status IN ('pending', 'partial', 'paid', 'voided'));
ALTER TABLE invoices ADD CONSTRAINT invoices_amounts_ck CHECK (total >= 0 AND paid_amount >= 0 AND paid_amount <= total);
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_ck CHECK (amount >= 0 AND quantity >= 1);
CREATE INDEX idx_invoices_visit ON invoices(visit_id);
CREATE INDEX idx_invoices_patient ON invoices(patient_id, created_at);
CREATE INDEX idx_invoice_items_invoice ON invoice_items(invoice_id);

-- Every pound that moves is a row here. Refunds are new rows, never edits.
CREATE TABLE payments (
  id SERIAL PRIMARY KEY,
  receipt_number VARCHAR(20) NOT NULL UNIQUE,
  invoice_id INT NOT NULL REFERENCES invoices(id),
  shift_id INT REFERENCES shifts(id),
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('payment', 'refund')),
  method VARCHAR(10) NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  reason TEXT,
  created_by INT,
  branch_id INT NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (kind = 'payment' OR reason IS NOT NULL)
);
CREATE INDEX idx_payments_invoice ON payments(invoice_id);
CREATE INDEX idx_payments_shift ON payments(shift_id);
CREATE TRIGGER payments_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON payments
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

ALTER TABLE ledger_entries ADD CONSTRAINT ledger_amount_ck CHECK (amount > 0);
CREATE INDEX idx_ledger_reference ON ledger_entries(reference_type, reference_id);
CREATE TRIGGER ledger_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON ledger_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

ALTER TABLE shifts ADD COLUMN expected_balance NUMERIC(14,2);
ALTER TABLE shifts ADD COLUMN variance NUMERIC(14,2);
ALTER TABLE shifts ADD CONSTRAINT shifts_status_ck CHECK (status IN ('open', 'closed'));
ALTER TABLE shifts ADD CONSTRAINT shifts_opening_ck CHECK (opening_balance >= 0);
CREATE UNIQUE INDEX uq_shifts_one_open_per_user ON shifts(user_id) WHERE status = 'open';
