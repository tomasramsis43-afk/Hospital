-- Pharmacy: schedule class, VAT, suppliers, purchase invoices, periodic stock counts
ALTER TABLE inventory_items
  ADD COLUMN IF NOT EXISTS schedule_class VARCHAR(20) NOT NULL DEFAULT 'none'
    CHECK (schedule_class IN ('none','table1','table2','table3','narcotic')),
  ADD COLUMN IF NOT EXISTS vat_rate NUMERIC(5,2) NOT NULL DEFAULT 14
    CHECK (vat_rate >= 0 AND vat_rate <= 100);

-- Backfill controlled → table1 style flag
UPDATE inventory_items SET schedule_class = 'table1' WHERE is_controlled = true AND schedule_class = 'none';

CREATE TABLE IF NOT EXISTS pharmacy_suppliers (
  id BIGSERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL,
  name VARCHAR(200) NOT NULL,
  tax_id VARCHAR(50),
  phone VARCHAR(40),
  address TEXT,
  active BOOLEAN NOT NULL DEFAULT true,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE SEQUENCE IF NOT EXISTS pharmacy_purchase_seq START 20001;

CREATE TABLE IF NOT EXISTS pharmacy_purchases (
  id BIGSERIAL PRIMARY KEY,
  purchase_number VARCHAR(40) NOT NULL UNIQUE,
  supplier_id BIGINT REFERENCES pharmacy_suppliers(id),
  supplier_invoice_no VARCHAR(80),
  subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  discount NUMERIC(14,2) NOT NULL DEFAULT 0,
  vat_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  total NUMERIC(14,2) NOT NULL DEFAULT 0,
  status VARCHAR(20) NOT NULL DEFAULT 'posted'
    CHECK (status IN ('draft','posted','voided')),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pharmacy_purchases_branch ON pharmacy_purchases(branch_id, created_at DESC);

CREATE TABLE IF NOT EXISTS pharmacy_purchase_items (
  id BIGSERIAL PRIMARY KEY,
  purchase_id BIGINT NOT NULL REFERENCES pharmacy_purchases(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL REFERENCES inventory_items(id),
  lot_number VARCHAR(100) NOT NULL,
  expiry_date DATE,
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  unit_cost NUMERIC(14,2) NOT NULL CHECK (unit_cost >= 0),
  vat_rate NUMERIC(5,2) NOT NULL DEFAULT 14,
  line_subtotal NUMERIC(14,2) NOT NULL,
  line_vat NUMERIC(14,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL
);

CREATE SEQUENCE IF NOT EXISTS pharmacy_count_seq START 30001;

CREATE TABLE IF NOT EXISTS pharmacy_stock_counts (
  id BIGSERIAL PRIMARY KEY,
  count_number VARCHAR(40) NOT NULL UNIQUE,
  counted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  status VARCHAR(20) NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','posted')),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pharmacy_stock_count_items (
  id BIGSERIAL PRIMARY KEY,
  count_id BIGINT NOT NULL REFERENCES pharmacy_stock_counts(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL REFERENCES inventory_items(id),
  system_qty NUMERIC(14,3) NOT NULL,
  counted_qty NUMERIC(14,3) NOT NULL,
  variance NUMERIC(14,3) NOT NULL
);

ALTER TABLE pharmacy_sales
  ADD COLUMN IF NOT EXISTS vat_amount NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS tax_report_included BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE pharmacy_suppliers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_suppliers;
CREATE POLICY tenant_isolation ON pharmacy_suppliers FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE pharmacy_purchases ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_purchases;
CREATE POLICY tenant_isolation ON pharmacy_purchases FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE pharmacy_purchase_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_purchase_items;
CREATE POLICY tenant_isolation ON pharmacy_purchase_items FOR ALL USING (
  EXISTS (SELECT 1 FROM pharmacy_purchases p WHERE p.id = pharmacy_purchase_items.purchase_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR p.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
) WITH CHECK (
  EXISTS (SELECT 1 FROM pharmacy_purchases p WHERE p.id = pharmacy_purchase_items.purchase_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR p.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
);

ALTER TABLE pharmacy_stock_counts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_stock_counts;
CREATE POLICY tenant_isolation ON pharmacy_stock_counts FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE pharmacy_stock_count_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_stock_count_items;
CREATE POLICY tenant_isolation ON pharmacy_stock_count_items FOR ALL USING (
  EXISTS (SELECT 1 FROM pharmacy_stock_counts c WHERE c.id = pharmacy_stock_count_items.count_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
) WITH CHECK (
  EXISTS (SELECT 1 FROM pharmacy_stock_counts c WHERE c.id = pharmacy_stock_count_items.count_id AND (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
);
