-- Reference-data unification, step 1 (additive, no data rewritten, safe to re-run).
--  * Arabic-aware resolver: free text -> medical_specialties.code (name, code or alias)
--  * clinics move from a hard-coded JS array into a real table tied to the catalog
--  * every table that stored a specialty as free text gets specialty_code (FK to the catalog),
--    backfilled from the existing text; a trigger keeps it in sync for ALL writers
--  * legacy text columns are kept untouched until every read path uses the code

CREATE OR REPLACE FUNCTION norm_ar(p_text TEXT) RETURNS TEXT AS $$
  SELECT NULLIF(translate(lower(btrim(COALESCE(p_text, ''))), 'أإآىة', 'اايه'), '')
$$ LANGUAGE sql IMMUTABLE;

CREATE OR REPLACE FUNCTION resolve_specialty_code(p_text TEXT) RETURNS VARCHAR AS $$
  SELECT code FROM (
    SELECT code, 1 AS pri FROM medical_specialties
     WHERE norm_ar(name_ar) = norm_ar(p_text) OR norm_ar(code) = norm_ar(p_text)
    UNION ALL
    SELECT specialty_code, 2 FROM medical_specialty_aliases WHERE norm_ar(alias_text) = norm_ar(p_text)
  ) m
  WHERE norm_ar(p_text) IS NOT NULL
  ORDER BY pri LIMIT 1
$$ LANGUAGE sql STABLE;

CREATE TABLE IF NOT EXISTS clinics (
  id VARCHAR(20) PRIMARY KEY,
  branch_id INT NOT NULL DEFAULT 1,
  name_ar VARCHAR(120) NOT NULL,
  specialty_code VARCHAR(50) NOT NULL REFERENCES medical_specialties(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  floor SMALLINT,
  room VARCHAR(40),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_clinics_specialty ON clinics(specialty_code);

INSERT INTO clinics (id, branch_id, name_ar, specialty_code, floor)
VALUES
  ('cli_01', 1, 'العيادة الباطنية', 'INTERNAL_MEDICINE', 1),
  ('cli_02', 1, 'عيادة الأطفال', 'PEDIATRICS', 1),
  ('cli_03', 1, 'عيادة النساء', 'OBSTETRICS_GYNECOLOGY', 2),
  ('cli_04', 1, 'عيادة العظام', 'ORTHOPEDICS', 2),
  ('cli_05', 1, 'عيادة الجلدية', 'DERMATOLOGY', 1),
  ('cli_06', 1, 'عيادة الجراحة', 'SURGERY', 2)
ON CONFLICT (id) DO NOTHING;

CREATE OR REPLACE FUNCTION sync_specialty_code() RETURNS trigger AS $$
BEGIN
  IF NEW.specialty_code IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.specialty_code IS DISTINCT FROM OLD.specialty_code)
     AND (NEW.specialty IS NULL OR btrim(NEW.specialty) = '') THEN
    -- only the code was supplied: derive the legacy text from the catalog
    SELECT left(name_ar, 50) INTO NEW.specialty FROM medical_specialties WHERE code = NEW.specialty_code;
  ELSIF NEW.specialty IS NOT NULL AND btrim(NEW.specialty) <> ''
     AND (TG_OP = 'INSERT' OR NEW.specialty IS DISTINCT FROM OLD.specialty OR NEW.specialty_code IS NULL) THEN
    NEW.specialty_code := resolve_specialty_code(NEW.specialty);   -- NULL when it matches nothing
  ELSIF NEW.specialty IS NULL AND NEW.specialty_code IS NULL THEN
    NULL;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['visits', 'emr_notes', 'appointments', 'services', 'clinic_schedules', 'online_appointment_requests']
  LOOP
    EXECUTE format('ALTER TABLE %I ADD COLUMN IF NOT EXISTS specialty_code VARCHAR(50) REFERENCES medical_specialties(code) ON UPDATE CASCADE ON DELETE RESTRICT', t);
    EXECUTE format('CREATE INDEX IF NOT EXISTS %I ON %I (specialty_code)', 'idx_' || t || '_specialty_code', t);
    EXECUTE format('UPDATE %I SET specialty_code = resolve_specialty_code(specialty) WHERE specialty_code IS NULL AND specialty IS NOT NULL', t);
    EXECUTE format('DROP TRIGGER IF EXISTS trg_sync_specialty_code ON %I', t);
    EXECUTE format('CREATE TRIGGER trg_sync_specialty_code BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION sync_specialty_code()', t);
  END LOOP;
END $$;

-- Values that matched nothing: must stay empty (or be mapped with an alias) — never guessed.
CREATE OR REPLACE VIEW specialty_unmatched AS
  SELECT 'visits' AS table_name, specialty AS value, count(*) AS n FROM visits WHERE specialty IS NOT NULL AND specialty_code IS NULL GROUP BY specialty
  UNION ALL SELECT 'emr_notes', specialty, count(*) FROM emr_notes WHERE specialty IS NOT NULL AND specialty_code IS NULL GROUP BY specialty
  UNION ALL SELECT 'appointments', specialty, count(*) FROM appointments WHERE specialty IS NOT NULL AND specialty_code IS NULL GROUP BY specialty
  UNION ALL SELECT 'services', specialty, count(*) FROM services WHERE specialty IS NOT NULL AND specialty_code IS NULL GROUP BY specialty
  UNION ALL SELECT 'clinic_schedules', specialty, count(*) FROM clinic_schedules WHERE specialty IS NOT NULL AND specialty_code IS NULL GROUP BY specialty
  UNION ALL SELECT 'online_appointment_requests', specialty, count(*) FROM online_appointment_requests WHERE specialty IS NOT NULL AND specialty_code IS NULL GROUP BY specialty;
