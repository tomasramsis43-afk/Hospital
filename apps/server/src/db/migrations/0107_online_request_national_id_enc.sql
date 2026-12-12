-- National IDs from the public online-booking form are stored encrypted (AES-256-GCM), like the patient file's.
-- Rows saved before this keep their plaintext until `npm run db:encrypt-fields` moves it into this column.
ALTER TABLE online_appointment_requests ADD COLUMN IF NOT EXISTS national_id_enc TEXT;
