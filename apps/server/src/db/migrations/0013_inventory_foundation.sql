-- Phase 8: persistent inventory foundation.
-- All stock mutations must update item, lot and movement ledger in one DB transaction.
CREATE TABLE IF NOT EXISTS inventory_items (
 id BIGSERIAL PRIMARY KEY, sku VARCHAR(80) NOT NULL, name VARCHAR(200) NOT NULL,
 category VARCHAR(30) NOT NULL DEFAULT 'general' CHECK (category IN ('drug','supply','consumable','equipment','general')),
 unit VARCHAR(30) NOT NULL DEFAULT 'piece', min_stock NUMERIC(14,3) NOT NULL DEFAULT 10 CHECK (min_stock >= 0),
 quantity NUMERIC(14,3) NOT NULL DEFAULT 0 CHECK (quantity >= 0), unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
 branch_id INT NOT NULL REFERENCES branches(id), is_active BOOLEAN NOT NULL DEFAULT true,
 created_by INT REFERENCES users(id), updated_by INT REFERENCES users(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (branch_id, sku)
);
CREATE INDEX IF NOT EXISTS idx_inventory_items_branch_category ON inventory_items(branch_id, category, is_active);
CREATE INDEX IF NOT EXISTS idx_inventory_items_low_stock ON inventory_items(branch_id, quantity, min_stock) WHERE is_active = true;

CREATE TABLE IF NOT EXISTS inventory_lots (
 id BIGSERIAL PRIMARY KEY, item_id BIGINT NOT NULL REFERENCES inventory_items(id), lot_number VARCHAR(100) NOT NULL,
 expiry_date DATE, received_quantity NUMERIC(14,3) NOT NULL CHECK (received_quantity > 0),
 quantity NUMERIC(14,3) NOT NULL CHECK (quantity >= 0 AND quantity <= received_quantity),
 unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0), received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
 created_by INT REFERENCES users(id), UNIQUE (item_id, lot_number)
);
CREATE INDEX IF NOT EXISTS idx_inventory_lots_expiry ON inventory_lots(expiry_date) WHERE quantity > 0;

CREATE TABLE IF NOT EXISTS inventory_movements (
 id BIGSERIAL PRIMARY KEY, item_id BIGINT NOT NULL REFERENCES inventory_items(id), lot_id BIGINT REFERENCES inventory_lots(id),
 movement_type VARCHAR(12) NOT NULL CHECK (movement_type IN ('in','out','adjustment')),
 quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0), balance_after NUMERIC(14,3) NOT NULL CHECK (balance_after >= 0),
 reason VARCHAR(500) NOT NULL DEFAULT '', reference_type VARCHAR(40), reference_id VARCHAR(100),
 branch_id INT NOT NULL REFERENCES branches(id), created_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_item_date ON inventory_movements(branch_id, item_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_reference ON inventory_movements(reference_type, reference_id) WHERE reference_type IS NOT NULL;

ALTER TABLE inventory_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON inventory_items;
CREATE POLICY tenant_isolation ON inventory_items FOR ALL USING (
 current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
 OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
 current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
 OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
ALTER TABLE inventory_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON inventory_movements;
CREATE POLICY tenant_isolation ON inventory_movements FOR ALL USING (
 current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
 OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
 current_setting('app.roles', true) LIKE '%super_admin%' OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
 OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
ALTER TABLE inventory_lots ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON inventory_lots;
CREATE POLICY tenant_isolation ON inventory_lots FOR ALL USING (
 EXISTS (SELECT 1 FROM inventory_items i WHERE i.id = inventory_lots.item_id AND (
  current_setting('app.roles', true) LIKE '%super_admin%' OR i.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
) WITH CHECK (
 EXISTS (SELECT 1 FROM inventory_items i WHERE i.id = inventory_lots.item_id AND (
  current_setting('app.roles', true) LIKE '%super_admin%' OR i.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL))
);
