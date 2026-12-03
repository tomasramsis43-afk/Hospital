-- 0002: patient MRN sequence + auth hardening
CREATE SEQUENCE IF NOT EXISTS mrn_seq START 1001;

ALTER TABLE users ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN IF NOT EXISTS failed_logins INT NOT NULL DEFAULT 0;
ALTER TABLE users ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGSERIAL PRIMARY KEY,
  user_id INT,
  action VARCHAR(60) NOT NULL,
  resource_type VARCHAR(40),
  resource_id VARCHAR(40),
  request_id VARCHAR(64),
  branch_id INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_audit_resource ON audit_log(resource_type, resource_id);
