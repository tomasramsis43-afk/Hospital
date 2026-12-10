-- Pharmacy drawer: the pharmacist opens a shift on a separate drawer. Its handover
-- chain is independent of the treasury drawer, and its cash sales count in it.
ALTER TABLE shifts ADD COLUMN IF NOT EXISTS drawer VARCHAR(20) NOT NULL DEFAULT 'treasury';
ALTER TABLE shifts DROP CONSTRAINT IF EXISTS shifts_drawer_ck;
ALTER TABLE shifts ADD CONSTRAINT shifts_drawer_ck CHECK (drawer IN ('treasury', 'pharmacy'));
CREATE INDEX IF NOT EXISTS idx_shifts_branch_drawer ON shifts(branch_id, drawer, status);

-- Cash sale: the drawer it went into. Cash void: the drawer the money came back out of.
ALTER TABLE pharmacy_sales ADD COLUMN IF NOT EXISTS shift_id INT REFERENCES shifts(id);
ALTER TABLE pharmacy_sales ADD COLUMN IF NOT EXISTS void_shift_id INT REFERENCES shifts(id);
CREATE INDEX IF NOT EXISTS idx_pharmacy_sales_shift ON pharmacy_sales(shift_id) WHERE shift_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pharmacy_sales_void_shift ON pharmacy_sales(void_shift_id) WHERE void_shift_id IS NOT NULL;
