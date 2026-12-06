-- Itemised payroll deductions (Egypt): absence, employee social insurance, income tax.
-- gross is now the full base pay; net = gross - deductions.
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS absence_deduction NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS insurance_employee NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS insurance_employer NUMERIC(14,2) NOT NULL DEFAULT 0;
ALTER TABLE payroll_lines ADD COLUMN IF NOT EXISTS income_tax NUMERIC(14,2) NOT NULL DEFAULT 0;
