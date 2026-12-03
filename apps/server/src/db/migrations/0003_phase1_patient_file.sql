-- Phase 1: Arabic search, duplicate prevention, merge, booking, queue numbers

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE EXTENSION IF NOT EXISTS btree_gist;

-- Same letter folding the Node side uses (core/arabic/normalize.js):
-- strip tashkeel and tatweel, fold alef/yeh/teh-marbuta/hamza forms, Arabic digits to Latin
CREATE FUNCTION arabic_normalize(t text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT lower(btrim(regexp_replace(
    translate(
      regexp_replace(t, '[\u064B-\u0652\u0640]', '', 'g'),
      'أإآٱىةؤئ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
      'اااايهوي01234567890123456789'),
    '\s+', ' ', 'g')))
$$;

ALTER TABLE patients ADD COLUMN search_name TEXT GENERATED ALWAYS AS (arabic_normalize(full_name)) STORED;
CREATE INDEX idx_patients_search_name_trgm ON patients USING gin (search_name gin_trgm_ops);
CREATE INDEX idx_patients_national_id ON patients(national_id) WHERE national_id IS NOT NULL;

ALTER TABLE patients ADD COLUMN merged_into INT REFERENCES patients(id);
ALTER TABLE patients ADD COLUMN merged_at TIMESTAMPTZ;
ALTER TABLE patients ADD COLUMN merged_by INT;
CREATE INDEX idx_patients_merged_into ON patients(merged_into) WHERE merged_into IS NOT NULL;

CREATE TABLE patient_merges (
  id SERIAL PRIMARY KEY,
  source_id INT NOT NULL REFERENCES patients(id),
  target_id INT NOT NULL REFERENCES patients(id),
  source_mrn VARCHAR(20) NOT NULL,
  target_mrn VARCHAR(20) NOT NULL,
  reason TEXT NOT NULL,
  moved JSONB NOT NULL,
  merged_by INT,
  branch_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (source_id <> target_id)
);
CREATE TRIGGER patient_merges_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON patient_merges
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Queue numbers restart every day (Cairo time) per branch and specialty
CREATE TABLE queue_counters (
  branch_id INT NOT NULL,
  specialty VARCHAR(50) NOT NULL,
  day DATE NOT NULL,
  last_number INT NOT NULL DEFAULT 0,
  PRIMARY KEY (branch_id, specialty, day)
);
ALTER TABLE visits ADD COLUMN queue_number INT;

CREATE TABLE appointments (
  id SERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  specialty VARCHAR(50) NOT NULL,
  doctor_id INT REFERENCES users(id),
  scheduled_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'booked'
    CHECK (status IN ('booked', 'checked_in', 'cancelled', 'no_show')),
  visit_id INT REFERENCES visits(id),
  notes TEXT,
  cancel_reason TEXT,
  branch_id INT NOT NULL DEFAULT 1,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > scheduled_at),
  -- the database itself refuses to double-book a doctor
  EXCLUDE USING gist (
    doctor_id WITH =,
    tstzrange(scheduled_at, ends_at) WITH &&
  ) WHERE (doctor_id IS NOT NULL AND status IN ('booked', 'checked_in'))
);
CREATE INDEX idx_appointments_day ON appointments(branch_id, scheduled_at);
CREATE INDEX idx_appointments_patient ON appointments(patient_id, scheduled_at);
