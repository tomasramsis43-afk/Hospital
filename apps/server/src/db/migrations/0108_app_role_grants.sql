-- The application connects as its own role, hospital_app, which owns nothing and cannot bypass row-level
-- security, so the branch policies apply to it. Migrations keep running as the owner (MIGRATION_DATABASE_URL).
-- The role itself is created outside the migrations (Neon console/API, or CREATE ROLE locally); until it exists
-- this file does nothing, so it is safe on every installation.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hospital_app') THEN
    GRANT USAGE ON SCHEMA public TO hospital_app;
    GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hospital_app;
    GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO hospital_app;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO hospital_app;
    -- Tables, sequences and functions created by later migrations get the same rights.
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO hospital_app', current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT USAGE, SELECT, UPDATE ON SEQUENCES TO hospital_app', current_user);
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA public GRANT EXECUTE ON FUNCTIONS TO hospital_app', current_user);
  END IF;
END $$;
