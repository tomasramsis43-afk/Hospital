-- Central medical-specialty reference catalog.
-- Additive only: legacy specialty text columns and historical rows are intentionally untouched.
-- Values placed in employees.department are not migrated because that field is currently ambiguous.
CREATE TABLE IF NOT EXISTS medical_specialties (
  code VARCHAR(50) PRIMARY KEY,
  name_ar VARCHAR(120) NOT NULL UNIQUE,
  name_en VARCHAR(120),
  sort_order SMALLINT NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS medical_specialty_aliases (
  alias_text VARCHAR(120) PRIMARY KEY,
  specialty_code VARCHAR(50) NOT NULL REFERENCES medical_specialties(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_medical_specialty_aliases_code
  ON medical_specialty_aliases(specialty_code);

-- Seed only specialties already present in application picklists or explicit specialty fields.
-- Do not infer that HR department labels such as "طوارئ" are specialties.
INSERT INTO medical_specialties (code, name_ar, name_en, sort_order)
VALUES
  ('GENERAL', 'عام', 'General Practice', 10),
  ('INTERNAL_MEDICINE', 'باطنة', 'Internal Medicine', 20),
  ('PEDIATRICS', 'أطفال', 'Pediatrics', 30),
  ('OBSTETRICS_GYNECOLOGY', 'نساء وتوليد', 'Obstetrics and Gynecology', 40),
  ('ORTHOPEDICS', 'عظام', 'Orthopedics', 50),
  ('DERMATOLOGY', 'جلدية', 'Dermatology', 60),
  ('SURGERY', 'جراحة', 'Surgery', 70),
  ('DENTISTRY', 'أسنان', 'Dentistry', 80)
ON CONFLICT (code) DO NOTHING;

INSERT INTO medical_specialty_aliases (alias_text, specialty_code)
VALUES
  ('اطفال', 'PEDIATRICS'),
  ('اسنان', 'DENTISTRY'),
  ('نسا وولادة', 'OBSTETRICS_GYNECOLOGY')
ON CONFLICT (alias_text) DO NOTHING;
