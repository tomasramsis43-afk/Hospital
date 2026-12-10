-- Insurance claim lines (findings F-INS-03 and F-INS-04).
-- A claim used to be a sum over the month's invoices with no link to them: it picked up invoices
-- that were returned or not yet approved, the same invoice could fall into two claims, and an
-- invoice could be voided after its claim was collected, which drove the receivable negative.
-- Each claim now lists its invoices; an invoice belongs to one claim, and while that claim is
-- submitted or paid the invoice can be neither voided nor re-priced.

CREATE TABLE IF NOT EXISTS insurance_claim_items (
  id BIGSERIAL PRIMARY KEY,
  claim_id BIGINT NOT NULL REFERENCES insurance_claims(id),
  invoice_id INT NOT NULL UNIQUE REFERENCES invoices(id),
  company_share NUMERIC(14,2) NOT NULL CHECK (company_share >= 0),
  patient_share NUMERIC(14,2) NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_insurance_claim_items_claim ON insurance_claim_items(claim_id);

CREATE OR REPLACE FUNCTION invoice_claim_guard() RETURNS trigger AS $$
DECLARE
  claim RECORD;
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status
     AND NEW.total IS NOT DISTINCT FROM OLD.total
     AND NEW.company_share IS NOT DISTINCT FROM OLD.company_share THEN
    RETURN NEW;
  END IF;
  IF NEW.status = 'voided' OR NEW.total IS DISTINCT FROM OLD.total OR NEW.company_share IS DISTINCT FROM OLD.company_share THEN
    SELECT c.id, c.status INTO claim
      FROM insurance_claim_items ci JOIN insurance_claims c ON c.id = ci.claim_id
     WHERE ci.invoice_id = NEW.id AND c.status IN ('submitted', 'paid');
    IF FOUND THEN
      RAISE EXCEPTION 'الفاتورة ضمن مطالبة تأمين % (%)؛ لا تُلغى ولا تُعدَّل إلا بعد رفض المطالبة وإعادتها مسودة',
        claim.id, claim.status USING ERRCODE = 'HL001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_invoice_claim_guard ON invoices;
CREATE TRIGGER trg_invoice_claim_guard
  BEFORE UPDATE ON invoices FOR EACH ROW EXECUTE FUNCTION invoice_claim_guard();

ALTER TABLE insurance_claim_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON insurance_claim_items;
-- Same branch isolation as insurance_claims (0020), through the claim the line belongs to.
CREATE POLICY tenant_isolation ON insurance_claim_items FOR ALL USING (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
  OR EXISTS (SELECT 1 FROM insurance_claims c WHERE c.id = claim_id
             AND c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
) WITH CHECK (
  current_setting('app.roles', true) LIKE '%super_admin%'
  OR NULLIF(current_setting('app.branch_id', true), '') IS NULL
  OR EXISTS (SELECT 1 FROM insurance_claims c WHERE c.id = claim_id
             AND c.branch_id = NULLIF(current_setting('app.branch_id', true), '')::int)
);
