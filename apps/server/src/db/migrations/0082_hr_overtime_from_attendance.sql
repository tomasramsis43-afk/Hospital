-- Overtime calculated from attendance: the minutes worked beyond the rostered shift, priced by the
-- branch's rules, then approved by HR into the period's variable pay (payroll_adjustments).

CREATE TABLE IF NOT EXISTS hr_overtime_rules (
  branch_id INT PRIMARY KEY REFERENCES branches(id),
  -- Egyptian Labour Law: daytime overtime +35%, night +70%, work on the weekly rest day double.
  day_rate NUMERIC(4,2) NOT NULL DEFAULT 1.35 CHECK (day_rate >= 1 AND day_rate <= 5),
  night_rate NUMERIC(4,2) NOT NULL DEFAULT 1.70 CHECK (night_rate >= 1 AND night_rate <= 5),
  rest_day_rate NUMERIC(4,2) NOT NULL DEFAULT 2.00 CHECK (rest_day_rate >= 1 AND rest_day_rate <= 5),
  night_start TIME NOT NULL DEFAULT '19:00',
  night_end TIME NOT NULL DEFAULT '07:00',
  -- Hourly wage = base salary / monthly hours (30 days x 8 hours).
  monthly_hours NUMERIC(6,2) NOT NULL DEFAULT 240 CHECK (monthly_hours > 0),
  -- Day length when the employee has no roster for the month.
  default_day_hours NUMERIC(4,2) NOT NULL DEFAULT 8 CHECK (default_day_hours > 0 AND default_day_hours <= 24),
  -- Minutes below this on a day are not overtime (late checkout of a few minutes).
  min_minutes INT NOT NULL DEFAULT 30 CHECK (min_minutes >= 0 AND min_minutes <= 240),
  count_early_arrival BOOLEAN NOT NULL DEFAULT false,
  updated_by INT REFERENCES users(id),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Where a variable-pay line came from: typed by HR, or approved from the attendance calculation.
ALTER TABLE payroll_adjustments ADD COLUMN IF NOT EXISTS source VARCHAR(20) NOT NULL DEFAULT 'manual';
ALTER TABLE payroll_adjustments ADD COLUMN IF NOT EXISTS details JSONB;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'payroll_adjustments_source_ck') THEN
    ALTER TABLE payroll_adjustments ADD CONSTRAINT payroll_adjustments_source_ck CHECK (source IN ('manual', 'attendance'));
  END IF;
END $$;
-- At most one live attendance-overtime line per employee and period; recalculating replaces it.
CREATE UNIQUE INDEX IF NOT EXISTS uq_payroll_adjustments_attendance
  ON payroll_adjustments (employee_id, period_year, period_month)
  WHERE source = 'attendance' AND voided_at IS NULL;

ALTER TABLE hr_overtime_rules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON hr_overtime_rules;
CREATE POLICY tenant_isolation ON hr_overtime_rules FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
         OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
         OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int);
