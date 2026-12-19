-- Normal ranges for the lab tests that already exist as services (source: RMC lab-to-lab price list).
-- Only existing lab services get a catalogue entry: none is added, and a service the lab already set up is left untouched.
-- Male/female ranges are stored per sex, so a result is flagged high/low from the patient's sex (and age for PSA).
-- Yes/no tests (negative: true) flag a positive result as abnormal.

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti Cardiolipin IgM","unit":"MPL U/mL","ranges":[{"high":7}]},{"name":"Anti Cardiolipin IgG","unit":"GPL U/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-007' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti Cardiolipin IgM","unit":"MPL U/mL","ranges":[{"high":7}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-008' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti Cardiolipin IgG","unit":"GPL U/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-009' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ACTH AM","unit":"pg/mL","ranges":[{"sex":"male","low":7.2,"high":63.3},{"sex":"female","low":7.2,"high":60}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-011' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ACTH PM","unit":"pg/mL","ranges":[{"high":25}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-012' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ADH","unit":"pg/mL","ranges":[{"sex":"male","high":14},{"sex":"female","high":6.7}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-013' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"AFP","unit":"ng/mL","ranges":[{"high":10.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-014' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Albumin / Creatinine Ratio","unit":"mg Alb/g Creat","ranges":[{"high":30}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-015' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Albumin","unit":"g/dL","ranges":[{"low":3.2,"high":4.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-016' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Alkaline Phosphatase","unit":"U/L","ranges":[{"sex":"male","low":40,"high":130},{"sex":"female","low":35,"high":105}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-017' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"AFP","unit":"ng/mL","ranges":[{"high":10.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-018' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ALT","unit":"U/L","ranges":[{"sex":"male","high":49},{"sex":"female","high":37}]},{"name":"AST","unit":"U/L","ranges":[{"sex":"male","high":40},{"sex":"female","high":36}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-019' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"AMH","unit":"ng/mL","ranges":[{"sex":"female","low":0.9,"high":9.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-020' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Amylase","unit":"U/L","ranges":[{"low":28,"high":100}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-021' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Amylase","unit":"U/L","ranges":[{"low":28,"high":100}]},{"name":"Lipase","unit":"U/L","ranges":[{"low":13,"high":60}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-022' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Amyloid A","unit":"mg/L","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-023' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ANA","unit":"IU/mL","ranges":[{"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-024' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ANA IF","unit":"Titre","ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-025' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Androstenedione","unit":"ng/mL","ranges":[{"low":0.3,"high":3.3}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-026' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti TPO","unit":"U/mL","ranges":[{"high":34}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-028' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti beta 2 glycoprotein IgG","unit":"U/mL","ranges":[{"high":4.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-029' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti beta 2 glycoprotein IgM","unit":"U/mL","ranges":[{"high":4.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-030' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'urine', $j$[{"name":"Bilharzial Ag in urine","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-031' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Bilharzial Ag in serum","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-032' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti CCP","unit":"U/mL","ranges":[{"high":5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-033' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti DNA ds","unit":"IU/mL","ranges":[{"high":20}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-034' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti Phospholipid IgG","unit":"GPL/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-035' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti Phospholipid IgM","unit":"MPL/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-036' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti Thyroglobulin","unit":"IU/mL","ranges":[{"high":115}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-037' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti TPO","unit":"U/mL","ranges":[{"high":34}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-038' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ASOT","unit":"U/mL","ranges":[{"high":200}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-040' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Total Bilirubin","unit":"mg/dL","ranges":[{"low":0.2,"high":1.2}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-042' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Brucella IgM","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-046' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"BUN","unit":"mg/dL","ranges":[{"low":6,"high":20}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-047' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"C3","unit":"mg/dL","ranges":[{"low":90,"high":180}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-048' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"C4","unit":"mg/dL","ranges":[{"low":10,"high":40}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-049' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Calcium Ionized","unit":"mmol/L","ranges":[{"low":1.1,"high":1.4}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-050' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CA 19.9","unit":"U/mL","ranges":[{"high":37}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-051' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Calcium Total","unit":"mg/dL","ranges":[{"low":8.4,"high":10.2}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-052' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CA 15.3","unit":"U/mL","ranges":[{"high":32}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-053' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'stool', $j$[{"name":"Calprotectin","unit":"ug/g","ranges":[{"high":50}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-054' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'stool', $j$[{"name":"Calprotectin","unit":"ug/g","ranges":[{"high":50}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-055' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CK-MB","unit":"U/L","ranges":[{"high":25}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-058' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CEA","unit":"ng/mL","ranges":[{"high":2.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-059' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Cholesterol","unit":"mg/dL","ranges":[{"high":200}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-060' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CK Total","unit":"U/L","ranges":[{"sex":"male","low":52,"high":336},{"sex":"female","low":38,"high":176}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-061' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CK-MB","unit":"U/L","ranges":[{"high":25}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-062' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CK-MB","unit":"U/L","ranges":[{"high":25}]},{"name":"Troponin I","unit":"ng/mL","ranges":[{"high":0.16}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-063' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CMV IgM","unit":"Index","ranges":[{"high":0.7}]},{"name":"CMV IgG","unit":"U/mL","ranges":[{"high":0.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-064' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CMV IgG","unit":"U/mL","ranges":[{"high":0.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-065' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CMV IgM","unit":"Index","ranges":[{"high":0.7}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-066' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Coombs Indirect","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-068' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Coombs Direct","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-069' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Cortisol AM","unit":"ug/dL","ranges":[{"low":4.3,"high":22.4}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-070' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Cortisol PM","unit":"ug/dL","ranges":[{"low":3.09,"high":16.66}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-071' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"C-Peptide Fasting","unit":"ng/mL","ranges":[{"low":1.1,"high":4.4}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-072' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"C-Peptide Fasting","unit":"ng/mL","ranges":[{"low":1.1,"high":4.4}]},{"name":"C-Peptide PP","unit":"ng/mL","ranges":[{"low":1.2,"high":8.6}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-073' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CK Total","unit":"U/L","ranges":[{"sex":"male","low":52,"high":336},{"sex":"female","low":38,"high":176}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-074' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Creatinine","unit":"mg/dL","ranges":[{"sex":"male","low":0.6,"high":1.1},{"sex":"female","low":0.5,"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-075' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Creatinine","unit":"mg/dL","ranges":[{"sex":"male","low":0.6,"high":1.1},{"sex":"female","low":0.5,"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-076' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"CRP","unit":"mg/L","ranges":[{"high":6}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-077' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"D-dimer","unit":"ug/mL","ranges":[{"high":0.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-080' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Estradiol E2","unit":"pg/mL","ranges":[{"sex":"male","high":39.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-084' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"eGFR","unit":"mL/min/1.73m2","ranges":[{"low":90}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-085' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Sodium","unit":"mEq/L","ranges":[{"low":136,"high":145}]},{"name":"Potassium","unit":"mEq/L","ranges":[{"low":3.5,"high":5.1}]},{"name":"Chloride","unit":"mEq/L","ranges":[{"low":98,"high":107}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-086' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ESR","unit":"mm/hr","ranges":[{"high":15}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-087' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Ferritin","unit":"ng/mL","ranges":[{"sex":"male","low":30,"high":400},{"sex":"female","low":13,"high":150}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-090' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Folic Acid","unit":"ng/mL","ranges":[{"low":2.76,"high":20}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-091' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Fructosamine","unit":"umol/L","ranges":[{"high":285}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-092' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"FSH","unit":"mIU/mL","ranges":[{"sex":"male","low":1.4,"high":15.4}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-093' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"FSH","unit":"mIU/mL","ranges":[{"sex":"male","low":1.4,"high":15.4}]},{"name":"LH","unit":"mIU/mL","ranges":[{"sex":"male","low":1.5,"high":9.3}]},{"name":"Prolactin","unit":"ng/mL","ranges":[{"sex":"male","low":2.5,"high":15},{"sex":"female","low":2.5,"high":23.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-094' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Free T3","unit":"pg/mL","ranges":[{"low":2.0,"high":4.4}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-095' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Free T4","unit":"ng/dL","ranges":[{"low":0.8,"high":1.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-096' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"G6PD","unit":"U/g Hb","ranges":[{"low":4.3,"high":13.4}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-097' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"GGT","unit":"U/L","ranges":[{"sex":"male","high":73},{"sex":"female","high":38}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-098' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Globulin","unit":"g/dL","ranges":[{"low":2,"high":3.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-099' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ALT","unit":"U/L","ranges":[{"sex":"male","high":49},{"sex":"female","high":37}]},{"name":"AST","unit":"U/L","ranges":[{"sex":"male","high":40},{"sex":"female","high":36}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-101' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ALT","unit":"U/L","ranges":[{"sex":"male","high":49},{"sex":"female","high":37}]},{"name":"AST","unit":"U/L","ranges":[{"sex":"male","high":40},{"sex":"female","high":36}]},{"name":"Albumin","unit":"g/dL","ranges":[{"low":3.2,"high":4.8}]},{"name":"Total Bilirubin","unit":"mg/dL","ranges":[{"low":0.2,"high":1.2}]},{"name":"Total Protein","unit":"g/dL","ranges":[{"low":6.4,"high":8.3}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-102' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Growth Hormone","unit":"ng/mL","ranges":[{"high":5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-103' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"H. pylori IgG","unit":"U/mL","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-104' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"H. pylori IgG","unit":"U/mL","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-105' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'stool', $j$[{"name":"H. pylori Antigen","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-106' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HAV IgM","unit":"Index","ranges":[{"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-107' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Hemoglobin","unit":"g/dL","ranges":[{"sex":"male","low":13.5,"high":18},{"sex":"female","low":12.5,"high":16}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-108' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Hemoglobin","unit":"g/dL","ranges":[{"sex":"male","low":13.5,"high":18},{"sex":"female","low":12.5,"high":16}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-109' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HbA1c","unit":"%","ranges":[{"low":4.5,"high":5.6}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-110' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HBe Ab","unit":"Index","ranges":[{"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-111' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HBe Ag","unit":"Index","ranges":[{"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-112' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HBs Ab","unit":"IU/L","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-114' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HBs Ag","unit":"Index","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-115' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HBs Ag","unit":"Index","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-116' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Pregnancy Test (HCG)","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-119' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HCV Ab","unit":"Index","ranges":[{"high":0.8}]},{"name":"HBs Ag","unit":"Index","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-121' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HCV Ab","unit":"Index","ranges":[{"high":0.8}]},{"name":"HBs Ag","unit":"Index","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-122' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HCV Ab","unit":"Index","ranges":[{"high":0.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-123' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HDL Cholesterol","unit":"mg/dL","ranges":[{"low":40}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-125' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HIV Ab","unit":"Index","ranges":[{"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-126' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"HOMA-IR","unit":null,"ranges":[{"high":2.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-129' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Homocysteine","unit":"umol/L","ranges":[{"low":5,"high":15}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-130' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Homocysteine","unit":"umol/L","ranges":[{"low":5,"high":15}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-131' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"H. pylori IgG","unit":"U/mL","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-133' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'stool', $j$[{"name":"H. pylori Antigen","unit":"U/mL","ranges":[{"high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-134' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"IgA","unit":"mg/dL","ranges":[{"low":70,"high":400}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-135' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"IgG","unit":"mg/dL","ranges":[{"low":700,"high":1600}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-136' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"IgM","unit":"mg/dL","ranges":[{"low":40,"high":230}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-137' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Iron","unit":"ug/dL","ranges":[{"sex":"male","low":60,"high":158},{"sex":"female","low":37,"high":145}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-139' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Iron","unit":"ug/dL","ranges":[{"sex":"male","low":60,"high":158},{"sex":"female","low":37,"high":145}]},{"name":"Ferritin","unit":"ng/mL","ranges":[{"sex":"male","low":30,"high":400},{"sex":"female","low":13,"high":150}]},{"name":"TIBC","unit":"ug/dL","ranges":[{"low":250,"high":450}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-140' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Potassium","unit":"mEq/L","ranges":[{"low":3.5,"high":5.1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-141' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"LDH","unit":"U/L","ranges":[{"low":80,"high":225}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-143' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"LH","unit":"mIU/mL","ranges":[{"sex":"male","low":1.5,"high":9.3}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-144' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Lipase","unit":"U/L","ranges":[{"low":13,"high":60}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-145' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Cholesterol","unit":"mg/dL","ranges":[{"high":200}]},{"name":"Triglycerides","unit":"mg/dL","ranges":[{"high":150}]},{"name":"HDL Cholesterol","unit":"mg/dL","ranges":[{"low":40}]},{"name":"LDL Cholesterol","unit":"mg/dL","ranges":[{"high":100}]},{"name":"VLDL Cholesterol","unit":"mg/dL","ranges":[{"high":32}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-146' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Lupus Anticoagulant","unit":"sec","ranges":[{"low":25,"high":45}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-147' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Magnesium","unit":"mg/dL","ranges":[{"low":1.6,"high":2.6}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-148' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Sodium","unit":"mEq/L","ranges":[{"low":136,"high":145}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-150' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'stool', $j$[{"name":"Occult Blood in Stool","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-151' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Phosphorus","unit":"mg/dL","ranges":[{"low":2.5,"high":4.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-158' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Phosphorus","unit":"mg/dL","ranges":[{"low":2.5,"high":4.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-159' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Platelet Count","unit":"x10^3/cmm","ranges":[{"low":150,"high":450}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-160' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Prolactin","unit":"ng/mL","ranges":[{"sex":"male","low":2.5,"high":15},{"sex":"female","low":2.5,"high":23.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-161' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Protein C","unit":"%","ranges":[{"low":70,"high":140}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-163' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Protein C","unit":"%","ranges":[{"low":70,"high":140}]},{"name":"Protein S","unit":"%","ranges":[{"low":16,"high":150}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-164' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"PSA Free","unit":"ng/mL","ranges":[{"sex":"male","high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-165' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"PSA Total","unit":"ng/mL","ranges":[{"sex":"male","ageMax":39,"high":2.5},{"sex":"male","ageMin":40,"ageMax":49,"high":3.5},{"sex":"male","ageMin":50,"ageMax":59,"high":4.0},{"sex":"male","ageMin":60,"ageMax":69,"high":4.5},{"sex":"male","ageMin":70,"high":6.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-166' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"PSA Total","unit":"ng/mL","ranges":[{"sex":"male","ageMax":39,"high":2.5},{"sex":"male","ageMin":40,"ageMax":49,"high":3.5},{"sex":"male","ageMin":50,"ageMax":59,"high":4.0},{"sex":"male","ageMin":60,"ageMax":69,"high":4.5},{"sex":"male","ageMin":70,"high":6.5}]},{"name":"PSA Free","unit":"ng/mL","ranges":[{"sex":"male","high":0.9}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-167' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"PTH","unit":"pg/mL","ranges":[{"low":18.5,"high":88}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-169' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"PTT","unit":"sec","ranges":[{"low":25,"high":45}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-170' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'stool', $j$[{"name":"Reducing Sugar in Stool","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-174' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Reticulocyte Count","unit":"%","ranges":[{"low":0.5,"high":2}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-175' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Rheumatoid Factor","unit":"IU/mL","ranges":[{"high":14}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-176' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Rubella IgG","unit":"IU/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-178' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Rubella IgM","unit":"Index","ranges":[{"high":0.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-179' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Rubella IgM","unit":"Index","ranges":[{"high":0.8}]},{"name":"Rubella IgG","unit":"IU/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-180' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Creatinine","unit":"mg/dL","ranges":[{"sex":"male","low":0.6,"high":1.1},{"sex":"female","low":0.5,"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-181' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ALT","unit":"U/L","ranges":[{"sex":"male","high":49},{"sex":"female","high":37}]},{"name":"AST","unit":"U/L","ranges":[{"sex":"male","high":40},{"sex":"female","high":36}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-184' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Total Protein","unit":"g/dL","ranges":[{"low":6.4,"high":8.3}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-189' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"T3 Total","unit":"ng/dL","ranges":[{"low":80,"high":200}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-190' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"T4 Total","unit":"ug/dL","ranges":[{"low":5.1,"high":14.1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-191' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Quantiferon TB Gold","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-192' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Testosterone Total","unit":"ng/mL","ranges":[{"sex":"male","low":2.6,"high":10},{"sex":"female","low":0.15,"high":0.7}]},{"name":"Testosterone Free","unit":"pg/mL","ranges":[{"sex":"male","low":50,"high":210},{"sex":"female","low":1,"high":8.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-193' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Testosterone Free","unit":"pg/mL","ranges":[{"sex":"male","low":50,"high":210},{"sex":"female","low":1,"high":8.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-194' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Testosterone Total","unit":"ng/mL","ranges":[{"sex":"male","low":2.6,"high":10},{"sex":"female","low":0.15,"high":0.7}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-195' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"TIBC","unit":"ug/dL","ranges":[{"low":250,"high":450}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-196' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti tTG IgA","unit":"U/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-197' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti tTG IgG","unit":"U/mL","ranges":[{"high":10}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-198' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Total IgE","unit":"IU/mL","ranges":[{"high":100}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-201' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Total Protein","unit":"g/dL","ranges":[{"low":6.4,"high":8.3}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-202' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Toxoplasma IgG","unit":"IU/mL","ranges":[{"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-203' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Toxoplasma IgM","unit":"Index","ranges":[{"high":0.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-204' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Toxoplasma IgM","unit":"Index","ranges":[{"high":0.8}]},{"name":"Toxoplasma IgG","unit":"IU/mL","ranges":[{"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-205' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Anti TPO","unit":"U/mL","ranges":[{"high":34}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-206' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Triglycerides","unit":"mg/dL","ranges":[{"high":150}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-207' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Troponin I Qualitative","unit":null,"ranges":[{"negative":true}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-208' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Troponin I","unit":"ng/mL","ranges":[{"high":0.16}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-209' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"TSH","unit":"uIU/mL","ranges":[{"low":0.35,"high":5.5}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-210' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"TSH","unit":"uIU/mL","ranges":[{"low":0.35,"high":5.5}]},{"name":"Free T3","unit":"pg/mL","ranges":[{"low":2.0,"high":4.4}]},{"name":"Free T4","unit":"ng/dL","ranges":[{"low":0.8,"high":1.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-211' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"TSH","unit":"uIU/mL","ranges":[{"low":0.35,"high":5.5}]},{"name":"T3 Total","unit":"ng/dL","ranges":[{"low":80,"high":200}]},{"name":"T4 Total","unit":"ug/dL","ranges":[{"low":5.1,"high":14.1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-212' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Blood Urea","unit":"mg/dL","ranges":[{"low":20,"high":50}]},{"name":"Creatinine","unit":"mg/dL","ranges":[{"sex":"male","low":0.6,"high":1.1},{"sex":"female","low":0.5,"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-213' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Blood Urea","unit":"mg/dL","ranges":[{"low":20,"high":50}]},{"name":"Creatinine","unit":"mg/dL","ranges":[{"sex":"male","low":0.6,"high":1.1},{"sex":"female","low":0.5,"high":1}]},{"name":"Uric Acid","unit":"mg/dL","ranges":[{"sex":"male","low":3.7,"high":9.2},{"sex":"female","low":3.1,"high":7.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-214' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Blood Urea","unit":"mg/dL","ranges":[{"low":20,"high":50}]},{"name":"Creatinine","unit":"mg/dL","ranges":[{"sex":"male","low":0.6,"high":1.1},{"sex":"female","low":0.5,"high":1}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-215' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Uric Acid","unit":"mg/dL","ranges":[{"sex":"male","low":3.7,"high":9.2},{"sex":"female","low":3.1,"high":7.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-216' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Vitamin D3","unit":"ng/mL","ranges":[{"low":30,"high":150}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-219' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Vitamin B12","unit":"pg/mL","ranges":[{"low":187,"high":883}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-220' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Zinc","unit":"ug/dL","ranges":[{"low":50,"high":120}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-223' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"ALT","unit":"U/L","ranges":[{"sex":"male","high":49},{"sex":"female","high":37}]},{"name":"AST","unit":"U/L","ranges":[{"sex":"male","high":40},{"sex":"female","high":36}]},{"name":"Albumin","unit":"g/dL","ranges":[{"low":3.2,"high":4.8}]},{"name":"Total Bilirubin","unit":"mg/dL","ranges":[{"low":0.2,"high":1.2}]},{"name":"Total Protein","unit":"g/dL","ranges":[{"low":6.4,"high":8.3}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-225' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;

INSERT INTO lab_tests (name, sample_type, items, active, service_id)
SELECT s.name_ar, 'blood', $j$[{"name":"Blood Urea","unit":"mg/dL","ranges":[{"low":20,"high":50}]},{"name":"Creatinine","unit":"mg/dL","ranges":[{"sex":"male","low":0.6,"high":1.1},{"sex":"female","low":0.5,"high":1}]},{"name":"Uric Acid","unit":"mg/dL","ranges":[{"sex":"male","low":3.7,"high":9.2},{"sex":"female","low":3.1,"high":7.8}]}]$j$::jsonb, true, s.id
  FROM services s
 WHERE s.code = 'SP-LAB-226' AND s.category = 'lab' AND s.is_active
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.service_id = s.id AND t.active)
   AND NOT EXISTS (SELECT 1 FROM lab_tests t WHERE t.name = s.name_ar)
 ORDER BY s.effective_from DESC, s.id DESC LIMIT 1;
