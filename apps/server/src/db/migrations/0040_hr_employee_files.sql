-- Employee employment contracts and private employee documents.
CREATE TABLE IF NOT EXISTS employee_contracts (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  branch_id INT NOT NULL REFERENCES branches(id),
  contract_number VARCHAR(80) NOT NULL,
  contract_type VARCHAR(60) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE,
  base_salary NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  status VARCHAR(20) NOT NULL DEFAULT 'active'
    CHECK (status IN ('draft', 'active', 'expired', 'terminated')),
  notes TEXT,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_date IS NULL OR end_date >= start_date),
  UNIQUE (branch_id, contract_number)
);
CREATE INDEX IF NOT EXISTS idx_employee_contracts_employee
  ON employee_contracts(branch_id, employee_id, start_date DESC);

CREATE TABLE IF NOT EXISTS employee_documents (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  branch_id INT NOT NULL REFERENCES branches(id),
  document_type VARCHAR(32) NOT NULL
    CHECK (document_type IN ('employment_contract', 'national_id', 'qualification', 'license', 'certificate', 'other')),
  file_name VARCHAR(180) NOT NULL,
  content_type VARCHAR(100) NOT NULL CHECK (content_type IN ('application/pdf', 'image/png', 'image/jpeg')),
  size_bytes INT NOT NULL CHECK (size_bytes BETWEEN 1 AND 5242880),
  description VARCHAR(500),
  content_encrypted TEXT NOT NULL,
  uploaded_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_employee_documents_employee
  ON employee_documents(branch_id, employee_id, created_at DESC);

ALTER TABLE employee_contracts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON employee_contracts;
CREATE POLICY tenant_isolation ON employee_contracts FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int);

ALTER TABLE employee_documents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON employee_documents;
CREATE POLICY tenant_isolation ON employee_documents FOR ALL
  USING (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
  WITH CHECK (current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int);
