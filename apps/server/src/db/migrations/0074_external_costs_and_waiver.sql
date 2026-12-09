-- External cost per service (dental lab etc.): several providers per service, each with its own cost.
-- The cost is taken off a line before the doctor/hospital split. Plus the doctor's waiver of his share.
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('2450', 'مستحقات موردي الخدمات', 'Service providers payable', 'liability', true)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE IF NOT EXISTS service_providers (
  id SERIAL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, name)
);
CREATE TABLE IF NOT EXISTS service_costs (
  service_id INT NOT NULL REFERENCES services(id),
  provider_id INT NOT NULL REFERENCES service_providers(id),
  cost NUMERIC(14,2) NOT NULL CHECK (cost >= 0),
  updated_by INT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (service_id, provider_id)
);

ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS doctor_employee_id INT REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS needs_provider BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS provider_id INT REFERENCES service_providers(id),
  ADD COLUMN IF NOT EXISTS external_cost NUMERIC(14,2) CHECK (external_cost >= 0),
  ADD COLUMN IF NOT EXISTS cost_released NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS share_override_type VARCHAR(10) CHECK (share_override_type IN ('percent', 'fixed')),
  ADD COLUMN IF NOT EXISTS share_override_value NUMERIC(14,2) CHECK (share_override_value >= 0),
  ADD COLUMN IF NOT EXISTS doctor_waived BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS waived_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_invoice_items_needs_provider ON invoice_items(invoice_id) WHERE needs_provider;

ALTER TABLE encounter_charges ADD COLUMN IF NOT EXISTS doctor_waived BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE cash_expense_requests ADD COLUMN IF NOT EXISTS provider_id INT REFERENCES service_providers(id);
