-- 0131: a doctor's lab/radiology/procedure order is linked to the invoice that paid for it.
--
-- Until now the treasury opened a new order ('auto from invoice:N' in notes) when a lab or X-ray line
-- was paid, and the doctor's own request stayed pending beside it. The payment now marks the doctor's
-- order itself paid and records the invoice here, keeping the doctor's notes. Orders opened from an
-- invoice keep the notes marker as before; this column is NULL for every existing row.

ALTER TABLE clinical_orders ADD COLUMN IF NOT EXISTS invoice_id INT REFERENCES invoices(id);
CREATE INDEX IF NOT EXISTS idx_clinical_orders_invoice_id ON clinical_orders(invoice_id) WHERE invoice_id IS NOT NULL;
-- The payment looks for the patient's own pending requests.
CREATE INDEX IF NOT EXISTS idx_clinical_orders_patient_pending
  ON clinical_orders(patient_id, order_type) WHERE status = 'pending';
