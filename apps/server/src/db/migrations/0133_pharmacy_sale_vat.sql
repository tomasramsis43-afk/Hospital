-- Output VAT on pharmacy sales (finding F-PH-02). The shelf price the patient pays already includes
-- VAT, so each sale line keeps the item's VAT rate at the time of sale and the VAT inside its
-- (discounted) amount; the sale's vat_amount (column from 0024) is their sum and is posted to 2200.
-- vat_rate stays NULL on sales made before this change (no VAT was calculated for them).
-- Additive only: no existing row is changed.
ALTER TABLE pharmacy_sale_items
  ADD COLUMN IF NOT EXISTS vat_rate NUMERIC(5,2),
  ADD COLUMN IF NOT EXISTS vat_amount NUMERIC(14,2) NOT NULL DEFAULT 0;
