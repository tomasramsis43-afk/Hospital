-- Hospital-wide doctor share: one percentage for every service a doctor provides, with an optional
-- percentage per department (clinics, emergency, procedures, inpatient …). Lab, radiology and pharmacy
-- never earn an automatic percentage (neither this one nor a doctor's own default percentage).
-- It is the last rule: a line override, the doctor's setting for the service, the doctor's default
-- and the service's own share all come first. Empty (the default) changes nothing.
INSERT INTO settings (key, value, description) VALUES
  ('doctor_share', '{"allPercent": null, "departments": {}}'::jsonb, 'نسبة الطبيب العامة على الخدمات')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION doctor_share_excluded(p_category TEXT) RETURNS BOOLEAN AS $$
  SELECT p_category IN ('lab', 'radiology', 'pharmacy')
$$ LANGUAGE sql IMMUTABLE;

-- The automatic percentage for a department, or NULL when none applies
CREATE OR REPLACE FUNCTION doctor_share_percent(p_category TEXT) RETURNS NUMERIC AS $$
  SELECT CASE WHEN doctor_share_excluded(p_category) THEN NULL
              ELSE COALESCE(NULLIF(s.value -> 'departments' ->> p_category, '')::numeric,
                            NULLIF(s.value ->> 'allPercent', '')::numeric) END
    FROM settings s WHERE s.key = 'doctor_share'
$$ LANGUAGE sql STABLE;
