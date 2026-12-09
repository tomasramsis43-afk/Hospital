-- Unified supplier and procurement module.
-- Keeps the legacy pharmacy supplier tables intact for a safe migration window.
CREATE TABLE IF NOT EXISTS suppliers (
  id BIGSERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL,
  trade_name VARCHAR(200) NOT NULL,
  legal_name VARCHAR(200),
  name_en VARCHAR(200),
  supplier_type VARCHAR(30) NOT NULL DEFAULT 'company' CHECK (supplier_type IN ('individual','company','government','service_provider','manufacturer','distributor')),
  status VARCHAR(30) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_review','pending_approval','active','suspended','expired','rejected','blocked')),
  tax_id VARCHAR(60),
  commercial_register VARCHAR(80),
  tax_registration_type VARCHAR(40),
  default_vat_rate NUMERIC(5,2) NOT NULL DEFAULT 14 CHECK (default_vat_rate BETWEEN 0 AND 100),
  phone VARCHAR(40), email VARCHAR(200), website VARCHAR(240),
  notes TEXT, rejection_reason TEXT, suspension_reason TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id), updated_by INT REFERENCES users(id),
  approved_by INT REFERENCES users(id), approved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);
CREATE INDEX IF NOT EXISTS idx_suppliers_branch_status ON suppliers(branch_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_suppliers_search ON suppliers(branch_id, trade_name, legal_name, code);

CREATE TABLE IF NOT EXISTS supplier_categories (
  id BIGSERIAL PRIMARY KEY, code VARCHAR(40) NOT NULL UNIQUE, name_ar VARCHAR(160) NOT NULL, name_en VARCHAR(160), is_active BOOLEAN NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS supplier_category_links (
  supplier_id BIGINT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  category_id BIGINT NOT NULL REFERENCES supplier_categories(id), PRIMARY KEY (supplier_id, category_id)
);
CREATE TABLE IF NOT EXISTS supplier_contacts (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  name VARCHAR(160) NOT NULL, job_title VARCHAR(120), phone VARCHAR(40), email VARCHAR(200), is_primary BOOLEAN NOT NULL DEFAULT false, notes TEXT
);
CREATE TABLE IF NOT EXISTS supplier_addresses (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  address_type VARCHAR(20) NOT NULL DEFAULT 'legal' CHECK (address_type IN ('legal','warehouse','factory','shipping','other')),
  address TEXT NOT NULL, city VARCHAR(100), governorate VARCHAR(100), country VARCHAR(100) DEFAULT 'Egypt', is_primary BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS supplier_documents (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  document_type VARCHAR(60) NOT NULL, document_number VARCHAR(120), issued_at DATE, expires_at DATE,
  file_url TEXT, verification_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (verification_status IN ('pending','verified','rejected','expired')),
  verified_by INT REFERENCES users(id), verified_at TIMESTAMPTZ, notes TEXT, created_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_supplier_docs_expiry ON supplier_documents(expires_at, verification_status);
CREATE TABLE IF NOT EXISTS supplier_bank_accounts (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  bank_name VARCHAR(160) NOT NULL, account_name VARCHAR(200) NOT NULL, account_number VARCHAR(120), iban VARCHAR(120), swift VARCHAR(40), currency VARCHAR(10) NOT NULL DEFAULT 'EGP',
  status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','disabled')),
  approved_by INT REFERENCES users(id), approved_at TIMESTAMPTZ, created_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS supplier_status_history (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id) ON DELETE CASCADE,
  from_status VARCHAR(30), to_status VARCHAR(30) NOT NULL, reason TEXT, changed_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS purchase_requests (
  id BIGSERIAL PRIMARY KEY, request_number VARCHAR(40) NOT NULL UNIQUE, branch_id INT NOT NULL REFERENCES branches(id), department_id INT REFERENCES departments(id), requested_by INT REFERENCES users(id), priority VARCHAR(20) NOT NULL DEFAULT 'normal' CHECK (priority IN ('low','normal','high','urgent')), required_by DATE, reason TEXT, status VARCHAR(25) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','pending_approval','approved','rejected','returned','converted','cancelled')), approval_request_id BIGINT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS purchase_request_items (
  id BIGSERIAL PRIMARY KEY, request_id BIGINT NOT NULL REFERENCES purchase_requests(id) ON DELETE CASCADE, item_id BIGINT REFERENCES inventory_items(id), description VARCHAR(300) NOT NULL, quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0), unit VARCHAR(30) NOT NULL DEFAULT 'piece', suggested_supplier_id BIGINT REFERENCES suppliers(id), estimated_unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0, notes TEXT
);
CREATE SEQUENCE IF NOT EXISTS purchase_request_seq START 50001;

CREATE TABLE IF NOT EXISTS purchase_orders (
  id BIGSERIAL PRIMARY KEY, order_number VARCHAR(40) NOT NULL UNIQUE, supplier_id BIGINT NOT NULL REFERENCES suppliers(id), request_id BIGINT REFERENCES purchase_requests(id), branch_id INT NOT NULL REFERENCES branches(id), warehouse_id BIGINT, status VARCHAR(25) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_approval','approved','sent','confirmed','partially_received','completed','closed','cancelled')), expected_delivery DATE, currency VARCHAR(10) NOT NULL DEFAULT 'EGP', payment_terms VARCHAR(200), notes TEXT, subtotal NUMERIC(14,2) NOT NULL DEFAULT 0, discount NUMERIC(14,2) NOT NULL DEFAULT 0, vat_amount NUMERIC(14,2) NOT NULL DEFAULT 0, total NUMERIC(14,2) NOT NULL DEFAULT 0, created_by INT REFERENCES users(id), approved_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS purchase_order_items (
  id BIGSERIAL PRIMARY KEY, order_id BIGINT NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE, item_id BIGINT REFERENCES inventory_items(id), description VARCHAR(300) NOT NULL, quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0), received_quantity NUMERIC(14,3) NOT NULL DEFAULT 0, unit VARCHAR(30) NOT NULL DEFAULT 'piece', unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0, vat_rate NUMERIC(5,2) NOT NULL DEFAULT 14, line_total NUMERIC(14,2) NOT NULL DEFAULT 0
);
CREATE SEQUENCE IF NOT EXISTS purchase_order_seq START 60001;

CREATE TABLE IF NOT EXISTS goods_receipts (
  id BIGSERIAL PRIMARY KEY, receipt_number VARCHAR(40) NOT NULL UNIQUE, order_id BIGINT NOT NULL REFERENCES purchase_orders(id), supplier_id BIGINT NOT NULL REFERENCES suppliers(id), branch_id INT NOT NULL REFERENCES branches(id), status VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_inspection','accepted','partially_accepted','rejected','cancelled')), received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), received_by INT REFERENCES users(id), notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS goods_receipt_items (
  id BIGSERIAL PRIMARY KEY, receipt_id BIGINT NOT NULL REFERENCES goods_receipts(id) ON DELETE CASCADE, order_item_id BIGINT NOT NULL REFERENCES purchase_order_items(id), item_id BIGINT REFERENCES inventory_items(id), received_quantity NUMERIC(14,3) NOT NULL CHECK (received_quantity > 0), accepted_quantity NUMERIC(14,3) NOT NULL DEFAULT 0, rejected_quantity NUMERIC(14,3) NOT NULL DEFAULT 0, lot_number VARCHAR(100), expiry_date DATE, serial_number VARCHAR(120), inspection_status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (inspection_status IN ('pending','accepted','rejected','quarantine')), rejection_reason TEXT
);
CREATE SEQUENCE IF NOT EXISTS goods_receipt_seq START 70001;

CREATE TABLE IF NOT EXISTS supplier_invoices (
  id BIGSERIAL PRIMARY KEY, invoice_number VARCHAR(80) NOT NULL, supplier_id BIGINT NOT NULL REFERENCES suppliers(id), order_id BIGINT REFERENCES purchase_orders(id), receipt_id BIGINT REFERENCES goods_receipts(id), branch_id INT NOT NULL REFERENCES branches(id), invoice_date DATE NOT NULL DEFAULT CURRENT_DATE, due_date DATE, status VARCHAR(25) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','pending_match','matched','exception','approved','partially_paid','paid','voided')), subtotal NUMERIC(14,2) NOT NULL DEFAULT 0, discount NUMERIC(14,2) NOT NULL DEFAULT 0, vat_amount NUMERIC(14,2) NOT NULL DEFAULT 0, total NUMERIC(14,2) NOT NULL DEFAULT 0, paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0, notes TEXT, created_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), UNIQUE (supplier_id, invoice_number)
);
CREATE TABLE IF NOT EXISTS supplier_invoice_items (
  id BIGSERIAL PRIMARY KEY, invoice_id BIGINT NOT NULL REFERENCES supplier_invoices(id) ON DELETE CASCADE, item_id BIGINT REFERENCES inventory_items(id), description VARCHAR(300) NOT NULL, quantity NUMERIC(14,3) NOT NULL, unit_cost NUMERIC(14,2) NOT NULL, vat_rate NUMERIC(5,2) NOT NULL DEFAULT 14, line_total NUMERIC(14,2) NOT NULL
);
CREATE TABLE IF NOT EXISTS supplier_payment_requests (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id), invoice_id BIGINT REFERENCES supplier_invoices(id), branch_id INT NOT NULL REFERENCES branches(id), amount NUMERIC(14,2) NOT NULL CHECK (amount > 0), payment_method VARCHAR(20) NOT NULL DEFAULT 'transfer' CHECK (payment_method IN ('cash','card','transfer','cheque')), status VARCHAR(20) NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','paid','rejected','cancelled')), requested_by INT REFERENCES users(id), approved_by INT REFERENCES users(id), paid_by INT REFERENCES users(id), paid_at TIMESTAMPTZ, notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS supplier_evaluations (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id), order_id BIGINT REFERENCES purchase_orders(id), branch_id INT NOT NULL REFERENCES branches(id), quality_score NUMERIC(5,2), delivery_score NUMERIC(5,2), quantity_score NUMERIC(5,2), invoice_score NUMERIC(5,2), response_score NUMERIC(5,2), total_score NUMERIC(5,2) NOT NULL, comments TEXT, evaluated_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS supplier_complaints (
  id BIGSERIAL PRIMARY KEY, supplier_id BIGINT NOT NULL REFERENCES suppliers(id), order_id BIGINT REFERENCES purchase_orders(id), receipt_id BIGINT REFERENCES goods_receipts(id), branch_id INT NOT NULL REFERENCES branches(id), severity VARCHAR(20) NOT NULL DEFAULT 'medium' CHECK (severity IN ('low','medium','high','critical')), kind VARCHAR(50) NOT NULL, description TEXT NOT NULL, status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open','under_review','resolved','closed')), due_date DATE, resolution TEXT, created_by INT REFERENCES users(id), resolved_by INT REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO supplier_categories(code,name_ar,name_en) VALUES
('PHARMACY','أدوية','Pharmacy'),('MEDICAL_SUPPLIES','مستلزمات طبية','Medical supplies'),('LAB','معمل وكيماويات','Laboratory'),('EQUIPMENT','أجهزة ومعدات','Equipment'),('MAINTENANCE','صيانة','Maintenance'),('CLEANING','نظافة ومكافحة عدوى','Cleaning'),('GENERAL','خدمات ومستلزمات عامة','General services')
ON CONFLICT (code) DO NOTHING;

INSERT INTO permission_catalog(code,resource,action,name_ar,is_sensitive) VALUES
('supplier:read','supplier','read','عرض الموردين',false),('supplier:create','supplier','create','إنشاء مورد',true),('supplier:update','supplier','update','تعديل الموردين',true),('supplier:approve','supplier','approve','اعتماد الموردين',true),('supplier:manage_documents','supplier','manage_documents','إدارة مستندات الموردين',true),('supplier:manage_bank','supplier','manage_bank','إدارة حسابات الموردين البنكية',true),('supplier:suspend','supplier','suspend','إيقاف الموردين',true),('supplier:evaluate','supplier','evaluate','تقييم الموردين',false),('procurement:request','procurement','request','إنشاء طلب شراء',true),('procurement:approve','procurement','approve','اعتماد المشتريات',true),('procurement:order','procurement','order','إدارة أوامر الشراء',true),('procurement:receive','procurement','receive','استلام المشتريات',true),('procurement:inspect','procurement','inspect','فحص المشتريات',true),('procurement:return','procurement','return','مرتجعات الموردين',true),('supplier_invoice:read','supplier_invoice','read','عرض فواتير الموردين',false),('supplier_invoice:approve','supplier_invoice','approve','اعتماد فواتير الموردين',true),('supplier_payment:request','supplier_payment','request','طلب دفع مورد',true),('supplier_payment:approve','supplier_payment','approve','اعتماد دفع مورد',true),('supplier_report:read','supplier_report','read','تقارير الموردين',false)
ON CONFLICT (code) DO NOTHING;

DO $$
DECLARE b INT; old RECORD; new_id BIGINT;
BEGIN
  FOR old IN SELECT * FROM pharmacy_suppliers LOOP
    SELECT id INTO new_id FROM suppliers WHERE branch_id=old.branch_id AND code=old.code;
    IF new_id IS NULL THEN
      INSERT INTO suppliers(code,trade_name,legal_name,tax_id,phone,status,branch_id,created_at) VALUES(old.code,old.name,old.name,old.tax_id,old.phone,CASE WHEN old.active THEN 'active' ELSE 'suspended' END,old.branch_id,old.created_at) RETURNING id INTO new_id;
    END IF;
  END LOOP;
END $$;

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON suppliers;
CREATE POLICY tenant_isolation ON suppliers FOR ALL USING (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL) WITH CHECK (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL);
ALTER TABLE purchase_requests ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON purchase_requests;
CREATE POLICY tenant_isolation ON purchase_requests FOR ALL USING (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL) WITH CHECK (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL);
ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON purchase_orders;
CREATE POLICY tenant_isolation ON purchase_orders FOR ALL USING (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL) WITH CHECK (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL);
