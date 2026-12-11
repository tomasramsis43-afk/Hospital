-- Sign-in sessions an administrator can see and end, and password changes by the user.
CREATE TABLE IF NOT EXISTS user_sessions (
  id UUID PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  branch_id INTEGER NOT NULL DEFAULT 1,
  ip VARCHAR(64),
  user_agent VARCHAR(300),
  mfa BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  ended_at TIMESTAMPTZ,
  ended_by INTEGER REFERENCES users(id),
  end_reason VARCHAR(30)
);
CREATE INDEX IF NOT EXISTS user_sessions_open_idx ON user_sessions (branch_id, last_seen_at DESC) WHERE ended_at IS NULL;
CREATE INDEX IF NOT EXISTS user_sessions_user_idx ON user_sessions (user_id) WHERE ended_at IS NULL;

ALTER TABLE users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS password_changed_at TIMESTAMPTZ,
  -- The last few password hashes, so an old password is not chosen again.
  ADD COLUMN IF NOT EXISTS password_history JSONB NOT NULL DEFAULT '[]'::jsonb;
