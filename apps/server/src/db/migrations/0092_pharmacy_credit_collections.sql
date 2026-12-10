-- Collecting pharmacy credit sales (finding F-PH-03). A credit sale debits receivables (1300) and
-- nothing could ever collect it. A collection is recorded here, posts Dr cash or bank / Cr 1300,
-- and raises the sale's paid_amount. Cash collections belong to the pharmacy drawer shift that
-- took them, so the drawer formulas count them.
CREATE TABLE IF NOT EXISTS pharmacy_sale_payments (
  id BIGSERIAL PRIMARY KEY,
  receipt_number VARCHAR(40) NOT NULL UNIQUE,
  sale_id BIGINT NOT NULL REFERENCES pharmacy_sales(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  method VARCHAR(20) NOT NULL CHECK (method IN ('cash', 'card', 'transfer')),
  shift_id BIGINT REFERENCES shifts(id),
  notes TEXT,
  received_by INT REFERENCES users(id),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (method <> 'cash' OR shift_id IS NOT NULL)
);
CREATE SEQUENCE IF NOT EXISTS pharmacy_sale_payment_seq START 1;
CREATE INDEX IF NOT EXISTS idx_pharmacy_sale_payments_sale ON pharmacy_sale_payments(sale_id);
CREATE INDEX IF NOT EXISTS idx_pharmacy_sale_payments_shift ON pharmacy_sale_payments(shift_id) WHERE shift_id IS NOT NULL;

DO $$ BEGIN
  ALTER TABLE pharmacy_sales ADD CONSTRAINT pharmacy_sales_paid_within_total CHECK (paid_amount <= total) NOT VALID;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE pharmacy_sale_payments ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON pharmacy_sale_payments;
CREATE POLICY tenant_isolation ON pharmacy_sale_payments FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
