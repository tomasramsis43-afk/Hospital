-- 0109: same "no user context" rule on every branch-isolated table.
--
-- 0005 and most later migrations let a query that set no app.branch_id (background jobs, start-up,
-- reports and services that read through the pool without a signed-in user) through the policy.
-- Eighteen tables added later (HR, payroll, shifts, clinic schedules, prescriptions, MAR) were given
-- a policy without that clause. While the application connected as a role that bypasses RLS this made
-- no difference. Under a role that does not bypass RLS (see 0108) those queries saw no rows and their
-- inserts failed, for example creating a doctor's employee record when a user is created.
--
-- A second, permissive policy is added rather than rewriting the existing one: permissive policies are
-- combined with OR, so a request that does carry a branch is still held to its own branch exactly as
-- before; only the context-free path changes, and it now matches the other tables.
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'attendance_records', 'clinic_absences', 'clinic_schedules', 'employee_contracts',
    'employee_documents', 'employee_loan_repayments', 'employee_loans', 'employees',
    'hr_overtime_rules', 'leave_requests', 'medication_administrations', 'payroll_adjustments',
    'payroll_lines', 'payroll_runs', 'prescription_dispenses', 'prescription_items',
    'prescriptions', 'shift_assignments', 'work_shifts'
  ] LOOP
    IF to_regclass('public.' || tbl) IS NOT NULL THEN
      EXECUTE format('DROP POLICY IF EXISTS system_context ON %I', tbl);
      EXECUTE format($f$
        CREATE POLICY system_context ON %I AS PERMISSIVE FOR ALL
        USING (NULLIF(current_setting('app.branch_id', true), '') IS NULL)
        WITH CHECK (NULLIF(current_setting('app.branch_id', true), '') IS NULL)$f$, tbl);
    END IF;
  END LOOP;
END $$;
