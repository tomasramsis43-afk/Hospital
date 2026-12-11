-- Text and WhatsApp messages to patients: appointment confirmations and reminders, lab results ready,
-- and messages staff write by hand. Rows are queued here and sent by the dispatcher through the
-- configured provider (MESSAGING_PROVIDER), so a gateway outage never blocks a booking.

CREATE TABLE IF NOT EXISTS patient_messages (
  id BIGSERIAL PRIMARY KEY,
  patient_id INT REFERENCES patients(id),
  channel VARCHAR(10) NOT NULL CHECK (channel IN ('sms', 'whatsapp')),
  to_phone VARCHAR(20) NOT NULL,
  kind VARCHAR(30) NOT NULL CHECK (kind IN ('appointment_booked', 'appointment_rescheduled', 'appointment_cancelled',
                                            'appointment_reminder', 'lab_ready', 'manual')),
  body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 1000),
  entity VARCHAR(30),
  entity_id BIGINT,
  status VARCHAR(10) NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed', 'cancelled')),
  send_after TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INT NOT NULL DEFAULT 0,
  provider VARCHAR(30),
  provider_ref VARCHAR(200),
  last_error VARCHAR(500),
  sent_at TIMESTAMPTZ,
  branch_id INT NOT NULL REFERENCES branches(id),
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_patient_messages_due ON patient_messages(send_after) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_patient_messages_patient ON patient_messages(patient_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_patient_messages_entity ON patient_messages(entity, entity_id);

-- What to send; the channel itself is switched on in the 'features' setting (sms / whatsapp).
INSERT INTO settings (key, value, description) VALUES
  ('messaging', '{"appointmentConfirmation": true, "reminderHoursBefore": 24, "labReady": true}', 'رسائل المرضى')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE patient_messages ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON patient_messages;
CREATE POLICY tenant_isolation ON patient_messages FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
);
