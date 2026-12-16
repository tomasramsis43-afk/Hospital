-- A patient referred by a doctor or an employee ("من طرف"): the invoice is charged to the referrer
-- instead of the patient. An employee's amount is recovered from the first payroll (as a one-installment
-- advance); a doctor's amount is debited from his account statement.
ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS referral_kind VARCHAR(10) CHECK (referral_kind IN ('doctor', 'employee')),
  ADD COLUMN IF NOT EXISTS referral_employee_id INT REFERENCES employees(id),
  ADD COLUMN IF NOT EXISTS referral_amount NUMERIC(14,2);
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS invoices_referral_chk;
ALTER TABLE invoices ADD CONSTRAINT invoices_referral_chk
  CHECK ((referral_kind IS NULL) = (referral_employee_id IS NULL));
CREATE INDEX IF NOT EXISTS idx_invoices_referral ON invoices (referral_employee_id) WHERE referral_employee_id IS NOT NULL;

ALTER TABLE employee_loans ADD COLUMN IF NOT EXISTS invoice_id INT REFERENCES invoices(id);
