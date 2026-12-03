-- Reception issues the invoice (with discount) and sends it to Treasury.
-- Treasury only collects, prints the waiting receipt and reviews cancellation requests.
-- It never edits an invoice or voids one on its own.

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS subtotal NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5,2);
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_reason TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_by INT;

UPDATE invoices SET subtotal = total WHERE subtotal = 0 AND total > 0;

ALTER TABLE invoices ADD CONSTRAINT invoices_subtotal_ck CHECK (subtotal >= 0);
ALTER TABLE invoices ADD CONSTRAINT invoices_discount_ck CHECK (discount_amount >= 0 AND discount_amount <= subtotal);
ALTER TABLE invoices ADD CONSTRAINT invoices_discount_percent_ck
  CHECK (discount_percent IS NULL OR (discount_percent > 0 AND discount_percent <= 100));
ALTER TABLE invoices ADD CONSTRAINT invoices_total_math_ck CHECK (total = subtotal - discount_amount);

-- A cancellation is a request made by Reception and decided by Treasury.
CREATE TABLE invoice_void_requests (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id),
  reason TEXT NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by INT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reviewed_by INT,
  reviewed_at TIMESTAMPTZ,
  review_reason TEXT,
  branch_id INT NOT NULL,
  CHECK (
    (status = 'pending' AND reviewed_by IS NULL AND reviewed_at IS NULL)
    OR (status IN ('approved', 'rejected') AND reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX uq_invoice_void_pending ON invoice_void_requests(invoice_id) WHERE status = 'pending';
CREATE INDEX idx_invoice_void_status ON invoice_void_requests(branch_id, status, requested_at);

-- Remove the old cashier roles without losing the people who held them.
UPDATE users
SET roles = array_replace(array_replace(roles, 'cashier', 'treasury'), 'cashier_supervisor', 'treasury_supervisor')
WHERE roles && ARRAY['cashier', 'cashier_supervisor'];
