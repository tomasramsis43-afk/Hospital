-- Speed up lab/radiology worklists after payment routing
CREATE INDEX IF NOT EXISTS idx_clinical_orders_worklist
  ON clinical_orders (branch_id, order_type, status, ordered_at);

CREATE INDEX IF NOT EXISTS idx_clinical_orders_invoice_note
  ON clinical_orders (visit_id, order_type)
  WHERE notes LIKE 'auto from invoice:%';
