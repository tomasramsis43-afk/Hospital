-- Phase 0 hardening: 2FA, field encryption, settings/prices, RLS, branch isolation

-- ---------- 2FA ----------
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_secret_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_enabled BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_confirmed_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_backup_codes JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_required BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
-- Doctor directory (used by booking, clinic and reports screens)
ALTER TABLE users ADD COLUMN IF NOT EXISTS specialties TEXT[] NOT NULL DEFAULT '{}';
ALTER TABLE users ADD COLUMN IF NOT EXISTS consultation_fee NUMERIC(14,2);
ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS photo_url TEXT;
CREATE INDEX IF NOT EXISTS idx_users_specialties ON users USING gin (specialties);

-- ---------- Encrypted fields + blind indexes ----------
-- national_id is no longer stored in clear text; national_id_bidx enables exact match.
ALTER TABLE patients ADD COLUMN IF NOT EXISTS national_id_enc TEXT;
ALTER TABLE patients ADD COLUMN IF NOT EXISTS national_id_bidx VARCHAR(64);
CREATE INDEX IF NOT EXISTS idx_patients_national_bidx ON patients(national_id_bidx)
  WHERE national_id_bidx IS NOT NULL;
-- Legacy plaintext column stays for the one-time backfill, then is nulled by scripts/encrypt-fields.js.

-- ---------- Settings (prices, discount limits, feature flags) ----------
CREATE TABLE IF NOT EXISTS settings (
  key VARCHAR(100) PRIMARY KEY,
  value JSONB NOT NULL,
  description TEXT,
  version INT NOT NULL DEFAULT 1,
  updated_by INT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO settings (key, value, description) VALUES
  ('discount', '{"receptionMaxPercent": 5, "supervisorMaxPercent": 15, "managerMaxPercent": 100, "requireReason": true}', 'حدود الخصم حسب المستوى'),
  ('clinic', '{"slotMinutes": 15, "openHour": "08:00", "closeHour": "22:00"}', 'إعدادات العيادات'),
  ('queue', '{"callWindowSeconds": 120, "displayRefreshSeconds": 5}', 'إعدادات النداء'),
  ('features', '{"fhir": true, "sms": false, "whatsapp": false, "patientPortal": true, "offlineCashier": true}', 'مفاتيح الميزات')
ON CONFLICT (key) DO NOTHING;

-- ---------- Service catalog (billable items, doctor prices) ----------
CREATE TABLE IF NOT EXISTS services (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL,
  name_ar VARCHAR(160) NOT NULL,
  name_en VARCHAR(160),
  category VARCHAR(40) NOT NULL DEFAULT 'clinic'
    CHECK (category IN ('clinic','lab','radiology','procedure','pharmacy','other')),
  price NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (price >= 0),
  doctor_id INT REFERENCES users(id),
  specialty VARCHAR(50),
  is_active BOOLEAN NOT NULL DEFAULT true,
  branch_id INT NOT NULL DEFAULT 1,
  effective_from DATE NOT NULL DEFAULT CURRENT_DATE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (code, branch_id, effective_from)
);
CREATE INDEX IF NOT EXISTS idx_services_active ON services(branch_id, category, is_active);

INSERT INTO services (code, name_ar, name_en, category, price, specialty) VALUES
  ('CLINIC-GEN', 'كشف عيادة عامة', 'General clinic consultation', 'clinic', 150.00, 'عام'),
  ('CLINIC-INT', 'كشف باطنة', 'Internal medicine consultation', 'clinic', 200.00, 'باطنة'),
  ('CLINIC-PED', 'كشف أطفال', 'Pediatrics consultation', 'clinic', 180.00, 'أطفال'),
  ('CLINIC-ORT', 'كشف عظام', 'Orthopedics consultation', 'clinic', 200.00, 'عظام'),
  ('CLINIC-GYN', 'كشف نساء وتوليد', 'Gynecology consultation', 'clinic', 220.00, 'نساء وتوليد'),
  ('CLINIC-SUR', 'كشف جراحة', 'Surgery consultation', 'clinic', 220.00, 'جراحة'),
  ('LAB-CBC', 'صورة دم كاملة', 'Complete blood count (CBC)', 'lab', 80.00, NULL),
  ('LAB-CRP', 'بروتين سي التفاعلي', 'C-reactive protein (CRP)', 'lab', 90.00, NULL),
  ('LAB-KFT', 'وظائف كلى', 'Kidney function test', 'lab', 140.00, NULL),
  ('LAB-LFT', 'وظائف كبد', 'Liver function test', 'lab', 150.00, NULL),
  ('RAD-CXR', 'أشعة سينية على الصدر', 'Chest X-ray', 'radiology', 180.00, NULL),
  ('RAD-US', 'أشعة تلفزيونية', 'Ultrasound', 'radiology', 300.00, NULL),
  ('RAD-CT', 'أشعة مقطعية', 'CT scan', 'radiology', 1200.00, NULL)
ON CONFLICT DO NOTHING;

-- ---------- Row Level Security ----------
-- The API connects with a non-owner role in production. Each request sets
-- app.branch_id / app.roles inside its transaction (see core/db/pool.js).
-- Table owners (migrations) and superusers bypass RLS by design; CI runs as
-- the owner, production uses the least-privileged hospital_app role.

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['patients','visits','appointments','invoices','payments','ledger_entries','shifts','admissions','emr_notes','clinical_orders']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', tbl);
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = tbl AND column_name = 'branch_id') THEN
      EXECUTE format($f$
        CREATE POLICY tenant_isolation ON %I FOR ALL
        USING (
          current_setting('app.roles', true) LIKE '%%super_admin%%'
          OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
          OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
        )
        WITH CHECK (
          current_setting('app.roles', true) LIKE '%%super_admin%%'
          OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
          OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
        )$f$, tbl);
    END IF;
  END LOOP;
END $$;

-- Emr notes and orders have no branch column: derive it from the visit.
DROP POLICY IF EXISTS tenant_isolation ON emr_notes;
CREATE POLICY tenant_isolation ON emr_notes FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR EXISTS (SELECT 1 FROM visits v WHERE v.id = emr_notes.visit_id
               AND (v.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
                    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)))
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR EXISTS (SELECT 1 FROM visits v WHERE v.id = emr_notes.visit_id
               AND (v.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
                    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)));

DROP POLICY IF EXISTS tenant_isolation ON clinical_orders;
CREATE POLICY tenant_isolation ON clinical_orders FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR EXISTS (SELECT 1 FROM visits v WHERE v.id = clinical_orders.visit_id
               AND (v.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
                    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)))
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR EXISTS (SELECT 1 FROM visits v WHERE v.id = clinical_orders.visit_id
               AND (v.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
                    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)));
