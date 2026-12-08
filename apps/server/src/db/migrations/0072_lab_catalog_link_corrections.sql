-- A catalogue test can be linked to its priced service, so a paid order opens with the test's items.
ALTER TABLE lab_tests ADD COLUMN IF NOT EXISTS service_id INT REFERENCES services(id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_lab_tests_service ON lab_tests(service_id) WHERE active AND service_id IS NOT NULL;

-- A correction is a new result version; the one it replaces is marked 'corrected'.
ALTER TABLE lab_results ADD COLUMN IF NOT EXISTS correction_reason VARCHAR(300);
