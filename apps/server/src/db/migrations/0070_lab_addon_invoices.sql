-- A test added after payment is billed as a separate invoice linked to the one it extends.
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS parent_invoice_id INT REFERENCES invoices(id);
CREATE INDEX IF NOT EXISTS idx_invoices_parent ON invoices(parent_invoice_id) WHERE parent_invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_unpaid ON invoices(branch_id, status) WHERE status IN ('sent','approved','partial');
