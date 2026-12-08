-- Variable price: management ticks it on a service and reception may then type the amount of that line.
ALTER TABLE services DROP CONSTRAINT IF EXISTS services_price_mode_ck;
ALTER TABLE services ADD CONSTRAINT services_price_mode_ck CHECK (
  price_mode IN ('fixed', 'variable')
  OR (price_mode = 'open' AND min_price IS NOT NULL AND max_price IS NOT NULL AND min_price > 0 AND max_price >= min_price));
ALTER TABLE invoice_items DROP CONSTRAINT IF EXISTS invoice_items_price_source_ck;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_price_source_ck CHECK (
  price_source = 'catalog'
  OR (price_source = 'reception' AND price_entered_by IS NOT NULL)
  OR (price_source = 'doctor' AND price_doctor_name IS NOT NULL AND price_note IS NOT NULL AND price_entered_by IS NOT NULL));
ALTER TABLE encounter_charges ADD COLUMN IF NOT EXISTS unit_price NUMERIC(14,2) CHECK (unit_price > 0);
