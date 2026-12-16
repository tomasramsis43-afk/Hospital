-- 0130: blood unit issue safety.
--
-- A unit is issued only to a patient whose blood group is recorded, whose group is ABO/Rh compatible
-- with the unit, and who has a compatible cross-match on record for that unit. The cross-match is a
-- row in blood_crossmatches (one per test; the latest one for the unit and patient counts).
--
-- Emergency release (uncrossmatched O-negative, or Rh-positive to an Rh-negative patient when no
-- Rh-negative unit is at hand) goes through blood:override with a reason; the unit keeps the flag and
-- the reason, and the audit log keeps who did it and what was bypassed.
--
-- Additive only: a new table, nullable columns, a column with a default, and two catalog rows.

CREATE TABLE IF NOT EXISTS blood_crossmatches (
  id BIGSERIAL PRIMARY KEY,
  unit_id BIGINT NOT NULL REFERENCES blood_units(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  result VARCHAR(12) NOT NULL CHECK (result IN ('compatible', 'incompatible')),
  notes TEXT,
  tested_by INT REFERENCES users(id),
  tested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_blood_crossmatches_unit_patient ON blood_crossmatches(unit_id, patient_id, tested_at DESC);

ALTER TABLE blood_crossmatches ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON blood_crossmatches;
CREATE POLICY tenant_isolation ON blood_crossmatches FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);

ALTER TABLE blood_units ADD COLUMN IF NOT EXISTS crossmatch_id BIGINT REFERENCES blood_crossmatches(id);
ALTER TABLE blood_units ADD COLUMN IF NOT EXISTS emergency_release BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE blood_units ADD COLUMN IF NOT EXISTS override_reason TEXT;

INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES
  ('blood:crossmatch','blood','crossmatch','تسجيل نتيجة اختبار التوافق (Cross-match) لوحدة دم',true),
  ('blood:override','blood','override','صرف دم طارئ بدون اختبار توافق وتصحيح فصيلة وحدة مسجلة',true)
ON CONFLICT DO NOTHING;
