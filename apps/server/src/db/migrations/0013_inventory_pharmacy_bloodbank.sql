-- Phase 8: inventory (FEFO batches), pharmacy dispensing with interaction/allergy checks,
-- equipment maintenance & calibration, blood bank.

-- ---------- Inventory ----------
CREATE TABLE inventory_items (
  id SERIAL PRIMARY KEY,
  sku VARCHAR(40) NOT NULL,
  name VARCHAR(200) NOT NULL,
  generic_name VARCHAR(200),
  category VARCHAR(20) NOT NULL DEFAULT 'supply' CHECK (category IN ('drug', 'supply', 'consumable')),
  unit VARCHAR(20) NOT NULL DEFAULT 'piece',
  min_stock NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL,
  UNIQUE (sku, branch_id)
);

-- Quantity lives on the batch so expiry is tracked per receipt; it can never go negative.
CREATE TABLE inventory_batches (
  id SERIAL PRIMARY KEY,
  item_id INT NOT NULL REFERENCES inventory_items(id),
  batch_no VARCHAR(60) NOT NULL,
  expiry_date DATE,
  quantity NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL,
  UNIQUE (item_id, batch_no)
);
CREATE INDEX idx_batches_fefo ON inventory_batches(item_id, expiry_date NULLS LAST) WHERE quantity > 0;

-- Append-only: every change of stock is a new row with the balance it produced.
CREATE TABLE stock_movements (
  id SERIAL PRIMARY KEY,
  item_id INT NOT NULL REFERENCES inventory_items(id),
  batch_id INT NOT NULL REFERENCES inventory_batches(id),
  kind VARCHAR(10) NOT NULL CHECK (kind IN ('receive', 'issue', 'dispense', 'adjust', 'discard')),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity <> 0),
  balance_after NUMERIC(14,3) NOT NULL CHECK (balance_after >= 0),
  reason TEXT,
  ref_type VARCHAR(30),
  ref_id INT,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL
);
CREATE INDEX idx_stock_movements_item ON stock_movements(item_id, id DESC);
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON stock_movements
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ---------- Pharmacy ----------
-- Pairs are stored lower-cased and ordered (generic_a < generic_b) so a pair exists once.
CREATE TABLE drug_interactions (
  id SERIAL PRIMARY KEY,
  generic_a VARCHAR(200) NOT NULL,
  generic_b VARCHAR(200) NOT NULL,
  severity VARCHAR(10) NOT NULL CHECK (severity IN ('minor', 'moderate', 'major')),
  note TEXT,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL,
  CHECK (generic_a < generic_b),
  UNIQUE (generic_a, generic_b, branch_id)
);

CREATE TABLE pharmacy_dispenses (
  id SERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT,
  item_id INT NOT NULL REFERENCES inventory_items(id),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  batches JSONB NOT NULL DEFAULT '[]'::jsonb,
  warnings JSONB NOT NULL DEFAULT '[]'::jsonb,
  override_reason TEXT,
  prescribed_by INT,
  dispensed_by INT,
  dispensed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL
);
CREATE INDEX idx_dispenses_patient ON pharmacy_dispenses(patient_id, id DESC);
CREATE TRIGGER pharmacy_dispenses_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON pharmacy_dispenses
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ---------- Equipment maintenance & calibration ----------
CREATE TABLE equipment (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL,
  name VARCHAR(200) NOT NULL,
  location VARCHAR(100),
  model VARCHAR(100),
  serial_no VARCHAR(100),
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'maintenance', 'retired')),
  service_interval_days INT CHECK (service_interval_days > 0),
  last_serviced_at TIMESTAMPTZ,
  next_due_at DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL,
  UNIQUE (code, branch_id)
);

CREATE TABLE maintenance_logs (
  id SERIAL PRIMARY KEY,
  equipment_id INT NOT NULL REFERENCES equipment(id),
  kind VARCHAR(12) NOT NULL CHECK (kind IN ('preventive', 'corrective', 'calibration')),
  notes TEXT,
  cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  performed_by INT,
  performed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  next_due_at DATE,
  branch_id INT NOT NULL
);
CREATE INDEX idx_maintenance_equipment ON maintenance_logs(equipment_id, id DESC);
CREATE TRIGGER maintenance_logs_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON maintenance_logs
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ---------- Blood bank ----------
CREATE TABLE blood_units (
  id SERIAL PRIMARY KEY,
  unit_code VARCHAR(40) NOT NULL,
  blood_type VARCHAR(3) NOT NULL CHECK (blood_type IN ('A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-')),
  component VARCHAR(10) NOT NULL DEFAULT 'prbc' CHECK (component IN ('whole', 'prbc', 'plasma', 'platelets')),
  donor_ref VARCHAR(60),
  collected_at TIMESTAMPTZ,
  expiry_date DATE NOT NULL,
  volume_ml INT NOT NULL DEFAULT 450 CHECK (volume_ml > 0),
  status VARCHAR(10) NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'reserved', 'issued', 'discarded')),
  reserved_for INT REFERENCES patients(id),
  issued_to INT REFERENCES patients(id),
  issued_at TIMESTAMPTZ,
  issued_by INT,
  discard_reason TEXT,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL,
  UNIQUE (unit_code, branch_id)
);
CREATE INDEX idx_blood_units_stock ON blood_units(branch_id, blood_type, status);

CREATE TABLE blood_events (
  id SERIAL PRIMARY KEY,
  unit_id INT NOT NULL REFERENCES blood_units(id),
  event VARCHAR(10) NOT NULL CHECK (event IN ('received', 'reserved', 'released', 'issued', 'discarded')),
  patient_id INT REFERENCES patients(id),
  actor_id INT,
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL
);
CREATE INDEX idx_blood_events_unit ON blood_events(unit_id, id);
CREATE TRIGGER blood_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON blood_events
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- ---------- Tenant isolation ----------
DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['inventory_items', 'inventory_batches', 'stock_movements', 'drug_interactions',
    'pharmacy_dispenses', 'equipment', 'maintenance_logs', 'blood_units', 'blood_events']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I FOR ALL
      USING (current_setting('app.roles', true) LIKE '%%super_admin%%'
        OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
        OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
      WITH CHECK (current_setting('app.roles', true) LIKE '%%super_admin%%'
        OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
        OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)$f$, tbl);
  END LOOP;
END $$;
