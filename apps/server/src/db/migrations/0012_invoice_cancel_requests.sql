-- Cancelling an invoice is a request from reception that the treasury must approve.
-- No approval, no cancellation. Every request and its decision stays on record.

CREATE TABLE invoice_cancel_requests (
  id SERIAL PRIMARY KEY,
  invoice_id INT NOT NULL REFERENCES invoices(id),
  reason TEXT NOT NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_by INT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_by INT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  branch_id INT NOT NULL DEFAULT 1,
  CHECK ((status = 'pending' AND decided_by IS NULL AND decided_at IS NULL)
      OR (status <> 'pending' AND decided_by IS NOT NULL AND decided_at IS NOT NULL)),
  CHECK (status <> 'rejected' OR decision_note IS NOT NULL),
  -- whoever asks can never be the one who decides
  CHECK (decided_by IS NULL OR decided_by <> requested_by)
);
CREATE UNIQUE INDEX uq_cancel_request_pending ON invoice_cancel_requests(invoice_id) WHERE status = 'pending';
CREATE INDEX idx_cancel_requests_inbox ON invoice_cancel_requests(branch_id, status, requested_at);
CREATE INDEX idx_cancel_requests_invoice ON invoice_cancel_requests(invoice_id, id);

ALTER TABLE invoice_cancel_requests ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON invoice_cancel_requests FOR ALL
  USING (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
  )
  WITH CHECK (
    current_setting('app.roles', true) LIKE '%super_admin%'
    OR branch_id = NULLIF(current_setting('app.branch_id', true), '')::int
    OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
  );
