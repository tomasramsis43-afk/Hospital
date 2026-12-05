-- Organization, dynamic RBAC assignments and temporary permissions.
-- Additive migration: keeps the legacy users.roles array for compatibility.

CREATE TABLE IF NOT EXISTS departments (
  id SERIAL PRIMARY KEY,
  branch_id INT NOT NULL REFERENCES branches(id),
  parent_id INT REFERENCES departments(id),
  code VARCHAR(40) NOT NULL,
  name_ar VARCHAR(160) NOT NULL,
  name_en VARCHAR(160),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (branch_id, code)
);
CREATE INDEX IF NOT EXISTS idx_departments_parent ON departments(parent_id);
CREATE INDEX IF NOT EXISTS idx_departments_active ON departments(branch_id, is_active);

CREATE TABLE IF NOT EXISTS job_titles (
  id SERIAL PRIMARY KEY,
  code VARCHAR(60) NOT NULL UNIQUE,
  name_ar VARCHAR(160) NOT NULL,
  name_en VARCHAR(160),
  category VARCHAR(40) NOT NULL DEFAULT 'general',
  is_clinical BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS role_catalog (
  id SERIAL PRIMARY KEY,
  code VARCHAR(60) NOT NULL UNIQUE,
  name_ar VARCHAR(160) NOT NULL,
  name_en VARCHAR(160),
  description TEXT,
  is_system BOOLEAN NOT NULL DEFAULT false,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS permission_catalog (
  id SERIAL PRIMARY KEY,
  code VARCHAR(100) NOT NULL UNIQUE,
  resource VARCHAR(60) NOT NULL,
  action VARCHAR(30) NOT NULL,
  name_ar VARCHAR(160) NOT NULL,
  is_sensitive BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (resource, action)
);

CREATE TABLE IF NOT EXISTS role_permissions (
  role_id INT NOT NULL REFERENCES role_catalog(id) ON DELETE CASCADE,
  permission_id INT NOT NULL REFERENCES permission_catalog(id) ON DELETE CASCADE,
  scope JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (role_id, permission_id)
);

CREATE TABLE IF NOT EXISTS user_role_assignments (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id INT NOT NULL REFERENCES role_catalog(id),
  department_id INT REFERENCES departments(id),
  starts_at DATE NOT NULL DEFAULT CURRENT_DATE,
  ends_at DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','suspended','ended')),
  assigned_by INT REFERENCES users(id),
  approved_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS idx_user_role_active ON user_role_assignments(user_id, status, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_user_role_department ON user_role_assignments(department_id, status);

CREATE TABLE IF NOT EXISTS user_department_assignments (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  department_id INT NOT NULL REFERENCES departments(id),
  is_primary BOOLEAN NOT NULL DEFAULT false,
  starts_at DATE NOT NULL DEFAULT CURRENT_DATE,
  ends_at DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','suspended','ended')),
  assigned_by INT REFERENCES users(id),
  approved_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS idx_user_department_active ON user_department_assignments(user_id, status, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_user_department_department ON user_department_assignments(department_id, status);

CREATE TABLE IF NOT EXISTS employee_assignments (
  id BIGSERIAL PRIMARY KEY,
  employee_id INT NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  department_id INT NOT NULL REFERENCES departments(id),
  job_title_id INT REFERENCES job_titles(id),
  shift_name VARCHAR(80),
  supervisor_user_id INT REFERENCES users(id),
  starts_at DATE NOT NULL DEFAULT CURRENT_DATE,
  ends_at DATE,
  status VARCHAR(20) NOT NULL DEFAULT 'active' CHECK (status IN ('pending','active','suspended','ended')),
  assigned_by INT REFERENCES users(id),
  approved_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at IS NULL OR ends_at >= starts_at)
);
CREATE INDEX IF NOT EXISTS idx_employee_assignment_active ON employee_assignments(employee_id, status, starts_at, ends_at);
CREATE INDEX IF NOT EXISTS idx_employee_assignment_department ON employee_assignments(department_id, status);

CREATE TABLE IF NOT EXISTS temporary_permissions (
  id BIGSERIAL PRIMARY KEY,
  user_id INT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_id INT NOT NULL REFERENCES permission_catalog(id),
  department_id INT REFERENCES departments(id),
  starts_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  ends_at TIMESTAMPTZ NOT NULL,
  reason TEXT NOT NULL,
  granted_by INT NOT NULL REFERENCES users(id),
  revoked_at TIMESTAMPTZ,
  revoked_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS idx_temp_permissions_active ON temporary_permissions(user_id, starts_at, ends_at)
  WHERE revoked_at IS NULL;

INSERT INTO departments (branch_id, code, name_ar, name_en)
VALUES
  (1, 'EXEC', 'الإدارة العليا', 'Executive Management'),
  (1, 'RECEPTION', 'الاستقبال وخدمة المرضى', 'Reception & Patient Services'),
  (1, 'MEDICAL', 'الإدارة الطبية', 'Medical Administration'),
  (1, 'NURSING', 'التمريض', 'Nursing'),
  (1, 'LAB', 'المعمل', 'Laboratory'),
  (1, 'RADIOLOGY', 'الأشعة', 'Radiology'),
  (1, 'PHARMACY', 'الصيدلية', 'Pharmacy'),
  (1, 'INPATIENT', 'التنويم والأقسام الداخلية', 'Inpatient'),
  (1, 'FINANCE', 'الخزنة والمالية', 'Treasury & Finance'),
  (1, 'INVENTORY', 'المخازن والمشتريات', 'Inventory & Procurement'),
  (1, 'HR', 'الموارد البشرية', 'Human Resources'),
  (1, 'QUALITY', 'الجودة والتشغيل', 'Quality & Operations'),
  (1, 'IT', 'تقنية المعلومات', 'Information Technology')
ON CONFLICT (branch_id, code) DO UPDATE SET name_ar = EXCLUDED.name_ar, name_en = EXCLUDED.name_en;

INSERT INTO role_catalog (code, name_ar, is_system)
VALUES
  ('super_admin','مسؤول النظام',true), ('general_manager','مدير المستشفى',true),
  ('medical_director','المدير الطبي',true), ('financial_director','المدير المالي',true),
  ('accountant','محاسب',true), ('cashier','أمين خزنة',true),
  ('cashier_supervisor','مشرف الخزنة',true), ('reception','موظف استقبال',true),
  ('reception_supervisor','مشرف الاستقبال',true), ('doctor','طبيب',true),
  ('nurse','تمريض',true), ('lab_tech','فني معمل',true),
  ('radiology_tech','فني أشعة',true), ('pharmacist','صيدلي',true),
  ('storekeeper','أمين مخزن',true), ('quality','مسؤول جودة',true),
  ('it_admin','مسؤول النظام التقني',true)
ON CONFLICT (code) DO NOTHING;

INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES
  ('user:manage','user','manage','إدارة المستخدمين',true),
  ('role:assign','role','assign','منح الأدوار',true),
  ('department:manage','department','manage','إدارة الأقسام والتكليفات',true),
  ('employee:read','employee','read','عرض الموظفين',false),
  ('employee:manage','employee','manage','إدارة الموظفين',true),
  ('permission:manage','permission','manage','إدارة الصلاحيات',true),
  ('approval:request','approval','request','إنشاء طلب اعتماد',true),
  ('approval:act','approval','act','اتخاذ إجراء اعتماد',true),
  ('approval:manage','approval','manage','إدارة مسارات الاعتماد',true),
  ('audit:read','audit','read','مراجعة سجل التدقيق',true),
  ('medical:break_glass','medical','break_glass','الوصول الاستثنائي للملف الطبي',true)
ON CONFLICT (code) DO NOTHING;

-- The catalog is additive. Existing users.roles remains the compatibility source
-- until each assignment is explicitly migrated by an administrator.
