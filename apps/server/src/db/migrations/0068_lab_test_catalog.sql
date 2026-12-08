-- Lab test catalogue. Ships empty: reference ranges are entered by the lab itself.
CREATE TABLE IF NOT EXISTS lab_tests (
  id SERIAL PRIMARY KEY,
  name VARCHAR(200) NOT NULL UNIQUE,
  sample_type VARCHAR(50) NOT NULL DEFAULT 'blood',
  items JSONB NOT NULL DEFAULT '[]'::jsonb,
  active BOOLEAN NOT NULL DEFAULT true,
  updated_by INT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
