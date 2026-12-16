-- Prescriptions: a line never hands over more than was prescribed, and a voided pharmacy sale gives back
-- what was dispensed against it (prescription_dispenses.reversed_at marks a dispense already given back).
-- Additive: one nullable column; the CHECK is NOT VALID so rows written before it are not rechecked.
ALTER TABLE prescription_dispenses ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ;
CREATE INDEX IF NOT EXISTS idx_prescription_dispenses_sale ON prescription_dispenses (sale_id) WHERE sale_id IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'prescription_items_dispensed_within_qty') THEN
    ALTER TABLE prescription_items ADD CONSTRAINT prescription_items_dispensed_within_qty
      CHECK (dispensed_quantity <= quantity) NOT VALID;
  END IF;
END $$;
