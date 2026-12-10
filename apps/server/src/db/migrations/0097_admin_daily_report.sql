-- Administrative daily report: the permission behind GET /api/reports/admin-daily (role admin_director, general_manager).
INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES ('report:admin_daily', 'report', 'admin_daily', 'التقرير الإداري اليومي', false)
ON CONFLICT (code) DO NOTHING;
