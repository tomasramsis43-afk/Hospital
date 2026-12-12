-- Bed layout: the permission behind POST/PATCH/DELETE /api/beds (Settings → الأسرّة).
-- Held by general_manager and medical_director; super_admin has every permission.
INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES ('bed:configure', 'bed', 'configure', 'إضافة وتعديل وحذف الأسرّة', true)
ON CONFLICT (code) DO NOTHING;
