-- Informed consent signed on paper. Some hospitals require the patient or guardian to sign the printed
-- form by hand (with a fingerprint and a witness) instead of on a tablet or with a mouse.
-- The hospital picks the mode in the settings screen; electronic stays the default, so nothing changes
-- until a hospital switches it. A paper consent is saved unsigned ("بانتظار التوقيع الورقي") and becomes
-- signed once staff attach a photo or scan of the signed paper, which is kept with the record.

INSERT INTO settings (key, value, description) VALUES
  ('consent', '{"signatureMode": "electronic"}'::jsonb, 'طريقة توقيع إقرار الموافقة')
ON CONFLICT (key) DO NOTHING;

ALTER TABLE consents ADD COLUMN IF NOT EXISTS signature_method VARCHAR(10) NOT NULL DEFAULT 'electronic'
  CHECK (signature_method IN ('electronic', 'paper'));
ALTER TABLE consents ADD COLUMN IF NOT EXISTS paper_scan TEXT;
ALTER TABLE consents ADD COLUMN IF NOT EXISTS paper_scanned_at TIMESTAMPTZ;
ALTER TABLE consents ADD COLUMN IF NOT EXISTS paper_scanned_by INT REFERENCES users(id);
