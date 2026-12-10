-- A refund on an invoice is a credit note (finding F-REV-01).
-- A refund used to be a reversed collection: the receivable came back and the invoice showed the
-- refunded amount as due again, so the patient could be charged for it a second time while
-- revenue still counted it. The refunded amount is now credited: it lowers what the patient
-- owes and the revenue of the invoice (journal reference invoice_credit).
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS credited_amount NUMERIC(14,2) NOT NULL DEFAULT 0
  CHECK (credited_amount >= 0);
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_credited_not_over_total;
ALTER TABLE invoices ADD CONSTRAINT invoices_credited_not_over_total CHECK (credited_amount <= total);
