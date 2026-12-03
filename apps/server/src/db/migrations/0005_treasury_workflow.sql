-- Phase 5: management-owned service pricing, controlled discounts and receipt cancellation workflow.
-- Existing invoice_items.amount remains the immutable unit-price snapshot at request time.

CREATE TABLE IF NOT EXISTS service_catalog (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name_ar VARCHAR(180) NOT NULL,
  name_en VARCHAR(180),
  department VARCHAR(80) NOT NULL,
  price NUMERIC(14,2) NOT NULL CHECK (price > 0),
  branch_id INT REFERENCES branches(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by INT REFERENCES users(id),
  updated_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_service_catalog_active_department
  ON service_catalog(is_active, department);

CREATE TABLE IF NOT EXISTS discount_policies (
  id SERIAL PRIMARY KEY,
  code VARCHAR(40) NOT NULL UNIQUE,
  name_ar VARCHAR(180) NOT NULL,
  name_en VARCHAR(180),
  discount_type VARCHAR(10) NOT NULL CHECK (discount_type IN ('percent', 'fixed')),
  discount_value NUMERIC(14,2) NOT NULL CHECK (discount_value > 0),
  max_discount_amount NUMERIC(14,2) CHECK (max_discount_amount IS NULL OR max_discount_amount > 0),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_by INT REFERENCES users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at),
  CHECK (discount_type <> 'percent' OR discount_value <= 100)
);
CREATE INDEX IF NOT EXISTS idx_discount_policies_active
  ON discount_policies(is_active, starts_at, ends_at);

ALTER TABLE invoices
  ADD COLUMN IF NOT EXISTS subtotal NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS discount_policy_id INT REFERENCES discount_policies(id),
  ADD COLUMN IF NOT EXISTS discount_applied_by INT REFERENCES users(id);
ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS service_id INT REFERENCES service_catalog(id);

ALTER TABLE visits ADD COLUMN IF NOT EXISTS billing_required BOOLEAN NOT NULL DEFAULT false;

-- A cancellation request never mutates the issued payment/receipt. Approval creates
-- an append-only refund movement and ledger reversal through the billing service.
CREATE TABLE IF NOT EXISTS receipt_cancellation_requests (
  id BIGSERIAL PRIMARY KEY,
  payment_id INT NOT NULL REFERENCES payments(id),
  invoice_id INT NOT NULL REFERENCES invoices(id),
  requested_by INT NOT NULL REFERENCES users(id),
  request_reason TEXT NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected')),
  decided_by INT REFERENCES users(id),
  decision_reason TEXT,
  refund_payment_id INT REFERENCES payments(id),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at TIMESTAMPTZ,
  UNIQUE(payment_id)
);
CREATE INDEX IF NOT EXISTS idx_receipt_cancel_pending
  ON receipt_cancellation_requests(status, requested_at);

CREATE TRIGGER receipt_cancellation_requests_append_only
  BEFORE DELETE OR TRUNCATE ON receipt_cancellation_requests
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- Migrate legacy cashier role assignments to the single treasury workflow.
UPDATE users
SET roles = array_replace(roles, 'cashier', 'treasury')
WHERE 'cashier' = ANY(roles);
UPDATE users
SET roles = array_replace(roles, 'cashier_supervisor', 'treasury_supervisor')
WHERE 'cashier_supervisor' = ANY(roles);
