-- 0110: the backup role (hospital_backup, read-only, see docs/BACKUP.md) must read sequences too:
-- pg_dump reads each sequence's current value, and a role without SELECT on it fails the whole backup.
-- Tables are already covered by the role's read_only access. Runs only where the role exists.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hospital_backup') THEN
    GRANT USAGE ON SCHEMA public TO hospital_backup;
    GRANT SELECT ON ALL TABLES IN SCHEMA public TO hospital_backup;
    GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO hospital_backup;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO hospital_backup;
    ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON SEQUENCES TO hospital_backup;
  END IF;
END $$;
