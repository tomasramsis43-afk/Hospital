-- 0113: departments the hospital has contracted for, set by the system owner (not by hospital users).
-- A module with no row is enabled, so an existing installation keeps every screen until the owner
-- turns one off. The catalog of modules lives in modules/licensing/modules.service.js.
CREATE TABLE IF NOT EXISTS hospital_modules (
  code VARCHAR(40) PRIMARY KEY,
  enabled BOOLEAN NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_by VARCHAR(100)
);
