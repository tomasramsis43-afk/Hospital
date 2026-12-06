-- Outpatient clinic schedules: a weekly template per doctor, plus a one-day absence record
-- that can name the doctor covering that day. No approval flow: whoever holds
-- schedule:override assigns the cover directly. Nothing is deleted; rows are deactivated.

CREATE TABLE IF NOT EXISTS clinic_schedules (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  doctor_id INT NOT NULL REFERENCES users(id),
  specialty VARCHAR(50) NOT NULL,
  clinic_name VARCHAR(120),
  room VARCHAR(40),
  weekday SMALLINT NOT NULL CHECK (weekday BETWEEN 1 AND 7),   -- ISO: 1 = Monday ... 7 = Sunday
  start_time TIME NOT NULL,
  end_time TIME NOT NULL,
  slot_minutes SMALLINT NOT NULL DEFAULT 15 CHECK (slot_minutes BETWEEN 5 AND 240),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_time > start_time)
);
-- A doctor works in one clinic per day: at most one active schedule per doctor and weekday
CREATE UNIQUE INDEX IF NOT EXISTS uq_clinic_schedule_doctor_day
  ON clinic_schedules(doctor_id, weekday) WHERE is_active;
CREATE INDEX IF NOT EXISTS idx_clinic_schedules_day ON clinic_schedules(branch_id, weekday) WHERE is_active;

CREATE TABLE IF NOT EXISTS clinic_absences (
  id BIGSERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  schedule_id INT NOT NULL REFERENCES clinic_schedules(id),
  absence_date DATE NOT NULL,                                   -- Cairo calendar day
  reason VARCHAR(300),
  covering_doctor_id INT REFERENCES users(id),                  -- NULL = absent, no cover yet
  status VARCHAR(12) NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'restored')),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_clinic_absence_day
  ON clinic_absences(schedule_id, absence_date) WHERE status = 'active';
-- A doctor can cover only one clinic on a given day
CREATE UNIQUE INDEX IF NOT EXISTS uq_clinic_cover_day
  ON clinic_absences(covering_doctor_id, absence_date) WHERE status = 'active' AND covering_doctor_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_clinic_absences_day ON clinic_absences(branch_id, absence_date) WHERE status = 'active';

ALTER TABLE clinic_schedules ENABLE ROW LEVEL SECURITY;
ALTER TABLE clinic_absences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON clinic_schedules;
CREATE POLICY tenant_isolation ON clinic_schedules FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  );
DROP POLICY IF EXISTS tenant_isolation ON clinic_absences;
CREATE POLICY tenant_isolation ON clinic_absences FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  );

INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES
  ('schedule:manage','schedule','manage','إدارة جداول العيادات الخارجية',true),
  ('schedule:override','schedule','override','تسجيل غياب دكتور وتحديد البديل ليوم محدد',true)
ON CONFLICT DO NOTHING;

-- Remember whose patient an appointment was before a cover doctor took the day,
-- so restoring the original doctor moves back exactly those appointments.
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS covered_from_doctor_id INT REFERENCES users(id);
