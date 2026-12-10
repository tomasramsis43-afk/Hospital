-- Segregation of duties (forensic audit P3: F-SOD-01..04, F-HR-01, F-GL-04).
-- Access is enforced from packages/shared/roles.js; this keeps the permission catalogue shown in
-- the organisation screens in step with it, and records who approved the refund of a paid
-- cancellation.
INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive) VALUES
  ('pharmacy:sell', 'pharmacy', 'sell', 'البيع والتحصيل في الصيدلية', true),
  ('payroll:approve', 'payroll', 'approve', 'اعتماد مسير الرواتب', true),
  ('period:reopen', 'period', 'reopen', 'إعادة فتح فترة محاسبية مقفلة', true)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE invoice_cancel_requests ADD COLUMN IF NOT EXISTS refund_approved_by INT REFERENCES users(id);
