-- Phase 6: emergency department tickets and triage.

CREATE SEQUENCE IF NOT EXISTS er_ticket_seq START 1;

CREATE TABLE IF NOT EXISTS er_tickets (
  id SERIAL PRIMARY KEY,
  ticket_number VARCHAR(20) NOT NULL UNIQUE,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT REFERENCES visits(id),
  complaint TEXT NOT NULL,
  triage_level SMALLINT,
  status VARCHAR(20) NOT NULL DEFAULT 'waiting',
  vitals JSONB NOT NULL DEFAULT '{}'::jsonb,
  doctor_id INT,
  triaged_by INT,
  triaged_at TIMESTAMPTZ,
  closed_at TIMESTAMPTZ,
  disposition TEXT,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT,
  CONSTRAINT er_status_ck CHECK (status IN ('waiting', 'triaged', 'in_treatment', 'admitted', 'discharged', 'left')),
  CONSTRAINT er_triage_ck CHECK (triage_level IS NULL OR triage_level BETWEEN 1 AND 5)
);
CREATE INDEX IF NOT EXISTS idx_er_tickets_board ON er_tickets(branch_id, status, triage_level, created_at);
CREATE INDEX IF NOT EXISTS idx_er_tickets_patient ON er_tickets(patient_id, created_at DESC);

ALTER TABLE er_tickets ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON er_tickets;
CREATE POLICY tenant_isolation ON er_tickets FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);
