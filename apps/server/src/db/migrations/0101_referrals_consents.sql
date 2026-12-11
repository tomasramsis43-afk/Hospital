-- Referrals: a doctor sends a patient to another specialty or doctor in the hospital, or to an outside facility.
CREATE TABLE IF NOT EXISTS referrals (
  id BIGSERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT REFERENCES visits(id),
  from_doctor_id INT REFERENCES users(id),
  to_specialty VARCHAR(60),
  to_doctor_id INT REFERENCES users(id),
  external_facility VARCHAR(200),
  urgency VARCHAR(10) NOT NULL DEFAULT 'routine' CHECK (urgency IN ('routine', 'urgent', 'emergency')),
  reason VARCHAR(2000) NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'completed', 'declined', 'cancelled')),
  response_note VARCHAR(1000),
  responded_by INT REFERENCES users(id),
  responded_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  branch_id INT NOT NULL REFERENCES branches(id),
  CHECK (to_specialty IS NOT NULL OR to_doctor_id IS NOT NULL OR external_facility IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS idx_referrals_patient ON referrals(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referrals_inbox ON referrals(branch_id, status, to_doctor_id, to_specialty);

-- Informed consent for a procedure, signed by the patient or a guardian, with a witness.
CREATE TABLE IF NOT EXISTS consents (
  id BIGSERIAL PRIMARY KEY,
  patient_id INT NOT NULL REFERENCES patients(id),
  visit_id INT REFERENCES visits(id),
  procedure_name VARCHAR(200) NOT NULL,
  risks_explained VARCHAR(4000) NOT NULL,
  alternatives VARCHAR(2000),
  decision VARCHAR(10) NOT NULL CHECK (decision IN ('consented', 'refused')),
  signer_name VARCHAR(160) NOT NULL,
  signer_relation VARCHAR(60) NOT NULL DEFAULT 'المريض',
  witness_name VARCHAR(160),
  signature TEXT,
  doctor_id INT REFERENCES users(id),
  signed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  withdrawn_at TIMESTAMPTZ,
  withdrawn_reason VARCHAR(500),
  branch_id INT NOT NULL REFERENCES branches(id)
);
CREATE INDEX IF NOT EXISTS idx_consents_patient ON consents(patient_id, signed_at DESC);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['referrals', 'consents'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I FOR ALL USING (
      current_setting('app.roles', true) LIKE '%%super_admin%%'
      OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
    ) WITH CHECK (
      current_setting('app.roles', true) LIKE '%%super_admin%%'
      OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
      OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
    )$p$, t);
  END LOOP;
END $$;
