-- Pharmacy: write-off of expired / damaged stock (إعدام الأدوية المنتهية) with a posted document
CREATE SEQUENCE IF NOT EXISTS pharmacy_writeoff_seq START 40001;

CREATE TABLE IF NOT EXISTS pharmacy_write_offs (
  id BIGSERIAL PRIMARY KEY,
  writeoff_number VARCHAR(40) NOT NULL UNIQUE,
  reason_type VARCHAR(20) NOT NULL DEFAULT 'expired'
    CHECK (reason_type IN ('expired','damaged','other')),
  reason TEXT,
  total_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (total_cost >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'posted' CHECK (status IN ('posted')),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_write_offs_branch ON pharmacy_write_offs(branch_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pharmacy_write_off_items (
  id BIGSERIAL PRIMARY KEY,
  writeoff_id BIGINT NOT NULL REFERENCES pharmacy_write_offs(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL REFERENCES inventory_items(id),
  lot_id BIGINT NOT NULL REFERENCES inventory_lots(id),
  lot_number VARCHAR(100) NOT NULL,
  expiry_date DATE,
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  line_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (line_cost >= 0)
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_write_off_items_wo ON pharmacy_write_off_items(writeoff_id);

ALTER TABLE pharmacy_write_offs ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_write_offs;
CREATE POLICY tenant_isolation ON pharmacy_write_offs FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE pharmacy_write_off_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_write_off_items;
CREATE POLICY tenant_isolation ON pharmacy_write_off_items FOR ALL USING (
  EXISTS (SELECT 1 FROM pharmacy_write_offs w WHERE w.id = pharmacy_write_off_items.writeoff_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR w.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
) WITH CHECK (
  EXISTS (SELECT 1 FROM pharmacy_write_offs w WHERE w.id = pharmacy_write_off_items.writeoff_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR w.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
);
