-- Strong pharmacy layer: pricing, FEFO sales, returns, barcode
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS sell_price NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (sell_price >= 0),
  ADD COLUMN IF NOT EXISTS barcode VARCHAR(80),
  ADD COLUMN IF NOT EXISTS generic_name VARCHAR(200),
  ADD COLUMN IF NOT EXISTS manufacturer VARCHAR(200),
  ADD COLUMN IF NOT EXISTS is_controlled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS reorder_level NUMERIC(14,3);

CREATE INDEX IF NOT EXISTS idx_inventory_items_barcode ON inventory_items(branch_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_items_name ON inventory_items(branch_id, name);

CREATE SEQUENCE IF NOT EXISTS pharmacy_invoice_seq START 10001;

CREATE TABLE IF NOT EXISTS pharmacy_sales (
  id BIGSERIAL PRIMARY KEY,
  invoice_number VARCHAR(40) NOT NULL UNIQUE,
  patient_id INT REFERENCES patients(id),
  customer_name VARCHAR(200),
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (subtotal >= 0),
  discount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (discount >= 0),
  total NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (total >= 0),
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (paid_amount >= 0),
  payment_method VARCHAR(20) NOT NULL DEFAULT 'cash'
    CHECK (payment_method IN ('cash','card','transfer','credit')),
  status VARCHAR(20) NOT NULL DEFAULT 'completed'
    CHECK (status IN ('completed','returned','voided')),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_sales_branch_date ON pharmacy_sales(branch_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pharmacy_sales_patient ON pharmacy_sales(patient_id) WHERE patient_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS pharmacy_sale_items (
  id BIGSERIAL PRIMARY KEY,
  sale_id BIGINT NOT NULL REFERENCES pharmacy_sales(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL REFERENCES inventory_items(id),
  lot_id BIGINT REFERENCES inventory_lots(id),
  lot_number VARCHAR(100),
  expiry_date DATE,
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  unit_price NUMERIC(14,2) NOT NULL CHECK (unit_price >= 0),
  line_total NUMERIC(14,2) NOT NULL CHECK (line_total >= 0)
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_sale_items_sale ON pharmacy_sale_items(sale_id);

ALTER TABLE pharmacy_sales ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_sales;
CREATE POLICY tenant_isolation ON pharmacy_sales FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE pharmacy_sale_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_sale_items;
CREATE POLICY tenant_isolation ON pharmacy_sale_items FOR ALL USING (
  EXISTS (
    SELECT 1 FROM pharmacy_sales s
     WHERE s.id = pharmacy_sale_items.sale_id AND (
      current_setting('app.roles', true) LIKE '%super_admin%'
      OR s.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  )
) WITH CHECK (
  EXISTS (
    SELECT 1 FROM pharmacy_sales s
     WHERE s.id = pharmacy_sale_items.sale_id AND (
      current_setting('app.roles', true) LIKE '%super_admin%'
      OR s.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  )
);
