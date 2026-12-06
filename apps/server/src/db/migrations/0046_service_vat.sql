-- Per-service VAT rate (percent). 0 = exempt, which is the case for medical services in Egypt.
-- The accountant sets the rate on taxable services; invoice items keep the rate they were issued with.
ALTER TABLE services ADD COLUMN IF NOT EXISTS vat_rate NUMERIC(5,2) NOT NULL DEFAULT 0
  CHECK (vat_rate >= 0 AND vat_rate <= 100);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS vat_rate NUMERIC(5,2) NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS vat_total NUMERIC(14,2) NOT NULL DEFAULT 0;
