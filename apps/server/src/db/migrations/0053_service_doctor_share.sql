-- Doctor share per service: either a percentage of the price or a fixed amount (NULL = no share configured).
ALTER TABLE services
  ADD COLUMN IF NOT EXISTS doctor_share_type VARCHAR(10),
  ADD COLUMN IF NOT EXISTS doctor_share_value NUMERIC(14,2);
ALTER TABLE services DROP CONSTRAINT IF EXISTS services_doctor_share_ck;
ALTER TABLE services ADD CONSTRAINT services_doctor_share_ck CHECK (
  (doctor_share_type IS NULL AND doctor_share_value IS NULL)
  OR (doctor_share_type = 'percent' AND doctor_share_value BETWEEN 0 AND 100)
  OR (doctor_share_type = 'fixed' AND doctor_share_value >= 0));
