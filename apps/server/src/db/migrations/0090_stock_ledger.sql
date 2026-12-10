-- Stock movements move the books (findings F-INV-01..05, F-AP-02, F-AP-03).
--
-- Accounts used by the stock layer (modules/inventory/stock.js):
--   2150  goods received that no supplier invoice has billed yet (credit at receipt, debit when
--         the supplier invoice arrives).
--   5150  supplies consumed by departments and the lab.
--   5160  stock count differences (shortage debit, surplus credit).
--   4310  discounts received on supplier invoices.
INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, is_postable) VALUES
  ('2150', 'بضاعة مستلمة لم ترد فاتورتها', 'Goods received not invoiced', 'liability', true),
  ('5150', 'مستلزمات مستهلكة', 'Supplies consumed', 'expense', true),
  ('5160', 'فروقات جرد المخزون', 'Stock count differences', 'expense', true),
  ('4310', 'خصم مكتسب من الموردين', 'Discounts received from suppliers', 'revenue', true)
ON CONFLICT (code) DO NOTHING;

-- A lot row is one cost layer. Receiving the same lot number again at a different cost used to
-- overwrite the cost of the stock already on hand (F-INV-05); it now opens a second layer.
DO $$
DECLARE c TEXT;
BEGIN
  SELECT con.conname INTO c
    FROM pg_constraint con
   WHERE con.conrelid = 'inventory_lots'::regclass AND con.contype = 'u'
     AND (SELECT array_agg(a.attname::text ORDER BY a.attname)
            FROM unnest(con.conkey) k JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k)
         = ARRAY['item_id', 'lot_number'];
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE inventory_lots DROP CONSTRAINT %I', c);
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_inventory_lots_item_lot_cost ON inventory_lots (item_id, lot_number, unit_cost);

-- One supplier invoice number is posted once per supplier (F-AP-03). Checked on new rows only, so
-- the migration does not fail on duplicates that may already exist; those stay for review.
CREATE OR REPLACE FUNCTION pharmacy_purchase_invoice_once() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.supplier_invoice_no IS NULL OR btrim(NEW.supplier_invoice_no) = '' THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('pharmacy_purchase_invoice'), COALESCE(NEW.supplier_id, 0)::int);
  IF EXISTS (SELECT 1 FROM pharmacy_purchases
              WHERE branch_id = NEW.branch_id
                AND supplier_id IS NOT DISTINCT FROM NEW.supplier_id
                AND lower(btrim(supplier_invoice_no)) = lower(btrim(NEW.supplier_invoice_no))
                AND id <> NEW.id) THEN
    RAISE EXCEPTION 'فاتورة المورد رقم % مسجلة من قبل', NEW.supplier_invoice_no USING ERRCODE = 'HL001';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS pharmacy_purchase_invoice_once ON pharmacy_purchases;
CREATE TRIGGER pharmacy_purchase_invoice_once BEFORE INSERT ON pharmacy_purchases
  FOR EACH ROW EXECUTE FUNCTION pharmacy_purchase_invoice_once();
