-- Hospital profile used on printed documents: names, address, phones, registration numbers and logo.
-- Edited from the settings screen (بيانات المستشفى); read by every signed-in user so prints show it.

INSERT INTO settings (key, value, description) VALUES
  ('hospital_profile',
   '{"nameAr":"","nameEn":"","address":"","phone":"","email":"","commercialRegister":"","taxNumber":"","logo":""}'::jsonb,
   'بيانات المستشفى للطباعة')
ON CONFLICT (key) DO NOTHING;
