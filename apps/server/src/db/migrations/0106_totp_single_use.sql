-- The last authenticator time step accepted for each user. A code at or before it is refused, so a code
-- seen over a shoulder or captured in transit cannot be used a second time within its 90-second window.
ALTER TABLE users ADD COLUMN IF NOT EXISTS totp_last_step BIGINT;
