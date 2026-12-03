-- 0003: visits + queue on PostgreSQL
CREATE SEQUENCE IF NOT EXISTS visit_seq START 5001;

ALTER TABLE visits ADD COLUMN IF NOT EXISTS queue_number INT;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS called_at TIMESTAMPTZ;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS started_at TIMESTAMPTZ;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS cancel_reason TEXT;
ALTER TABLE visits ADD COLUMN IF NOT EXISTS cancelled_by INT;

ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_status_chk;
ALTER TABLE visits ADD CONSTRAINT visits_status_chk
  CHECK (status IN ('open','in_progress','completed','cancelled'));
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_queue_status_chk;
ALTER TABLE visits ADD CONSTRAINT visits_queue_status_chk
  CHECK (queue_status IN ('waiting','called','in_service','done'));
ALTER TABLE visits DROP CONSTRAINT IF EXISTS visits_type_chk;
ALTER TABLE visits ADD CONSTRAINT visits_type_chk
  CHECK (visit_type IN ('clinic','emergency','followup'));

-- Daily queue number per branch + specialty (Cairo day), incremented atomically
CREATE TABLE IF NOT EXISTS queue_counters (
  branch_id INT NOT NULL,
  specialty VARCHAR(50) NOT NULL,
  day DATE NOT NULL,
  last_number INT NOT NULL DEFAULT 0,
  PRIMARY KEY (branch_id, specialty, day)
);

CREATE INDEX IF NOT EXISTS idx_visits_queue
  ON visits(branch_id, specialty, queue_status, opened_at)
  WHERE status IN ('open','in_progress');
-- at most one active visit per patient and specialty
CREATE UNIQUE INDEX IF NOT EXISTS uq_visits_active_patient_specialty
  ON visits(patient_id, specialty) WHERE status IN ('open','in_progress');
