-- Supplier invoices and payments move the books (findings F-PROC-01, F-AP-01).
--
-- A supplier invoice entered from now on is posted (Dr 2150 goods received not invoiced,
-- Dr 2200 input VAT / Cr 2100 payable) and stamped posted_at. Invoices entered before carry no
-- posted_at: they were never in the books, so they cannot be paid until they are entered again.
ALTER TABLE supplier_invoices ADD COLUMN IF NOT EXISTS posted_at TIMESTAMPTZ;
ALTER TABLE supplier_invoices ADD COLUMN IF NOT EXISTS match_note TEXT;

-- What has been paid on a pharmacy purchase, so it can be paid in parts like a supplier invoice.
ALTER TABLE pharmacy_purchases ADD COLUMN IF NOT EXISTS paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
DO $$ BEGIN
  ALTER TABLE pharmacy_purchases ADD CONSTRAINT pharmacy_purchases_paid_within_total
    CHECK (paid_amount >= 0 AND paid_amount <= total) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE supplier_invoices ADD CONSTRAINT supplier_invoices_paid_within_total
    CHECK (paid_amount >= 0 AND paid_amount <= total) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A payment pays one document: a supplier invoice or a pharmacy purchase. A pharmacy purchase may
-- have no supplier record, so supplier_id is optional when the purchase is named.
ALTER TABLE supplier_payment_requests ADD COLUMN IF NOT EXISTS pharmacy_purchase_id BIGINT REFERENCES pharmacy_purchases(id);
ALTER TABLE supplier_payment_requests ALTER COLUMN supplier_id DROP NOT NULL;
ALTER TABLE supplier_payment_requests ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
ALTER TABLE supplier_payment_requests ADD COLUMN IF NOT EXISTS payment_reference VARCHAR(120);
ALTER TABLE supplier_payment_requests ADD COLUMN IF NOT EXISTS rejection_reason TEXT;
DO $$ BEGIN
  ALTER TABLE supplier_payment_requests ADD CONSTRAINT supplier_payment_names_document
    CHECK (supplier_id IS NOT NULL OR pharmacy_purchase_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS idx_supplier_payments_invoice ON supplier_payment_requests(invoice_id) WHERE invoice_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_supplier_payments_purchase ON supplier_payment_requests(pharmacy_purchase_id) WHERE pharmacy_purchase_id IS NOT NULL;
