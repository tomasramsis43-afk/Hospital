-- Configurable approvals and break-glass medical access.

CREATE TABLE IF NOT EXISTS approval_workflows (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  code VARCHAR(80) NOT NULL,
  name_ar VARCHAR(180) NOT NULL,
  entity_type VARCHAR(80) NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);

CREATE TABLE IF NOT EXISTS approval_steps (
  id SERIAL PRIMARY KEY,
  workflow_id INT NOT NULL REFERENCES approval_workflows(id) ON DELETE CASCADE,
  step_no INT NOT NULL CHECK (step_no > 0),
  name_ar VARCHAR(180) NOT NULL,
  required_role_code VARCHAR(60),
  required_permission_code VARCHAR(100),
  min_amount NUMERIC(14,2),
  max_amount NUMERIC(14,2),
  is_required BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (workflow_id, step_no)
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id BIGSERIAL PRIMARY KEY,
  workflow_id INT NOT NULL REFERENCES approval_workflows(id),
  entity_type VARCHAR(80) NOT NULL,
  entity_id VARCHAR(80) NOT NULL,
  requested_by INT NOT NULL REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  amount NUMERIC(14,2),
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','returned','cancelled')),
  current_step_no INT NOT NULL DEFAULT 1,
  rejection_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_approval_requests_queue ON approval_requests(branch_id, status, workflow_id, current_step_no);

CREATE TABLE IF NOT EXISTS approval_actions (
  id BIGSERIAL PRIMARY KEY,
  request_id BIGINT NOT NULL REFERENCES approval_requests(id) ON DELETE CASCADE,
  step_no INT NOT NULL,
  actor_id INT NOT NULL REFERENCES users(id),
  action VARCHAR(20) NOT NULL CHECK (action IN ('approve','reject','return','cancel')),
  note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (request_id, step_no, actor_id)
);

CREATE TABLE IF NOT EXISTS break_glass_events (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id),
  patient_id INT NOT NULL REFERENCES patients(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  reason TEXT NOT NULL,
  data_scope VARCHAR(120) NOT NULL DEFAULT 'medical_record',
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ended_at TIMESTAMPTZ,
  reviewed_at TIMESTAMPTZ,
  reviewed_by INT REFERENCES users(id),
  review_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_break_glass_review ON break_glass_events(branch_id, reviewed_at, started_at);
