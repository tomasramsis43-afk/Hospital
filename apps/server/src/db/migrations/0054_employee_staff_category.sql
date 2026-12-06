-- Staff category: lets HR group employees (doctors, nursing, technicians, pharmacy, admin, support).
-- Display/grouping only: it does not change any permission (RBAC is untouched).
ALTER TABLE employees ADD COLUMN IF NOT EXISTS staff_category VARCHAR(20) NOT NULL DEFAULT 'other';
ALTER TABLE employees DROP CONSTRAINT IF EXISTS employees_staff_category_check;
ALTER TABLE employees ADD CONSTRAINT employees_staff_category_check
  CHECK (staff_category IN ('doctor','nursing','technician','pharmacy','admin','support','other'));

-- One-time backfill of existing rows from is_doctor and the job title / department text.
-- Rows that match nothing stay 'other' and can be set from the employee edit dialog.
UPDATE employees SET staff_category = CASE
  WHEN is_doctor THEN 'doctor'
  WHEN COALESCE(job_title,'') || ' ' || COALESCE(department,'') ~ '(تمريض|ممرض|ممرضة|تمرض)' THEN 'nursing'
  WHEN COALESCE(job_title,'') || ' ' || COALESCE(department,'') ~ '(صيدل)' THEN 'pharmacy'
  WHEN COALESCE(job_title,'') || ' ' || COALESCE(department,'') ~ '(فني|فنية|تحاليل|أخصائي|اخصائي)' THEN 'technician'
  WHEN COALESCE(job_title,'') || ' ' || COALESCE(department,'') ~ '(إدار|ادار|استقبال|كاشير|خزينة|حسابات|محاسب|موارد بشرية|سكرتير|مدير)' THEN 'admin'
  WHEN COALESCE(job_title,'') || ' ' || COALESCE(department,'') ~ '(أمن|امن|حارس|نظافة|عامل|سائق|مساعد)' THEN 'support'
  ELSE 'other' END
WHERE staff_category = 'other';

-- Keep the doctor category and the is_doctor flag in agreement, including writes from auth.service.
CREATE OR REPLACE FUNCTION employees_sync_staff_category() RETURNS trigger AS $$
BEGIN
  IF NEW.is_doctor THEN
    NEW.staff_category := 'doctor';
  ELSIF NEW.staff_category = 'doctor' THEN
    NEW.staff_category := 'other';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS employees_staff_category_sync ON employees;
CREATE TRIGGER employees_staff_category_sync BEFORE INSERT OR UPDATE ON employees
  FOR EACH ROW EXECUTE FUNCTION employees_sync_staff_category();
CREATE INDEX IF NOT EXISTS idx_employees_staff_category ON employees(branch_id, staff_category) WHERE is_active;
