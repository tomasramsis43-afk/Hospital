-- ER manual ticket data, cumulative encounter charges (ER + inpatient), final invoice links

ALTER TABLE services DROP CONSTRAINT IF EXISTS services_category_check;
ALTER TABLE services ADD CONSTRAINT services_category_check
  CHECK (category IN ('clinic','emergency','lab','radiology','pharmacy','inpatient','intermediate','icu','nursery','dialysis','procedure','other','room','nursing'));

-- Emergency: manual (nurse) ticket, companion, payment request link
ALTER TABLE er_tickets
  ADD COLUMN IF NOT EXISTS is_manual BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS manual_ticket_ref VARCHAR(60),
  ADD COLUMN IF NOT EXISTS companion_name VARCHAR(160),
  ADD COLUMN IF NOT EXISTS companion_phone VARCHAR(40),
  ADD COLUMN IF NOT EXISTS companion_relation VARCHAR(60),
  ADD COLUMN IF NOT EXISTS invoice_id INT REFERENCES invoices(id),
  ADD COLUMN IF NOT EXISTS payment_requested_at TIMESTAMPTZ;

-- Inpatient: room service used for daily accrual, final invoice link
ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS room_service_id INT REFERENCES services(id),
  ADD COLUMN IF NOT EXISTS final_invoice_id INT REFERENCES invoices(id),
  ADD COLUMN IF NOT EXISTS final_invoice_requested_at TIMESTAMPTZ;

-- Cumulative charges. Prices are never stored here: they come from the service
-- catalog (and contract) when the invoice is built, so the client cannot set a price.
CREATE TABLE IF NOT EXISTS encounter_charges (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL,
  patient_id INT NOT NULL REFERENCES patients(id),
  er_ticket_id INT REFERENCES er_tickets(id),
  admission_id INT REFERENCES admissions(id),
  service_id INT NOT NULL REFERENCES services(id),
  quantity INT NOT NULL DEFAULT 1 CHECK (quantity > 0),
  charge_type VARCHAR(30) NOT NULL DEFAULT 'service'
    CHECK (charge_type IN ('service','room','nursing','doctor_visit','medication','supply','lab','radiology','surgery')),
  charge_date DATE NOT NULL DEFAULT CURRENT_DATE,
  note VARCHAR(300),
  invoice_id INT REFERENCES invoices(id),
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT charge_one_scope CHECK ((er_ticket_id IS NOT NULL)::int + (admission_id IS NOT NULL)::int = 1)
);
CREATE INDEX IF NOT EXISTS idx_charges_er ON encounter_charges(er_ticket_id) WHERE er_ticket_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_charges_adm ON encounter_charges(admission_id) WHERE admission_id IS NOT NULL;
-- one automatic room-day charge per admission per calendar day
CREATE UNIQUE INDEX IF NOT EXISTS uq_charges_room_day
  ON encounter_charges(admission_id, charge_date) WHERE charge_type = 'room';

ALTER TABLE encounter_charges ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON encounter_charges;
CREATE POLICY tenant_isolation ON encounter_charges FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);
