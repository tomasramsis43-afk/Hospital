-- 0114: several doctors on one ER ticket, the doctor and revenue owner of each service, and lab/radiology
-- orders opened from ER charges before payment.
--
-- A ticket keeps its responsible doctor (er_tickets.doctor_*); er_ticket_doctors adds the others who
-- followed the case: resident, specialist or consultant. Each charge names the doctor who gave it.
--
-- revenue_to on a charge and an invoice line: 'doctor' (the default, the doctor earns his share as
-- before) or 'hospital' (the administration keeps the whole line; no doctor share is accrued).

CREATE TABLE IF NOT EXISTS er_ticket_doctors (
  id SERIAL PRIMARY KEY,
  ticket_id INT NOT NULL REFERENCES er_tickets(id),
  doctor_user_id INT REFERENCES users(id),
  doctor_employee_id INT REFERENCES employees(id),
  level VARCHAR(12) NOT NULL CHECK (level IN ('resident', 'specialist', 'consultant')),
  branch_id INT NOT NULL REFERENCES branches(id),
  added_by INT REFERENCES users(id),
  added_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  removed_at TIMESTAMPTZ,
  CHECK ((doctor_user_id IS NULL) <> (doctor_employee_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_er_ticket_doctors_ticket ON er_ticket_doctors(ticket_id) WHERE removed_at IS NULL;

ALTER TABLE er_ticket_doctors ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON er_ticket_doctors;
CREATE POLICY tenant_isolation ON er_ticket_doctors FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);

ALTER TABLE encounter_charges
  ADD COLUMN IF NOT EXISTS doctor_user_id INT REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS revenue_to VARCHAR(10) NOT NULL DEFAULT 'doctor'
    CHECK (revenue_to IN ('doctor', 'hospital'));

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS revenue_to VARCHAR(10) NOT NULL DEFAULT 'doctor'
    CHECK (revenue_to IN ('doctor', 'hospital'));
