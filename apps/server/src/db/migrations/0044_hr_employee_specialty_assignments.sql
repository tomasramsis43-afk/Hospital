-- Normalize physician specialties currently held in HR text fields without rewriting them.
-- Only physician department labels are interpreted as specialties; emergency labels stay unclassified.
WITH raw_labels AS (
  SELECT BTRIM(e.department) AS label
    FROM employees e
   WHERE BTRIM(COALESCE(e.job_title, '')) = 'طبيب'
     AND BTRIM(COALESCE(e.department, '')) <> ''
     AND LOWER(BTRIM(e.department)) NOT IN ('طوارئ', 'الطوارئ', 'الطواريء')
  UNION ALL
  SELECT BTRIM(s.label) AS label
    FROM employees e
    CROSS JOIN LATERAL UNNEST(COALESCE(e.specialties, ARRAY[]::text[])) AS s(label)
   WHERE BTRIM(COALESCE(s.label, '')) <> ''
     AND LOWER(BTRIM(s.label)) NOT IN ('طوارئ', 'الطوارئ', 'الطواريء')
), normalized_labels AS (
  SELECT LOWER(label) AS normalized_label, MIN(label) AS label
    FROM raw_labels
   GROUP BY LOWER(label)
)
INSERT INTO medical_specialties (code, name_ar, name_en, sort_order)
SELECT 'HR_' || UPPER(SUBSTRING(MD5(normalized_label) FROM 1 FOR 40)), n.label, NULL, 1000
  FROM normalized_labels n
 WHERE NOT EXISTS (
   SELECT 1 FROM medical_specialties m WHERE LOWER(BTRIM(m.name_ar)) = n.normalized_label
 )
   AND NOT EXISTS (
   SELECT 1 FROM medical_specialty_aliases a WHERE LOWER(BTRIM(a.alias_text)) = n.normalized_label
 )
ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS employee_specialty_assignments (
  employee_id INT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  specialty_code VARCHAR(50) NOT NULL REFERENCES medical_specialties(code) ON UPDATE CASCADE ON DELETE RESTRICT,
  source_column VARCHAR(20) NOT NULL CHECK (source_column IN ('department', 'specialties')),
  source_value VARCHAR(120) NOT NULL,
  is_primary BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (employee_id, specialty_code, source_column)
);

CREATE INDEX IF NOT EXISTS idx_employee_specialty_assignments_specialty
  ON employee_specialty_assignments(specialty_code, employee_id);

-- Link recognized legacy values through the catalog/alias table. The source fields themselves remain untouched.
WITH specialty_sources AS (
  SELECT e.id AS employee_id, 'department'::VARCHAR(20) AS source_column,
         BTRIM(e.department) AS source_value, true AS is_primary
    FROM employees e
   WHERE BTRIM(COALESCE(e.job_title, '')) = 'طبيب'
     AND BTRIM(COALESCE(e.department, '')) <> ''
     AND LOWER(BTRIM(e.department)) NOT IN ('طوارئ', 'الطوارئ', 'الطواريء')
  UNION ALL
  SELECT e.id AS employee_id, 'specialties'::VARCHAR(20) AS source_column,
         BTRIM(s.label) AS source_value, false AS is_primary
    FROM employees e
    CROSS JOIN LATERAL UNNEST(COALESCE(e.specialties, ARRAY[]::text[])) AS s(label)
   WHERE BTRIM(COALESCE(s.label, '')) <> ''
     AND LOWER(BTRIM(s.label)) NOT IN ('طوارئ', 'الطوارئ', 'الطواريء')
)
INSERT INTO employee_specialty_assignments
  (employee_id, specialty_code, source_column, source_value, is_primary)
SELECT DISTINCT src.employee_id, resolved.code, src.source_column, src.source_value, src.is_primary
  FROM specialty_sources src
  JOIN LATERAL (
    SELECT m.code
      FROM medical_specialties m
     WHERE m.is_active
       AND (LOWER(BTRIM(m.name_ar)) = LOWER(src.source_value)
         OR EXISTS (SELECT 1 FROM medical_specialty_aliases a
                     WHERE a.specialty_code = m.code
                       AND LOWER(BTRIM(a.alias_text)) = LOWER(src.source_value)))
     ORDER BY (LOWER(BTRIM(m.name_ar)) = LOWER(src.source_value)) DESC, m.sort_order, m.code
     LIMIT 1
  ) resolved ON true
ON CONFLICT (employee_id, specialty_code, source_column)
DO UPDATE SET source_value = EXCLUDED.source_value, is_primary = EXCLUDED.is_primary;
