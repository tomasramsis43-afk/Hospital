-- Review of drug VAT rates before / after the pharmacy sales VAT fix (F-PH-02).
-- NOT run automatically. Read-only: it changes nothing.
--
-- From this change on, a pharmacy sale posts the VAT inside the shelf price to 2200 at the item's
-- vat_rate. The column default and the drug form default are 14, so a medicine entered without
-- touching the VAT field carries 14% although most medicines in Egypt are exempt. Such items would
-- now move 14/114 of their sales from pharmacy revenue (4200) to VAT payable (2200).
-- Run this, have the pharmacy / accountant confirm which items are really taxable (cosmetics,
-- supplements, devices...), and set the others to 0 from the drug screen (or one UPDATE per item
-- after review). Past sales are not affected.
--
--   psql "$DATABASE_URL" -f scripts/repair/pharmacy-drug-vat-review.sql

SELECT i.branch_id, i.id, i.sku, i.name, i.generic_name, i.vat_rate, i.sell_price, i.quantity,
       (SELECT COUNT(*) FROM pharmacy_sale_items si WHERE si.item_id = i.id) AS sale_lines
  FROM inventory_items i
 WHERE i.category = 'drug' AND i.is_active AND i.vat_rate > 0
 ORDER BY i.branch_id, i.name;

-- After review, for each item confirmed exempt (example, do not run blindly):
-- UPDATE inventory_items SET vat_rate = 0, updated_at = NOW() WHERE id = <item id> AND category = 'drug';
