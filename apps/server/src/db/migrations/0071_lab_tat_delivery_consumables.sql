-- Lab: turnaround time per test, secure result links, reagent consumption per test.

ALTER TABLE lab_tests ADD COLUMN IF NOT EXISTS tat_minutes INT CHECK (tat_minutes IS NULL OR tat_minutes > 0);

-- Reagents/consumables drawn from inventory each time a result is entered for the test.
CREATE TABLE IF NOT EXISTS lab_test_consumables (
  id SERIAL PRIMARY KEY,
  test_id INT NOT NULL REFERENCES lab_tests(id) ON DELETE CASCADE,
  inventory_item_id BIGINT NOT NULL REFERENCES inventory_items(id),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  UNIQUE (test_id, inventory_item_id)
);

-- Shareable link for a verified result. Only the hash of the token is stored.
CREATE TABLE IF NOT EXISTS lab_report_links (
  id SERIAL PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  order_id INT NOT NULL REFERENCES clinical_orders(id),
  patient_id INT NOT NULL,
  created_by INT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  branch_id INT
);
CREATE INDEX IF NOT EXISTS idx_lab_report_links_order ON lab_report_links(order_id);

ALTER TABLE lab_report_links ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON lab_report_links;
CREATE POLICY tenant_isolation ON lab_report_links FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL);

-- A result consumes its test's reagents once; the ledger row proves it happened.
ALTER TABLE lab_results ADD COLUMN IF NOT EXISTS consumed_at TIMESTAMPTZ;
