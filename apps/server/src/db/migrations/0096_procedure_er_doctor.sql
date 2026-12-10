-- Who performs a procedure and in which specialty: one doctor per specialty on each procedure line,
-- and the ER doctor (system user or HR doctor) with his specialty chosen at reception.

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS doctor_user_id INT REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS doctor_specialty TEXT;
ALTER TABLE invoice_items DROP CONSTRAINT IF EXISTS invoice_items_one_doctor_ck;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_one_doctor_ck
  CHECK (num_nonnulls(doctor_user_id, doctor_employee_id) <= 1);
CREATE INDEX IF NOT EXISTS idx_invoice_items_doctor_user ON invoice_items(doctor_user_id) WHERE doctor_user_id IS NOT NULL;

ALTER TABLE er_tickets
  ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS doctor_specialty TEXT;
ALTER TABLE er_tickets DROP CONSTRAINT IF EXISTS er_tickets_one_doctor_ck;
ALTER TABLE er_tickets ADD CONSTRAINT er_tickets_one_doctor_ck
  CHECK (num_nonnulls(doctor_id, doctor_employee_id) <= 1);
