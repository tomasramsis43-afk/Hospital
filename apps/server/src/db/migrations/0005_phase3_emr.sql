-- Phase 3: clinics and EMR. Signed notes are immutable; ICD-10 coded diagnoses; clinical orders with a lifecycle

CREATE TABLE icd10_codes (
  code VARCHAR(10) PRIMARY KEY,
  title_en TEXT NOT NULL,
  title_ar TEXT,
  chapter VARCHAR(5),
  search_text TEXT NOT NULL
);
CREATE INDEX idx_icd10_search ON icd10_codes USING gin (search_text gin_trgm_ops);

-- Starter set of common codes. Load the full WHO list through a data migration later.
INSERT INTO icd10_codes (code, title_en, title_ar, chapter, search_text) SELECT code, en, ar, ch,
  lower(code || ' ' || en || ' ' || arabic_normalize(ar)) FROM (VALUES
  ('A09','Infectious gastroenteritis and colitis','التهاب معدي معوي','I'),
  ('B34.9','Viral infection, unspecified','عدوى فيروسية','I'),
  ('E10.9','Type 1 diabetes mellitus without complications','سكري النوع الأول','IV'),
  ('E11.9','Type 2 diabetes mellitus without complications','سكري النوع الثاني','IV'),
  ('E03.9','Hypothyroidism, unspecified','قصور الغدة الدرقية','IV'),
  ('E66.9','Obesity, unspecified','سمنة','IV'),
  ('E78.5','Hyperlipidemia, unspecified','ارتفاع دهون الدم','IV'),
  ('D50.9','Iron deficiency anemia, unspecified','أنيميا نقص الحديد','III'),
  ('F32.9','Depressive episode, unspecified','نوبة اكتئاب','V'),
  ('F41.9','Anxiety disorder, unspecified','اضطراب قلق','V'),
  ('G43.9','Migraine, unspecified','صداع نصفي','VI'),
  ('G44.2','Tension-type headache','صداع توتري','VI'),
  ('H66.9','Otitis media, unspecified','التهاب الأذن الوسطى','VIII'),
  ('H10.9','Conjunctivitis, unspecified','التهاب الملتحمة','VII'),
  ('I10','Essential (primary) hypertension','ارتفاع ضغط الدم الأساسي','IX'),
  ('I20.9','Angina pectoris, unspecified','ذبحة صدرية','IX'),
  ('I25.9','Chronic ischemic heart disease, unspecified','مرض القلب الإقفاري المزمن','IX'),
  ('I50.9','Heart failure, unspecified','فشل القلب','IX'),
  ('J00','Acute nasopharyngitis (common cold)','نزلة برد','X'),
  ('J02.9','Acute pharyngitis, unspecified','التهاب حلق حاد','X'),
  ('J03.9','Acute tonsillitis, unspecified','التهاب لوزتين حاد','X'),
  ('J06.9','Acute upper respiratory infection, unspecified','التهاب تنفسي علوي حاد','X'),
  ('J18.9','Pneumonia, unspecified','التهاب رئوي','X'),
  ('J20.9','Acute bronchitis, unspecified','التهاب شعبي حاد','X'),
  ('J30.4','Allergic rhinitis, unspecified','التهاب أنف تحسسي','X'),
  ('J45.9','Asthma, unspecified','ربو','X'),
  ('K21.9','Gastro-esophageal reflux disease','ارتجاع المريء','XI'),
  ('K29.7','Gastritis, unspecified','التهاب المعدة','XI'),
  ('K30','Functional dyspepsia','عسر هضم','XI'),
  ('K59.0','Constipation','إمساك','XI'),
  ('L20.9','Atopic dermatitis, unspecified','إكزيما تأتبية','XII'),
  ('L40.9','Psoriasis, unspecified','صدفية','XII'),
  ('L70.9','Acne, unspecified','حب الشباب','XII'),
  ('M54.5','Low back pain','ألم أسفل الظهر','XIII'),
  ('M54.2','Cervicalgia','ألم الرقبة','XIII'),
  ('M17.9','Osteoarthritis of knee, unspecified','خشونة الركبة','XIII'),
  ('M51.2','Other intervertebral disc displacement','انزلاق غضروفي','XIII'),
  ('N39.0','Urinary tract infection, site not specified','التهاب المسالك البولية','XIV'),
  ('N76.0','Acute vaginitis','التهاب مهبلي حاد','XIV'),
  ('O80','Encounter for full-term uncomplicated delivery','ولادة طبيعية','XV'),
  ('Z34.9','Supervision of normal pregnancy, unspecified','متابعة حمل طبيعي','XXI'),
  ('R05','Cough','سعال','XVIII'),
  ('R10.4','Other and unspecified abdominal pain','ألم بطن','XVIII'),
  ('R50.9','Fever, unspecified','حمى','XVIII'),
  ('R51','Headache','صداع','XVIII'),
  ('S93.4','Sprain and strain of ankle','التواء الكاحل','XIX'),
  ('Z00.0','General medical examination','فحص طبي عام','XXI'),
  ('Z23','Encounter for immunization','تطعيم','XXI')
) AS t(code, en, ar, ch);

ALTER TABLE emr_notes ADD COLUMN parent_note_id INT REFERENCES emr_notes(id);
ALTER TABLE emr_notes ADD COLUMN version INT NOT NULL DEFAULT 1;
ALTER TABLE emr_notes ADD COLUMN status VARCHAR(10) NOT NULL DEFAULT 'draft';
ALTER TABLE emr_notes ADD COLUMN signed_at TIMESTAMPTZ;
ALTER TABLE emr_notes ADD COLUMN signed_by INT;
ALTER TABLE emr_notes ADD COLUMN branch_id INT NOT NULL DEFAULT 1;
ALTER TABLE emr_notes ADD COLUMN updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE emr_notes ADD COLUMN icd_codes VARCHAR(10)[] NOT NULL DEFAULT '{}';
ALTER TABLE emr_notes ADD CONSTRAINT emr_notes_status_ck CHECK (status IN ('draft', 'signed'));
ALTER TABLE emr_notes ADD CONSTRAINT emr_notes_visit_fk FOREIGN KEY (visit_id) REFERENCES visits(id) NOT VALID;
-- One main note per visit; addenda hang off it
CREATE UNIQUE INDEX uniq_emr_main_note ON emr_notes(visit_id) WHERE parent_note_id IS NULL;
CREATE INDEX idx_emr_notes_patient ON emr_notes(patient_id, created_at DESC);

ALTER TABLE clinical_orders ADD COLUMN version INT NOT NULL DEFAULT 1;
ALTER TABLE clinical_orders ADD COLUMN cancelled_at TIMESTAMPTZ;
ALTER TABLE clinical_orders ADD COLUMN cancel_reason TEXT;
ALTER TABLE clinical_orders ADD COLUMN completed_at TIMESTAMPTZ;
ALTER TABLE clinical_orders ADD CONSTRAINT clinical_orders_type_ck CHECK (order_type IN ('lab', 'radiology', 'prescription', 'procedure'));
ALTER TABLE clinical_orders ADD CONSTRAINT clinical_orders_status_ck CHECK (status IN ('pending', 'paid', 'in_progress', 'completed', 'cancelled'));
ALTER TABLE clinical_orders ADD CONSTRAINT clinical_orders_priority_ck CHECK (priority IN ('normal', 'urgent', 'stat'));
ALTER TABLE clinical_orders ADD CONSTRAINT clinical_orders_visit_fk FOREIGN KEY (visit_id) REFERENCES visits(id) NOT VALID;
CREATE INDEX idx_clinical_orders_visit ON clinical_orders(visit_id);
CREATE INDEX idx_clinical_orders_queue ON clinical_orders(order_type, status, ordered_at);
