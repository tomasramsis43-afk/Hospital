-- A pharmacy sale cannot collect more than its total, nor discount more than its subtotal.
-- The service already refuses both; these keep a direct write from breaking the cash figures.
-- NOT VALID: enforced for new and changed rows without failing on any legacy row.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pharmacy_sales_paid_not_over_total') THEN
    ALTER TABLE pharmacy_sales ADD CONSTRAINT pharmacy_sales_paid_not_over_total CHECK (paid_amount <= total) NOT VALID;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'pharmacy_sales_discount_not_over_subtotal') THEN
    ALTER TABLE pharmacy_sales ADD CONSTRAINT pharmacy_sales_discount_not_over_subtotal CHECK (discount <= subtotal) NOT VALID;
  END IF;
END $$;
