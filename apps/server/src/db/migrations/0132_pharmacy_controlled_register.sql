-- Controlled / scheduled drugs register (دفتر الأدوية المراقبة). A pharmacy sale of an item whose
-- schedule_class is not 'none' (or that is flagged is_controlled) needs a patient and an open
-- prescription line for that item; each such sale line is written here with the patient, the
-- prescription and the prescriber. A voided sale keeps its rows, marked voided, so the register
-- is never rewritten. New table only: no change to existing rows.
CREATE TABLE IF NOT EXISTS pharmacy_controlled_register (
  id BIGSERIAL PRIMARY KEY,
  sale_id BIGINT NOT NULL REFERENCES pharmacy_sales(id),
  sale_item_id BIGINT REFERENCES pharmacy_sale_items(id),
  item_id BIGINT NOT NULL REFERENCES inventory_items(id),
  schedule_class VARCHAR(20) NOT NULL,
  lot_id BIGINT REFERENCES inventory_lots(id),
  lot_number VARCHAR(100),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  balance_after NUMERIC(14,3),
  patient_id INT NOT NULL REFERENCES patients(id),
  prescription_id BIGINT NOT NULL REFERENCES prescriptions(id),
  prescription_item_id BIGINT NOT NULL REFERENCES prescription_items(id),
  prescriber_id INT REFERENCES users(id),
  dispensed_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  voided_at TIMESTAMPTZ,
  voided_by INT REFERENCES users(id),
  void_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_controlled_register_branch_date ON pharmacy_controlled_register (branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pharmacy_controlled_register_rx_item ON pharmacy_controlled_register (prescription_item_id) WHERE voided_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_pharmacy_controlled_register_sale ON pharmacy_controlled_register (sale_id);
CREATE INDEX IF NOT EXISTS idx_pharmacy_controlled_register_item ON pharmacy_controlled_register (item_id, created_at DESC);

ALTER TABLE pharmacy_controlled_register ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_controlled_register;
CREATE POLICY tenant_isolation ON pharmacy_controlled_register FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
