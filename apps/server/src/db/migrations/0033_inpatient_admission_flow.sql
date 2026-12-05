-- Where the admission came from, how it ended, and the daily nursing fee that accrues with the room fee.
ALTER TABLE admissions
  ADD COLUMN IF NOT EXISTS admission_source VARCHAR(20)
    CHECK (admission_source IN ('clinic', 'emergency', 'transfer', 'direct')),
  ADD COLUMN IF NOT EXISTS discharge_type VARCHAR(20)
    CHECK (discharge_type IN ('discharge', 'transfer')),
  ADD COLUMN IF NOT EXISTS nursing_service_id INT REFERENCES services(id);

CREATE UNIQUE INDEX IF NOT EXISTS uq_charges_nursing_day
  ON encounter_charges(admission_id, charge_date) WHERE charge_type = 'nursing' AND note = 'تمريض يومي';
