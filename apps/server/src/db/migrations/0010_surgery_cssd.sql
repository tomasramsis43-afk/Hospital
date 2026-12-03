-- Phase 7: operating rooms, surgical safety checklist, sterile tray tracking.

CREATE TABLE operating_rooms (
  id SERIAL PRIMARY KEY,
  code VARCHAR(20) NOT NULL,
  status VARCHAR(20) NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'maintenance')),
  branch_id INT NOT NULL DEFAULT 1,
  UNIQUE (code, branch_id)
);
INSERT INTO operating_rooms (code) VALUES ('OR-1'), ('OR-2'), ('OR-3');

CREATE TABLE surgeries (
  id SERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  room_id INT NOT NULL REFERENCES operating_rooms(id),
  surgeon_id INT NOT NULL REFERENCES users(id),
  procedure_name VARCHAR(200) NOT NULL,
  anesthesia_type VARCHAR(20) NOT NULL DEFAULT 'general'
    CHECK (anesthesia_type IN ('general', 'regional', 'local', 'sedation')),
  scheduled_at TIMESTAMPTZ NOT NULL,
  ends_at TIMESTAMPTZ NOT NULL CHECK (ends_at > scheduled_at),
  status VARCHAR(20) NOT NULL DEFAULT 'scheduled'
    CHECK (status IN ('scheduled', 'in_progress', 'completed', 'cancelled')),
  checklist JSONB NOT NULL DEFAULT '{}'::jsonb,
  cancel_reason TEXT,
  started_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL,
  CONSTRAINT surgery_room_overlap EXCLUDE USING gist
    (room_id WITH =, tstzrange(scheduled_at, ends_at) WITH &&) WHERE (status IN ('scheduled', 'in_progress')),
  CONSTRAINT surgery_surgeon_overlap EXCLUDE USING gist
    (surgeon_id WITH =, tstzrange(scheduled_at, ends_at) WITH &&) WHERE (status IN ('scheduled', 'in_progress'))
);
CREATE INDEX idx_surgeries_day ON surgeries(branch_id, scheduled_at);
CREATE UNIQUE INDEX uq_room_in_progress ON surgeries(room_id) WHERE status = 'in_progress';

CREATE TABLE surgery_team (
  surgery_id INT NOT NULL REFERENCES surgeries(id),
  user_id INT NOT NULL REFERENCES users(id),
  role VARCHAR(20) NOT NULL CHECK (role IN ('surgeon', 'assistant', 'anesthetist', 'nurse')),
  fee NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (fee >= 0),
  PRIMARY KEY (surgery_id, user_id)
);

INSERT INTO settings (key, value, description) VALUES
  ('surgery_fees', '{"surgeon": "0", "assistant": "0", "anesthetist": "0", "nurse": "0"}', 'أجر كل دور في العملية')
ON CONFLICT (key) DO NOTHING;

CREATE TABLE sterile_trays (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL,
  name VARCHAR(150) NOT NULL,
  branch_id INT NOT NULL,
  UNIQUE (code, branch_id)
);

CREATE TABLE sterilization_cycles (
  id SERIAL PRIMARY KEY,
  tray_id INT NOT NULL REFERENCES sterile_trays(id),
  method VARCHAR(10) NOT NULL CHECK (method IN ('steam', 'plasma', 'eto')),
  result VARCHAR(10) NOT NULL CHECK (result IN ('passed', 'failed')),
  cycled_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  operator_id INT
);
CREATE INDEX idx_cycles_tray ON sterilization_cycles(tray_id, id DESC);
CREATE TRIGGER sterilization_cycles_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON sterilization_cycles
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

CREATE TABLE surgery_trays (
  surgery_id INT NOT NULL REFERENCES surgeries(id),
  tray_id INT NOT NULL REFERENCES sterile_trays(id),
  cycle_id INT NOT NULL REFERENCES sterilization_cycles(id),
  PRIMARY KEY (surgery_id, tray_id)
);

DO $$
DECLARE tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['operating_rooms', 'surgeries', 'sterile_trays']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format($f$
      CREATE POLICY tenant_isolation ON %I FOR ALL
      USING (current_setting('app.roles', true) LIKE '%%super_admin%%'
        OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
        OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
      WITH CHECK (current_setting('app.roles', true) LIKE '%%super_admin%%'
        OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
        OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)$f$, tbl);
  END LOOP;
END $$;
