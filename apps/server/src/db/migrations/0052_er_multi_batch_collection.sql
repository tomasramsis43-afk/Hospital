-- ER account stays open: charges can be added after payment and the cashier collects only the new batch.
-- request_lock serialises concurrent "send to cashier" clicks now that payment_requested_at is no longer one-shot.
ALTER TABLE er_tickets ADD COLUMN IF NOT EXISTS request_lock BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_charges_uninvoiced_er ON encounter_charges(er_ticket_id) WHERE invoice_id IS NULL AND er_ticket_id IS NOT NULL;
