-- Reception creates and sends the invoice; the treasury approves it and collects.
-- draft is reserved; sent -> approved -> partial/paid. Treasury can return a sent invoice with a reason.

ALTER TABLE invoices DROP CONSTRAINT invoices_status_ck;
UPDATE invoices SET status = 'approved' WHERE status = 'pending';
ALTER TABLE invoices ALTER COLUMN status SET DEFAULT 'sent';
ALTER TABLE invoices ADD CONSTRAINT invoices_status_ck
  CHECK (status IN ('draft', 'sent', 'returned', 'approved', 'partial', 'paid', 'voided'));

ALTER TABLE invoices ADD COLUMN sent_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN approved_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN approved_by INT;
ALTER TABLE invoices ADD COLUMN returned_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN returned_by INT;
ALTER TABLE invoices ADD COLUMN return_reason TEXT;
UPDATE invoices SET sent_at = created_at WHERE sent_at IS NULL;

-- Money only moves on an approved invoice
ALTER TABLE invoices ADD CONSTRAINT invoices_paid_needs_approval_ck
  CHECK (paid_amount = 0 OR status IN ('approved', 'partial', 'paid', 'voided'));

CREATE INDEX idx_invoices_inbox ON invoices(branch_id, status, sent_at) WHERE status = 'sent';
