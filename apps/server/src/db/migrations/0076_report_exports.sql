-- Per-report export jobs and schedules. Report content remains owned by each module.
CREATE TABLE IF NOT EXISTS report_exports (
  id BIGSERIAL PRIMARY KEY,
  report_code VARCHAR(120) NOT NULL,
  module_code VARCHAR(80) NOT NULL,
  format VARCHAR(10) NOT NULL CHECK (format IN ('pdf','xlsx','csv')),
  status VARCHAR(20) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','running','completed','failed','expired','cancelled')),
  filters JSONB NOT NULL DEFAULT '{}'::jsonb,
  locale VARCHAR(10) NOT NULL DEFAULT 'ar',
  orientation VARCHAR(10) NOT NULL DEFAULT 'landscape' CHECK (orientation IN ('portrait','landscape')),
  file_name VARCHAR(240), file_path TEXT, file_size BIGINT, row_count INT,
  error_message TEXT, requested_by INT NOT NULL REFERENCES users(id), branch_id INT NOT NULL REFERENCES branches(id),
  started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ, expires_at TIMESTAMPTZ,
  request_id VARCHAR(100), created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_report_exports_owner ON report_exports(branch_id, requested_by, report_code, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_report_exports_status ON report_exports(status, created_at);
CREATE TABLE IF NOT EXISTS report_schedules (
  id BIGSERIAL PRIMARY KEY,
  report_code VARCHAR(120) NOT NULL, name VARCHAR(160) NOT NULL,
  filters JSONB NOT NULL DEFAULT '{}'::jsonb, format VARCHAR(10) NOT NULL CHECK (format IN ('pdf','xlsx','csv')),
  locale VARCHAR(10) NOT NULL DEFAULT 'ar', frequency VARCHAR(20) NOT NULL CHECK (frequency IN ('daily','weekly','monthly')),
  run_at TIME NOT NULL DEFAULT '08:00', day_of_week INT CHECK (day_of_week BETWEEN 0 AND 6), day_of_month INT CHECK (day_of_month BETWEEN 1 AND 31),
  timezone VARCHAR(60) NOT NULL DEFAULT 'Africa/Cairo', is_active BOOLEAN NOT NULL DEFAULT true,
  owner_id INT NOT NULL REFERENCES users(id), branch_id INT NOT NULL REFERENCES branches(id), last_run_at TIMESTAMPTZ, next_run_at TIMESTAMPTZ, failure_count INT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_report_schedules_due ON report_schedules(is_active, next_run_at);
ALTER TABLE report_exports ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON report_exports;
CREATE POLICY tenant_isolation ON report_exports FOR ALL USING (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL) WITH CHECK (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL);
ALTER TABLE report_schedules ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON report_schedules;
CREATE POLICY tenant_isolation ON report_schedules FOR ALL USING (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL) WITH CHECK (current_setting('app.roles',true) LIKE '%super_admin%' OR branch_id=NULLIF(current_setting('app.branch_id',true),'')::int OR NULLIF(current_setting('app.branch_id',true),'') IS NULL);
INSERT INTO permission_catalog(code,resource,action,name_ar,is_sensitive) VALUES
('supplier_report:export','supplier_report','export','تصدير تقارير الموردين',true),('report:export_operational','report','export_operational','تصدير التقارير التشغيلية',true),('report:export_financial','report','export_financial','تصدير التقارير المالية',true),('report:schedule','report','schedule','جدولة التقارير',true),('report:download_all','report','download_all','تنزيل كل التصديرات',true)
ON CONFLICT (code) DO NOTHING;
