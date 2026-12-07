-- Open-price services: the doctor decides the price (e.g. stitches) and reception enters it on the invoice.
-- Management defines the allowed range per service; a price outside it needs a supervisor (price:approve).
-- Every existing service stays 'fixed', so nothing changes until management switches a service to 'open'.
ALTER TABLE services
  ADD COLUMN IF NOT EXISTS price_mode VARCHAR(10) NOT NULL DEFAULT 'fixed',
  ADD COLUMN IF NOT EXISTS min_price NUMERIC(14,2),
  ADD COLUMN IF NOT EXISTS max_price NUMERIC(14,2);
ALTER TABLE services DROP CONSTRAINT IF EXISTS services_price_mode_ck;
ALTER TABLE services ADD CONSTRAINT services_price_mode_ck CHECK (
  price_mode = 'fixed'
  OR (price_mode = 'open' AND min_price IS NOT NULL AND max_price IS NOT NULL AND min_price > 0 AND max_price >= min_price));

-- Where each invoice line's price came from, and who decided / entered / approved it (snapshot, like the service name).
ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS price_source VARCHAR(10) NOT NULL DEFAULT 'catalog',
  ADD COLUMN IF NOT EXISTS price_doctor_user_id INT REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS price_doctor_employee_id INT REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS price_doctor_name VARCHAR(200),
  ADD COLUMN IF NOT EXISTS price_note VARCHAR(300),
  ADD COLUMN IF NOT EXISTS price_entered_by INT REFERENCES users(id),
  ADD COLUMN IF NOT EXISTS price_approved_by INT REFERENCES users(id);
ALTER TABLE invoice_items DROP CONSTRAINT IF EXISTS invoice_items_price_source_ck;
ALTER TABLE invoice_items ADD CONSTRAINT invoice_items_price_source_ck CHECK (
  price_source = 'catalog'
  OR (price_source = 'doctor' AND price_doctor_name IS NOT NULL AND price_note IS NOT NULL AND price_entered_by IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_invoice_items_doctor_price ON invoice_items(price_doctor_employee_id, price_doctor_user_id) WHERE price_source = 'doctor';

INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES ('price:approve','price','approve','اعتماد سعر خدمة خارج الحدود المسموحة',true)
ON CONFLICT DO NOTHING;
