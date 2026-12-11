-- Administrative operations (admin director checklist): maintenance work orders and preventive
-- maintenance, complaints, security, licenses / service contracts / inspections, kitchen, laundry,
-- cleaning / pest control / waste, fleet, utilities, fixed assets, petty cash, department supply
-- issues and inter-department transactions.
-- Every table is per branch; the application (modules/admin-ops) validates values and writes the audit log.

-- ---------- Maintenance: work orders and preventive maintenance ----------
CREATE SEQUENCE IF NOT EXISTS work_order_seq;
CREATE TABLE IF NOT EXISTS pm_plans (
  id BIGSERIAL PRIMARY KEY,
  title VARCHAR(200) NOT NULL,
  category VARCHAR(30) NOT NULL DEFAULT 'other',
  asset_id INT REFERENCES equipment_assets(id) ON DELETE SET NULL,
  location VARCHAR(200),
  frequency_days INT NOT NULL CHECK (frequency_days BETWEEN 1 AND 3660),
  next_due DATE NOT NULL,
  assignee VARCHAR(160),
  checklist TEXT,
  is_active BOOLEAN NOT NULL DEFAULT true,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pm_plans_due ON pm_plans(branch_id, is_active, next_due);

CREATE TABLE IF NOT EXISTS pm_executions (
  id BIGSERIAL PRIMARY KEY,
  plan_id BIGINT NOT NULL REFERENCES pm_plans(id) ON DELETE CASCADE,
  due_date DATE NOT NULL,
  done_on DATE NOT NULL,
  on_time BOOLEAN NOT NULL,
  performed_by_name VARCHAR(160),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pm_exec_plan ON pm_executions(plan_id, due_date);
CREATE INDEX IF NOT EXISTS idx_pm_exec_branch ON pm_executions(branch_id, due_date);

CREATE TABLE IF NOT EXISTS work_orders (
  id BIGSERIAL PRIMARY KEY,
  number VARCHAR(20) NOT NULL,
  title VARCHAR(200) NOT NULL,
  category VARCHAR(30) NOT NULL DEFAULT 'other',
  priority VARCHAR(10) NOT NULL DEFAULT 'normal',
  source VARCHAR(12) NOT NULL DEFAULT 'corrective' CHECK (source IN ('corrective','preventive')),
  location VARCHAR(200),
  department_id INT REFERENCES departments(id),
  asset_id INT REFERENCES equipment_assets(id) ON DELETE SET NULL,
  pm_plan_id BIGINT REFERENCES pm_plans(id) ON DELETE SET NULL,
  description TEXT,
  reporter_name VARCHAR(160),
  status VARCHAR(12) NOT NULL DEFAULT 'open'
    CHECK (status IN ('open','assigned','in_progress','on_hold','completed','closed','cancelled')),
  assignee VARCHAR(160),
  hold_reason VARCHAR(500),
  resolution TEXT,
  cost NUMERIC(14,2) CHECK (cost IS NULL OR cost >= 0),
  cancel_reason VARCHAR(500),
  reported_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  assigned_at TIMESTAMPTZ, started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, closed_at TIMESTAMPTZ, cancelled_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, number)
);
CREATE INDEX IF NOT EXISTS idx_work_orders_status ON work_orders(branch_id, status, reported_at DESC);

-- ---------- Patient / visitor complaints and suggestions ----------
CREATE SEQUENCE IF NOT EXISTS complaint_seq;
CREATE TABLE IF NOT EXISTS complaints (
  id BIGSERIAL PRIMARY KEY,
  number VARCHAR(20) NOT NULL,
  kind VARCHAR(12) NOT NULL DEFAULT 'complaint',
  channel VARCHAR(12) NOT NULL DEFAULT 'in_person',
  party VARCHAR(10) NOT NULL DEFAULT 'patient',
  party_name VARCHAR(160),
  phone VARCHAR(30),
  patient_ref VARCHAR(60),
  department_id INT REFERENCES departments(id),
  category VARCHAR(20) NOT NULL DEFAULT 'other',
  priority VARCHAR(10) NOT NULL DEFAULT 'normal',
  description TEXT NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'new' CHECK (status IN ('new','assigned','resolved','closed')),
  assigned_to VARCHAR(160),
  resolution TEXT,
  satisfaction INT CHECK (satisfaction IS NULL OR satisfaction BETWEEN 1 AND 5),
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  assigned_at TIMESTAMPTZ, resolved_at TIMESTAMPTZ, closed_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, number)
);
CREATE INDEX IF NOT EXISTS idx_complaints_status ON complaints(branch_id, status, received_at DESC);

-- ---------- Security: visitors and security incidents ----------
CREATE TABLE IF NOT EXISTS visitor_log (
  id BIGSERIAL PRIMARY KEY,
  visitor_name VARCHAR(160) NOT NULL,
  phone VARCHAR(30),
  id_ref VARCHAR(40),
  purpose VARCHAR(20) NOT NULL DEFAULT 'patient_visit',
  host VARCHAR(200),
  department_id INT REFERENCES departments(id),
  badge_no VARCHAR(20),
  status VARCHAR(4) NOT NULL DEFAULT 'in' CHECK (status IN ('in','out')),
  check_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  check_out_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_visitor_log_in ON visitor_log(branch_id, status, check_in_at DESC);

CREATE SEQUENCE IF NOT EXISTS security_incident_seq;
CREATE TABLE IF NOT EXISTS security_incidents (
  id BIGSERIAL PRIMARY KEY,
  number VARCHAR(20) NOT NULL,
  type VARCHAR(20) NOT NULL DEFAULT 'other',
  severity VARCHAR(10) NOT NULL DEFAULT 'minor',
  location VARCHAR(200),
  description TEXT NOT NULL,
  action_taken TEXT,
  police_notified BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(14) NOT NULL DEFAULT 'open' CHECK (status IN ('open','investigating','closed')),
  occurred_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  closed_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, number)
);
CREATE INDEX IF NOT EXISTS idx_security_incidents ON security_incidents(branch_id, status, occurred_at DESC);

-- ---------- Compliance: licenses, service contracts, inspections ----------
CREATE TABLE IF NOT EXISTS facility_licenses (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  category VARCHAR(20) NOT NULL DEFAULT 'other',
  authority VARCHAR(200) NOT NULL,
  license_no VARCHAR(80),
  issue_date DATE,
  expiry_date DATE NOT NULL,
  renewal_lead_days INT NOT NULL DEFAULT 60 CHECK (renewal_lead_days BETWEEN 0 AND 730),
  owner VARCHAR(160),
  renewal_status VARCHAR(12) NOT NULL DEFAULT 'none' CHECK (renewal_status IN ('none','in_progress')),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_facility_licenses_expiry ON facility_licenses(branch_id, expiry_date);

CREATE TABLE IF NOT EXISTS service_contracts (
  id BIGSERIAL PRIMARY KEY,
  vendor VARCHAR(200) NOT NULL,
  service VARCHAR(20) NOT NULL DEFAULT 'other',
  contract_no VARCHAR(80),
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  annual_value NUMERIC(14,2) CHECK (annual_value IS NULL OR annual_value >= 0),
  sla_response_hours INT CHECK (sla_response_hours IS NULL OR sla_response_hours >= 0),
  sla_terms TEXT,
  renewal_notice_days INT NOT NULL DEFAULT 60 CHECK (renewal_notice_days BETWEEN 0 AND 730),
  auto_renew BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(12) NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended','terminated')),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (end_date >= start_date)
);
CREATE INDEX IF NOT EXISTS idx_service_contracts_end ON service_contracts(branch_id, status, end_date);

CREATE TABLE IF NOT EXISTS contract_evaluations (
  id BIGSERIAL PRIMARY KEY,
  contract_id BIGINT NOT NULL REFERENCES service_contracts(id) ON DELETE CASCADE,
  period_month DATE NOT NULL,
  score INT NOT NULL CHECK (score BETWEEN 0 AND 100),
  sla_breaches INT NOT NULL DEFAULT 0 CHECK (sla_breaches >= 0),
  penalty NUMERIC(14,2) CHECK (penalty IS NULL OR penalty >= 0),
  notes TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (contract_id, period_month)
);

CREATE TABLE IF NOT EXISTS inspections (
  id BIGSERIAL PRIMARY KEY,
  inspected_on DATE NOT NULL,
  type VARCHAR(20) NOT NULL DEFAULT 'internal',
  authority VARCHAR(200),
  department_id INT REFERENCES departments(id),
  result VARCHAR(12) NOT NULL DEFAULT 'remarks',
  summary TEXT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS inspection_findings (
  id BIGSERIAL PRIMARY KEY,
  inspection_id BIGINT NOT NULL REFERENCES inspections(id) ON DELETE CASCADE,
  finding TEXT NOT NULL,
  severity VARCHAR(10) NOT NULL DEFAULT 'moderate',
  owner VARCHAR(160),
  due_date DATE,
  corrective_action TEXT,
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open','in_progress','closed')),
  closed_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_inspection_findings ON inspection_findings(branch_id, status, due_date);

-- ---------- Kitchen ----------
CREATE TABLE IF NOT EXISTS kitchen_meals (
  id BIGSERIAL PRIMARY KEY,
  served_on DATE NOT NULL,
  meal VARCHAR(10) NOT NULL,
  diet VARCHAR(12) NOT NULL DEFAULT 'regular',
  recipient VARCHAR(12) NOT NULL DEFAULT 'patients',
  department_id INT REFERENCES departments(id),
  meals_count INT NOT NULL CHECK (meals_count >= 0),
  unit_cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  wasted_count INT NOT NULL DEFAULT 0 CHECK (wasted_count >= 0),
  notes VARCHAR(500),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_kitchen_meals ON kitchen_meals(branch_id, served_on);

-- ---------- Laundry and linen ----------
CREATE TABLE IF NOT EXISTS laundry_batches (
  id BIGSERIAL PRIMARY KEY,
  sent_on DATE NOT NULL,
  department_id INT REFERENCES departments(id),
  item VARCHAR(14) NOT NULL,
  sent_qty INT NOT NULL CHECK (sent_qty > 0),
  returned_qty INT CHECK (returned_qty IS NULL OR returned_qty >= 0),
  damaged_qty INT NOT NULL DEFAULT 0 CHECK (damaged_qty >= 0),
  lost_qty INT NOT NULL DEFAULT 0 CHECK (lost_qty >= 0),
  infectious BOOLEAN NOT NULL DEFAULT false,
  status VARCHAR(10) NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','returned')),
  returned_at TIMESTAMPTZ,
  notes VARCHAR(500),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_laundry_batches ON laundry_batches(branch_id, sent_on);

CREATE TABLE IF NOT EXISTS linen_stock (
  id BIGSERIAL PRIMARY KEY,
  item VARCHAR(14) NOT NULL,
  department_id INT REFERENCES departments(id),
  quantity INT NOT NULL CHECK (quantity >= 0),
  par_level INT NOT NULL DEFAULT 0 CHECK (par_level >= 0),
  counted_on DATE NOT NULL,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------- Cleaning, pest control, waste ----------
CREATE TABLE IF NOT EXISTS cleaning_rounds (
  id BIGSERIAL PRIMARY KEY,
  area VARCHAR(200) NOT NULL,
  department_id INT REFERENCES departments(id),
  type VARCHAR(10) NOT NULL DEFAULT 'routine',
  scheduled_at TIMESTAMPTZ NOT NULL,
  cleaner VARCHAR(160),
  status VARCHAR(10) NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','done','missed')),
  done_at TIMESTAMPTZ,
  score INT CHECK (score IS NULL OR score BETWEEN 1 AND 5),
  notes VARCHAR(500),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_cleaning_rounds ON cleaning_rounds(branch_id, scheduled_at);

CREATE TABLE IF NOT EXISTS pest_control_visits (
  id BIGSERIAL PRIMARY KEY,
  visit_on DATE NOT NULL,
  company VARCHAR(200) NOT NULL,
  areas VARCHAR(500),
  pest_type VARCHAR(12) NOT NULL DEFAULT 'general',
  materials VARCHAR(500),
  findings TEXT,
  next_visit DATE,
  cost NUMERIC(14,2) CHECK (cost IS NULL OR cost >= 0),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS waste_records (
  id BIGSERIAL PRIMARY KEY,
  recorded_on DATE NOT NULL,
  waste_type VARCHAR(14) NOT NULL,
  department_id INT REFERENCES departments(id),
  weight_kg NUMERIC(10,2) NOT NULL CHECK (weight_kg >= 0),
  contractor VARCHAR(200),
  manifest_no VARCHAR(60),
  cost NUMERIC(14,2) CHECK (cost IS NULL OR cost >= 0),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_waste_records ON waste_records(branch_id, recorded_on);

-- ---------- Fleet ----------
CREATE TABLE IF NOT EXISTS vehicles (
  id BIGSERIAL PRIMARY KEY,
  plate VARCHAR(30) NOT NULL,
  type VARCHAR(12) NOT NULL DEFAULT 'car',
  model VARCHAR(120),
  model_year INT CHECK (model_year IS NULL OR model_year BETWEEN 1950 AND 2100),
  driver VARCHAR(160),
  odometer INT NOT NULL DEFAULT 0 CHECK (odometer >= 0),
  license_expiry DATE,
  insurance_expiry DATE,
  status VARCHAR(14) NOT NULL DEFAULT 'available' CHECK (status IN ('available','on_trip','maintenance','out_of_service')),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, plate)
);
CREATE TABLE IF NOT EXISTS vehicle_trips (
  id BIGSERIAL PRIMARY KEY,
  vehicle_id BIGINT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  purpose VARCHAR(16) NOT NULL DEFAULT 'other',
  driver VARCHAR(160),
  from_place VARCHAR(200),
  to_place VARCHAR(200),
  start_km INT CHECK (start_km IS NULL OR start_km >= 0),
  end_km INT CHECK (end_km IS NULL OR end_km >= 0),
  status VARCHAR(6) NOT NULL DEFAULT 'open' CHECK (status IN ('open','done')),
  departed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  returned_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_vehicle_trips ON vehicle_trips(branch_id, departed_at DESC);
CREATE TABLE IF NOT EXISTS fuel_logs (
  id BIGSERIAL PRIMARY KEY,
  vehicle_id BIGINT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  filled_on DATE NOT NULL,
  liters NUMERIC(10,2) NOT NULL CHECK (liters > 0),
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  odometer INT CHECK (odometer IS NULL OR odometer >= 0),
  station VARCHAR(160),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS vehicle_maintenance (
  id BIGSERIAL PRIMARY KEY,
  vehicle_id BIGINT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  done_on DATE NOT NULL,
  type VARCHAR(10) NOT NULL DEFAULT 'periodic',
  description VARCHAR(500),
  cost NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (cost >= 0),
  odometer INT CHECK (odometer IS NULL OR odometer >= 0),
  next_due DATE,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS traffic_violations (
  id BIGSERIAL PRIMARY KEY,
  vehicle_id BIGINT NOT NULL REFERENCES vehicles(id) ON DELETE CASCADE,
  violated_on DATE NOT NULL,
  driver VARCHAR(160),
  violation VARCHAR(300) NOT NULL,
  amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  paid BOOLEAN NOT NULL DEFAULT false,
  paid_on DATE,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ---------- Utilities ----------
CREATE TABLE IF NOT EXISTS utility_bills (
  id BIGSERIAL PRIMARY KEY,
  utility VARCHAR(12) NOT NULL,
  meter VARCHAR(60),
  period_month DATE NOT NULL,
  reading NUMERIC(14,2) CHECK (reading IS NULL OR reading >= 0),
  consumption NUMERIC(14,2) NOT NULL CHECK (consumption >= 0),
  amount NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (amount >= 0),
  bill_no VARCHAR(60),
  due_date DATE,
  paid BOOLEAN NOT NULL DEFAULT false,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_utility_bills ON utility_bills(branch_id, utility, COALESCE(meter, ''), period_month);

-- ---------- Fixed assets ----------
CREATE SEQUENCE IF NOT EXISTS fixed_asset_seq;
CREATE TABLE IF NOT EXISTS fixed_assets (
  id BIGSERIAL PRIMARY KEY,
  number VARCHAR(20) NOT NULL,
  name VARCHAR(200) NOT NULL,
  category VARCHAR(30) NOT NULL DEFAULT 'other',
  department_id INT REFERENCES departments(id),
  location VARCHAR(200),
  serial_no VARCHAR(80),
  supplier VARCHAR(200),
  acquired_on DATE NOT NULL,
  cost NUMERIC(14,2) NOT NULL CHECK (cost >= 0),
  salvage_value NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (salvage_value >= 0),
  useful_life_months INT NOT NULL CHECK (useful_life_months BETWEEN 1 AND 1200),
  custodian_id INT REFERENCES employees(id),
  equipment_id INT REFERENCES equipment_assets(id) ON DELETE SET NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'in_service' CHECK (status IN ('in_service','disposed')),
  acquisition_journal_id BIGINT,
  disposed_on DATE,
  disposal_method VARCHAR(10),
  disposal_value NUMERIC(14,2),
  disposal_journal_id BIGINT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (salvage_value <= cost),
  UNIQUE (branch_id, number)
);
CREATE TABLE IF NOT EXISTS asset_custody_moves (
  id BIGSERIAL PRIMARY KEY,
  asset_id BIGINT NOT NULL REFERENCES fixed_assets(id) ON DELETE CASCADE,
  from_employee_id INT REFERENCES employees(id),
  to_employee_id INT REFERENCES employees(id),
  from_department_id INT REFERENCES departments(id),
  to_department_id INT REFERENCES departments(id),
  note VARCHAR(500),
  moved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  moved_by INT REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS asset_depreciation (
  id BIGSERIAL PRIMARY KEY,
  asset_id BIGINT NOT NULL REFERENCES fixed_assets(id) ON DELETE CASCADE,
  period_month DATE NOT NULL,
  amount NUMERIC(14,2) NOT NULL CHECK (amount >= 0),
  journal_id BIGINT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (asset_id, period_month)
);

INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, parent_code, is_postable, active) VALUES
  ('1600', 'الأصول الثابتة', 'Fixed assets', 'asset', '1000', true, true),
  ('1690', 'مجمع إهلاك الأصول الثابتة', 'Accumulated depreciation', 'asset', '1000', true, true),
  ('4320', 'أرباح بيع أصول ثابتة', 'Gain on disposal of fixed assets', 'revenue', '4000', true, true),
  ('5410', 'خسائر استبعاد أصول ثابتة', 'Loss on disposal of fixed assets', 'expense', '5000', true, true)
ON CONFLICT (code) DO NOTHING;

-- ---------- Petty cash ----------
CREATE TABLE IF NOT EXISTS petty_cash_funds (
  id BIGSERIAL PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  department_id INT REFERENCES departments(id),
  custodian_id INT NOT NULL REFERENCES employees(id),
  limit_amount NUMERIC(14,2) NOT NULL CHECK (limit_amount > 0),
  status VARCHAR(8) NOT NULL DEFAULT 'active' CHECK (status IN ('active','closed')),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS petty_cash_entries (
  id BIGSERIAL PRIMARY KEY,
  fund_id BIGINT NOT NULL REFERENCES petty_cash_funds(id) ON DELETE CASCADE,
  kind VARCHAR(8) NOT NULL CHECK (kind IN ('issue','expense','return')),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  entry_on DATE NOT NULL DEFAULT CURRENT_DATE,
  description VARCHAR(300),
  receipt_no VARCHAR(60),
  expense_account VARCHAR(20) REFERENCES chart_of_accounts(code),
  cash_account VARCHAR(20) REFERENCES chart_of_accounts(code),
  settled BOOLEAN NOT NULL DEFAULT false,
  settled_at TIMESTAMPTZ,
  settled_by INT REFERENCES users(id),
  journal_id BIGINT,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_petty_cash_entries ON petty_cash_entries(fund_id, kind, settled);

-- ---------- Department supply issues (stores → departments) ----------
CREATE TABLE IF NOT EXISTS department_supply_issues (
  id BIGSERIAL PRIMARY KEY,
  department_id INT NOT NULL REFERENCES departments(id),
  item_id BIGINT NOT NULL REFERENCES inventory_items(id),
  quantity NUMERIC(14,3) NOT NULL CHECK (quantity > 0),
  value NUMERIC(14,2) NOT NULL DEFAULT 0,
  movement_id BIGINT,
  issued_on DATE NOT NULL DEFAULT CURRENT_DATE,
  note VARCHAR(300),
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_dept_supply_issues ON department_supply_issues(branch_id, issued_on);

-- ---------- Inter-department transactions ----------
CREATE SEQUENCE IF NOT EXISTS dept_transaction_seq;
CREATE TABLE IF NOT EXISTS dept_transactions (
  id BIGSERIAL PRIMARY KEY,
  number VARCHAR(20) NOT NULL,
  subject VARCHAR(300) NOT NULL,
  type VARCHAR(12) NOT NULL DEFAULT 'memo',
  priority VARCHAR(10) NOT NULL DEFAULT 'normal',
  details TEXT,
  from_department_id INT NOT NULL REFERENCES departments(id),
  current_department_id INT NOT NULL REFERENCES departments(id),
  due_date DATE,
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('open','completed','cancelled')),
  outcome TEXT,
  opened_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, number)
);
CREATE INDEX IF NOT EXISTS idx_dept_transactions ON dept_transactions(branch_id, status, opened_at DESC);
CREATE TABLE IF NOT EXISTS dept_transaction_moves (
  id BIGSERIAL PRIMARY KEY,
  transaction_id BIGINT NOT NULL REFERENCES dept_transactions(id) ON DELETE CASCADE,
  from_department_id INT REFERENCES departments(id),
  to_department_id INT REFERENCES departments(id),
  action VARCHAR(12) NOT NULL,
  note VARCHAR(500),
  moved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  moved_by INT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_dept_transaction_moves ON dept_transaction_moves(transaction_id, moved_at);

-- ---------- Permissions ----------
INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive) VALUES
  ('admin_ops:read', 'admin_ops', 'read', 'عرض العمليات الإدارية وتقاريرها', false),
  ('workorder:create', 'workorder', 'create', 'الإبلاغ عن عطل', false),
  ('workorder:manage', 'workorder', 'manage', 'إدارة أوامر الشغل والصيانة الوقائية', false),
  ('complaint:create', 'complaint', 'create', 'تسجيل شكوى أو مقترح', false),
  ('complaint:manage', 'complaint', 'manage', 'متابعة الشكاوى وحلها', false),
  ('security:manage', 'security', 'manage', 'سجل الزوار والبلاغات الأمنية', false),
  ('compliance:manage', 'compliance', 'manage', 'التراخيص والعقود والتفتيش', false),
  ('hotel:manage', 'hotel', 'manage', 'المطبخ والمغسلة والنظافة والنفايات', false),
  ('fleet:manage', 'fleet', 'manage', 'السيارات والإسعاف', false),
  ('utility:manage', 'utility', 'manage', 'استهلاك المرافق', false),
  ('asset:manage', 'asset', 'manage', 'سجل الأصول الثابتة والعهد', false),
  ('asset:dispose', 'asset', 'dispose', 'استبعاد وتكهين الأصول الثابتة', true),
  ('pettycash:use', 'pettycash', 'use', 'تسجيل مصروفات العهدة النثرية', false),
  ('pettycash:manage', 'pettycash', 'manage', 'صرف وتسوية العهد النثرية', true),
  ('supply:issue', 'supply', 'issue', 'صرف مستلزمات للأقسام', false),
  ('transaction:create', 'transaction', 'create', 'إنشاء وتحويل المعاملات بين الأقسام', false)
ON CONFLICT (code) DO NOTHING;
