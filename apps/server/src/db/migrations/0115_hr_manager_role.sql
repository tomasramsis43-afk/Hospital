INSERT INTO role_catalog (code, name_ar, name_en, is_system)
VALUES ('hr_manager', 'مدير الموارد البشرية', 'HR Manager', true)
ON CONFLICT (code) DO NOTHING;
