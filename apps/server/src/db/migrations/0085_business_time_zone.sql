-- The business day is Cairo time (finding F-TZ-01). The database session used to run in UTC, so
-- CURRENT_DATE, created_at::date and EXTRACT(MONTH FROM created_at) put everything between 00:00
-- and 02:00 (03:00 in summer) Cairo time on the previous day, and on the first of a month in the
-- previous month, which may already be closed.
-- A database-level default reaches every new session, including those behind a connection pooler
-- that would drop a per-connection SET. The pool also sets it on each connection (core/db/pool.js).
DO $$
BEGIN
  EXECUTE format('ALTER DATABASE %I SET timezone = %L', current_database(), 'Africa/Cairo');
EXCEPTION WHEN insufficient_privilege THEN
  RAISE NOTICE 'Not allowed to set the database time zone; the application sets it per connection.';
END $$;
SET timezone = 'Africa/Cairo';
