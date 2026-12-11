-- A refund is requested by reception like a cancellation and decided by the treasury: the request
-- carries the amount to give back; without an amount it asks to cancel the whole invoice.
ALTER TABLE invoice_cancel_requests
  ADD COLUMN IF NOT EXISTS kind VARCHAR(10) NOT NULL DEFAULT 'cancel',
  ADD COLUMN IF NOT EXISTS amount NUMERIC(14,2);

DO $$ BEGIN
  ALTER TABLE invoice_cancel_requests ADD CONSTRAINT invoice_cancel_requests_kind_chk
    CHECK ((kind = 'cancel' AND amount IS NULL) OR (kind = 'refund' AND amount > 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
