-- EDA (Egyptian Drug Authority) code and barcode for inventory items, entered manually in-app.
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS eda_code VARCHAR(40);
ALTER TABLE inventory_items ADD COLUMN IF NOT EXISTS barcode VARCHAR(64);
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_items_barcode ON inventory_items (branch_id, barcode) WHERE barcode IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_inventory_items_eda_code ON inventory_items (eda_code) WHERE eda_code IS NOT NULL;
