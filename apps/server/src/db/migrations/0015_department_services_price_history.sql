ALTER TABLE services DROP CONSTRAINT IF EXISTS services_category_check;
ALTER TABLE services ADD CONSTRAINT services_category_check CHECK(category IN ('clinic','emergency','lab','radiology','pharmacy','inpatient','intermediate','icu','nursery','dialysis','procedure','other'));
ALTER TABLE services ADD COLUMN IF NOT EXISTS created_by INT REFERENCES users(id);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS service_id INT REFERENCES services(id);
CREATE INDEX IF NOT EXISTS idx_invoice_items_service ON invoice_items(service_id) WHERE service_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS service_price_history(
 id BIGSERIAL PRIMARY KEY,service_id INT NOT NULL REFERENCES services(id),branch_id INT NOT NULL,
 old_price NUMERIC(14,2),new_price NUMERIC(14,2) NOT NULL CHECK(new_price>=0),
 changed_by INT REFERENCES users(id),reason VARCHAR(300) NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_service_price_history_service ON service_price_history(branch_id,service_id,created_at DESC);
CREATE TRIGGER service_price_history_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON service_price_history FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
INSERT INTO service_price_history(service_id,branch_id,old_price,new_price,reason)
 SELECT s.id,s.branch_id,NULL,s.price,'السعر المسجل قبل تفعيل سجل الأسعار'
 FROM services s WHERE NOT EXISTS(SELECT 1 FROM service_price_history h WHERE h.service_id=s.id);
ALTER TABLE services ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON services;
CREATE POLICY tenant_isolation ON services FOR ALL USING(current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL)
 WITH CHECK(current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL);
ALTER TABLE service_price_history ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON service_price_history FOR ALL USING(current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL)
 WITH CHECK(current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL);
