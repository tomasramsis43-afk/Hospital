-- Electronic prescriptions with medication safety checks, and the inpatient medication administration record (MAR).
--
-- Safety knowledge is data, editable by the medical director, never hard-coded:
--   drug_class_members  generic name -> class (ssri, nsaid, ace inhibitor, penicillin, ...)
--   drug_interactions   pairs of generic names or classes (existing table, extended below)
--   allergy_groups      what a recorded allergy term ("بنسلين", "penicillin") excludes
--   drug_dose_limits    maximum single and daily dose in mg for adults
-- The seed rows are common, well-known examples to start from; each hospital's pharmacy and therapeutics committee
-- reviews and extends them. They are not a complete drug-interaction database.

CREATE TABLE IF NOT EXISTS drug_class_members (
  class_name VARCHAR(80) NOT NULL,
  generic_name VARCHAR(120) NOT NULL,
  PRIMARY KEY (class_name, generic_name)
);

CREATE TABLE IF NOT EXISTS allergy_groups (
  term VARCHAR(120) NOT NULL,
  excludes VARCHAR(120) NOT NULL,
  severity VARCHAR(20) NOT NULL DEFAULT 'contraindicated' CHECK (severity IN ('major', 'contraindicated')),
  PRIMARY KEY (term, excludes)
);

CREATE TABLE IF NOT EXISTS drug_dose_limits (
  generic_name VARCHAR(120) PRIMARY KEY,
  max_single_mg NUMERIC(10,2),
  max_daily_mg NUMERIC(10,2),
  note VARCHAR(300)
);

CREATE TABLE IF NOT EXISTS prescriptions (
  id BIGSERIAL PRIMARY KEY,
  rx_number VARCHAR(30) UNIQUE,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT,
  admission_id INT,
  prescriber_id INT REFERENCES users(id),
  status VARCHAR(20) NOT NULL DEFAULT 'active'
    CHECK (status IN ('active', 'partially_dispensed', 'dispensed', 'cancelled', 'completed')),
  notes VARCHAR(1000),
  alerts JSONB NOT NULL DEFAULT '[]',
  override_reason VARCHAR(500),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  cancelled_at TIMESTAMPTZ,
  cancelled_by INT REFERENCES users(id),
  cancel_reason VARCHAR(300)
);
CREATE INDEX IF NOT EXISTS idx_prescriptions_patient ON prescriptions (patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_status ON prescriptions (branch_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_prescriptions_admission ON prescriptions (admission_id) WHERE admission_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS prescription_items (
  id BIGSERIAL PRIMARY KEY,
  prescription_id BIGINT NOT NULL REFERENCES prescriptions(id) ON DELETE CASCADE,
  item_id INT REFERENCES inventory_items(id),
  drug_name VARCHAR(200) NOT NULL,
  generic_name VARCHAR(200),
  strength_mg NUMERIC(10,2),
  dose_text VARCHAR(80),
  route VARCHAR(30) NOT NULL DEFAULT 'oral',
  times_per_day NUMERIC(5,2),
  duration_days INT CHECK (duration_days IS NULL OR duration_days BETWEEN 1 AND 365),
  quantity NUMERIC(10,2) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  dispensed_quantity NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK (dispensed_quantity >= 0),
  instructions VARCHAR(300),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id)
);
CREATE INDEX IF NOT EXISTS idx_prescription_items_rx ON prescription_items (prescription_id);

CREATE TABLE IF NOT EXISTS prescription_dispenses (
  id BIGSERIAL PRIMARY KEY,
  prescription_id BIGINT NOT NULL REFERENCES prescriptions(id),
  sale_id INT,
  items JSONB NOT NULL,
  dispensed_by INT REFERENCES users(id),
  dispensed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id)
);
CREATE INDEX IF NOT EXISTS idx_prescription_dispenses_rx ON prescription_dispenses (prescription_id);

-- Medication administration record: one row per dose given, held or refused at the bedside.
CREATE TABLE IF NOT EXISTS medication_administrations (
  id BIGSERIAL PRIMARY KEY,
  prescription_item_id BIGINT NOT NULL REFERENCES prescription_items(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  admission_id INT,
  status VARCHAR(10) NOT NULL CHECK (status IN ('given', 'held', 'refused')),
  dose_text VARCHAR(80),
  note VARCHAR(300),
  patient_scanned BOOLEAN NOT NULL DEFAULT false,
  drug_scanned BOOLEAN NOT NULL DEFAULT false,
  given_by INT REFERENCES users(id),
  given_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL DEFAULT 1 REFERENCES branches(id)
);
CREATE INDEX IF NOT EXISTS idx_mar_item ON medication_administrations (prescription_item_id, given_at DESC);
CREATE INDEX IF NOT EXISTS idx_mar_admission ON medication_administrations (admission_id, given_at DESC);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['prescriptions', 'prescription_items', 'prescription_dispenses', 'medication_administrations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I FOR ALL
      USING (current_setting('app.roles', true) LIKE '%%super_admin%%'
             OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
      WITH CHECK (current_setting('app.roles', true) LIKE '%%super_admin%%'
             OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)$p$, t);
  END LOOP;
END $$;

INSERT INTO drug_class_members (class_name, generic_name) VALUES
  ('nsaid', 'ibuprofen'), ('nsaid', 'diclofenac'), ('nsaid', 'naproxen'), ('nsaid', 'ketoprofen'),
  ('nsaid', 'meloxicam'), ('nsaid', 'celecoxib'), ('nsaid', 'aspirin'), ('nsaid', 'indomethacin'),
  ('ssri', 'fluoxetine'), ('ssri', 'sertraline'), ('ssri', 'escitalopram'), ('ssri', 'citalopram'), ('ssri', 'paroxetine'),
  ('ace inhibitor', 'captopril'), ('ace inhibitor', 'enalapril'), ('ace inhibitor', 'lisinopril'),
  ('ace inhibitor', 'ramipril'), ('ace inhibitor', 'perindopril'),
  ('arb', 'losartan'), ('arb', 'valsartan'), ('arb', 'candesartan'), ('arb', 'irbesartan'), ('arb', 'telmisartan'),
  ('penicillin', 'penicillin'), ('penicillin', 'amoxicillin'), ('penicillin', 'ampicillin'),
  ('penicillin', 'amoxicillin/clavulanate'), ('penicillin', 'flucloxacillin'), ('penicillin', 'piperacillin'),
  ('cephalosporin', 'cefalexin'), ('cephalosporin', 'cefuroxime'), ('cephalosporin', 'ceftriaxone'), ('cephalosporin', 'cefixime'),
  ('sulfonamide', 'sulfamethoxazole'), ('sulfonamide', 'sulfamethoxazole/trimethoprim'),
  ('macrolide', 'clarithromycin'), ('macrolide', 'erythromycin'), ('macrolide', 'azithromycin'),
  ('statin', 'simvastatin'), ('statin', 'atorvastatin'), ('statin', 'rosuvastatin'),
  ('potassium-sparing', 'spironolactone'), ('potassium-sparing', 'amiloride'), ('potassium', 'potassium chloride'),
  ('nitrate', 'isosorbide mononitrate'), ('nitrate', 'isosorbide dinitrate'), ('nitrate', 'nitroglycerin'),
  ('pde5 inhibitor', 'sildenafil'), ('pde5 inhibitor', 'tadalafil'),
  ('opioid', 'tramadol'), ('opioid', 'morphine'), ('opioid', 'codeine'), ('opioid', 'pethidine'),
  ('benzodiazepine', 'diazepam'), ('benzodiazepine', 'alprazolam'), ('benzodiazepine', 'clonazepam'), ('benzodiazepine', 'lorazepam'),
  ('quinolone', 'ciprofloxacin'), ('quinolone', 'levofloxacin'), ('quinolone', 'moxifloxacin'),
  ('anticoagulant', 'warfarin'), ('anticoagulant', 'apixaban'), ('anticoagulant', 'rivaroxaban'), ('anticoagulant', 'enoxaparin'),
  ('antiplatelet', 'clopidogrel'), ('antiplatelet', 'aspirin')
ON CONFLICT DO NOTHING;

INSERT INTO drug_interactions (drug_a, drug_b, severity, description) VALUES
  ('anticoagulant', 'nsaid', 'major', 'زيادة خطر النزيف عند الجمع بين مضاد التجلط ومضادات الالتهاب غير الستيرويدية'),
  ('anticoagulant', 'antiplatelet', 'major', 'زيادة خطر النزيف عند الجمع بين مضاد التجلط ومضاد الصفائح'),
  ('warfarin', 'clarithromycin', 'major', 'الكلاريثرومايسين يرفع مستوى الوارفارين ونسبة INR'),
  ('warfarin', 'ciprofloxacin', 'major', 'السيبروفلوكساسين قد يرفع نسبة INR مع الوارفارين'),
  ('warfarin', 'sulfamethoxazole/trimethoprim', 'major', 'يرفع نسبة INR بشدة مع الوارفارين'),
  ('ace inhibitor', 'potassium-sparing', 'major', 'خطر فرط بوتاسيوم الدم'),
  ('arb', 'potassium-sparing', 'major', 'خطر فرط بوتاسيوم الدم'),
  ('ace inhibitor', 'arb', 'major', 'الجمع بين مثبط الإنزيم المحول ومضاد مستقبلات الأنجيوتنسين يزيد خطر الفشل الكلوي وفرط البوتاسيوم'),
  ('nitrate', 'pde5 inhibitor', 'contraindicated', 'هبوط شديد في ضغط الدم؛ ممنوع الجمع'),
  ('ssri', 'opioid', 'major', 'خطر متلازمة السيروتونين خاصة مع الترامادول'),
  ('opioid', 'benzodiazepine', 'major', 'تثبيط تنفسي وزيادة خطر الوفاة عند الجمع'),
  ('simvastatin', 'clarithromycin', 'contraindicated', 'خطر انحلال العضلات؛ أوقف السيمفاستاتين أثناء العلاج'),
  ('simvastatin', 'erythromycin', 'contraindicated', 'خطر انحلال العضلات؛ أوقف السيمفاستاتين أثناء العلاج'),
  ('clopidogrel', 'omeprazole', 'moderate', 'الأوميبرازول يقلل فاعلية الكلوبيدوجريل؛ يفضل بانتوبرازول'),
  ('methotrexate', 'sulfamethoxazole/trimethoprim', 'major', 'تثبيط نخاع العظم'),
  ('digoxin', 'amiodarone', 'major', 'الأميودارون يرفع مستوى الديجوكسين'),
  ('nsaid', 'ace inhibitor', 'moderate', 'قد يقلل أثر خافض الضغط ويضر الكلى خاصة عند كبار السن'),
  ('quinolone', 'theophylline', 'major', 'يرفع مستوى الثيوفيلين وخطر التشنجات')
ON CONFLICT DO NOTHING;

INSERT INTO allergy_groups (term, excludes, severity) VALUES
  ('بنسلين', 'cephalosporin', 'major'), ('البنسلين', 'cephalosporin', 'major'), ('penicillin', 'cephalosporin', 'major')
ON CONFLICT DO NOTHING;
INSERT INTO allergy_groups (term, excludes) VALUES
  ('بنسلين', 'penicillin'), ('البنسلين', 'penicillin'), ('penicillin', 'penicillin'),
  ('سلفا', 'sulfonamide'), ('مشتقات السلفا', 'sulfonamide'), ('sulfa', 'sulfonamide'),
  ('أسبرين', 'nsaid'), ('الأسبرين', 'nsaid'), ('aspirin', 'nsaid'),
  ('مضادات الالتهاب', 'nsaid'), ('nsaid', 'nsaid'),
  ('سيفالوسبورين', 'cephalosporin'), ('cephalosporin', 'cephalosporin'),
  ('كينولون', 'quinolone'), ('quinolone', 'quinolone'),
  ('ماكروليد', 'macrolide'), ('macrolide', 'macrolide'),
  ('مورفين', 'opioid'), ('أفيونات', 'opioid'), ('opioid', 'opioid')
ON CONFLICT DO NOTHING;

INSERT INTO drug_dose_limits (generic_name, max_single_mg, max_daily_mg, note) VALUES
  ('paracetamol', 1000, 4000, 'الحد الأقصى للبالغين؛ أقل لمرضى الكبد'),
  ('ibuprofen', 800, 3200, NULL),
  ('diclofenac', 75, 150, NULL),
  ('naproxen', 500, 1500, NULL),
  ('aspirin', 1000, 4000, NULL),
  ('amoxicillin', 1000, 3000, NULL),
  ('amoxicillin/clavulanate', 1000, 3000, NULL),
  ('azithromycin', 500, 500, NULL),
  ('clarithromycin', 500, 1000, NULL),
  ('ciprofloxacin', 750, 1500, NULL),
  ('levofloxacin', 750, 750, NULL),
  ('metformin', 1000, 3000, NULL),
  ('tramadol', 100, 400, NULL),
  ('omeprazole', 40, 80, NULL),
  ('pantoprazole', 40, 80, NULL),
  ('atorvastatin', 80, 80, NULL),
  ('simvastatin', 40, 40, NULL),
  ('amlodipine', 10, 10, NULL),
  ('furosemide', 80, 600, NULL),
  ('prednisolone', 60, 80, NULL),
  ('diazepam', 10, 40, NULL),
  ('warfarin', 10, 10, 'الجرعة حسب نسبة INR')
ON CONFLICT DO NOTHING;
