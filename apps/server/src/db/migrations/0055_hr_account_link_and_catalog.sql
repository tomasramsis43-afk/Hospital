-- HR ↔ login-account link, plus readable specialty codes.
-- Additive and re-runnable.

-- One login per employee and one employee per login.
CREATE UNIQUE INDEX IF NOT EXISTS uq_employees_user_id
  ON employees(user_id) WHERE user_id IS NOT NULL;

-- Emergency medicine is a real specialty (it was left out of the first catalog).
INSERT INTO medical_specialties (code, name_ar, name_en, sort_order)
VALUES ('EMERGENCY', 'طوارئ', 'Emergency Medicine', 15)
ON CONFLICT (code) DO NOTHING;

INSERT INTO medical_specialty_aliases (alias_text, specialty_code)
SELECT v.alias_text, 'EMERGENCY'
  FROM (VALUES ('الطوارئ'), ('الطواريء'), ('طب الطوارئ')) AS v(alias_text)
 WHERE EXISTS (SELECT 1 FROM medical_specialties WHERE code = 'EMERGENCY')
ON CONFLICT (alias_text) DO NOTHING;

-- 0044 created catalog rows with hash codes (HR_<md5>) for specialties found in HR data.
-- Give the well-known ones a readable, stable code. Foreign keys cascade (ON UPDATE CASCADE).
DO $$
DECLARE
  r RECORD;
  old_code TEXT;
BEGIN
  FOR r IN
    SELECT * FROM (VALUES
      ('رمد',         'OPHTHALMOLOGY',    'Ophthalmology',          90),
      ('انف واذن',    'ENT',              'Ear, Nose and Throat',  100),
      ('تغذيه',       'NUTRITION',        'Clinical Nutrition',    110),
      ('مسالك',       'UROLOGY',          'Urology',               120),
      ('علاج الم',    'PAIN_MANAGEMENT',  'Pain Management',       130),
      ('صدريه',       'CHEST',            'Chest Diseases',        140),
      ('اوعية دموية', 'VASCULAR_SURGERY', 'Vascular Surgery',      150),
      ('مخ و اعصاب',  'NEUROLOGY',        'Neurology',             160),
      ('قلب',         'CARDIOLOGY',       'Cardiology',            170),
      ('كلي',         'NEPHROLOGY',       'Nephrology',            180)
    ) AS v(label, new_code, name_en, sort_order)
  LOOP
    old_code := 'HR_' || UPPER(SUBSTRING(MD5(LOWER(r.label)) FROM 1 FOR 40));
    IF EXISTS (SELECT 1 FROM medical_specialties WHERE code = old_code)
       AND NOT EXISTS (SELECT 1 FROM medical_specialties WHERE code = r.new_code) THEN
      UPDATE medical_specialties
         SET code = r.new_code, name_en = r.name_en, sort_order = r.sort_order, updated_at = NOW()
       WHERE code = old_code;
    END IF;
  END LOOP;
END $$;
