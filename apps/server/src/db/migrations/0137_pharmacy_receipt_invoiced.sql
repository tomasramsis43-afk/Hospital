-- A pharmacy receipt (توريد) books stock against "goods received not invoiced" (2150). When the supplier's
-- invoice is entered as a pharmacy purchase on that receipt, the purchase clears 2150 instead of adding the
-- stock a second time. This column records which purchase invoiced a receipt movement, so it is invoiced once.
ALTER TABLE inventory_movements ADD COLUMN IF NOT EXISTS invoiced_purchase_id BIGINT REFERENCES pharmacy_purchases(id);
ALTER TABLE pharmacy_purchase_items ADD COLUMN IF NOT EXISTS against_receipt BOOLEAN NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS idx_inventory_movements_receipt_open
  ON inventory_movements(item_id, lot_id) WHERE reference_type = 'pharmacy_receive' AND invoiced_purchase_id IS NULL;
