-- Employees who are not covered by social insurance (e.g. some contractors).
-- Payroll skips employee/employer insurance for them; income tax is still computed.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS is_insured BOOLEAN NOT NULL DEFAULT true;
