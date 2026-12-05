-- Clinic services are either a first examination or a consultation (follow-up); reception prices by doctor specialty + kind.
ALTER TABLE services ADD COLUMN IF NOT EXISTS visit_kind VARCHAR(20)
  CHECK (visit_kind IN ('exam', 'consultation'));
UPDATE services SET visit_kind = CASE WHEN name_ar LIKE '%استشارة%' THEN 'consultation' ELSE 'exam' END
 WHERE category = 'clinic' AND visit_kind IS NULL;
