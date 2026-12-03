-- Physical bed location and independent care-unit classification.
-- Existing bed rows are preserved; legacy records receive a neutral default location.
ALTER TABLE beds ADD COLUMN IF NOT EXISTS building_name VARCHAR(100) NOT NULL DEFAULT 'المبنى الرئيسي';
ALTER TABLE beds ADD COLUMN IF NOT EXISTS floor_name VARCHAR(50) NOT NULL DEFAULT 'غير محدد';
ALTER TABLE beds ADD COLUMN IF NOT EXISTS room_name VARCHAR(50) NOT NULL DEFAULT 'غير محددة';
ALTER TABLE beds ADD COLUMN IF NOT EXISTS unit_type VARCHAR(20) NOT NULL DEFAULT 'inpatient';

ALTER TABLE beds DROP CONSTRAINT IF EXISTS beds_unit_type_ck;
ALTER TABLE beds ADD CONSTRAINT beds_unit_type_ck
  CHECK (unit_type IN ('inpatient', 'icu', 'intermediate', 'nursery', 'dialysis'));

-- Keep the care-unit type separate from ward/specialty.
UPDATE beds SET unit_type = 'icu'
 WHERE lower(ward) LIKE '%icu%' OR ward LIKE '%العناية المركزة%';

CREATE INDEX IF NOT EXISTS idx_beds_physical_location
  ON beds(branch_id, building_name, floor_name, room_name, code);
CREATE INDEX IF NOT EXISTS idx_beds_unit_type
  ON beds(branch_id, unit_type, status);
