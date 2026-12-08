-- Reception can cover a clinic with a substitute doctor for the CURRENT day only.
-- Future days and long absences stay with schedule:override (supervisor / managers).
INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES ('schedule:cover_today','schedule','cover_today','تغطية عيادة اليوم الحالي ببديل (الاستقبال)',true)
ON CONFLICT DO NOTHING;
