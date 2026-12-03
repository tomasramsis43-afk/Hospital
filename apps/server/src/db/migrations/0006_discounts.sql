-- Phase 2: invoice discounts with segregation of duties.
-- `subtotal` is the sum of items; `discount` is subtracted once, at creation.
-- `total` stays the payable amount so payment/refund constraints keep working.

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS subtotal NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_reason TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_requested_by INT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_approved_by INT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS discount_approved_at TIMESTAMPTZ;

-- Existing invoices had total = items; there was no discount.
UPDATE invoices SET subtotal = total WHERE subtotal = 0 AND discount = 0;

ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_discount_ck;
ALTER TABLE invoices ADD CONSTRAINT invoices_discount_ck
  CHECK (discount >= 0 AND discount <= subtotal);
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_percent_ck;
ALTER TABLE invoices ADD CONSTRAINT invoices_percent_ck
  CHECK (discount_percent >= 0 AND discount_percent <= 100);
