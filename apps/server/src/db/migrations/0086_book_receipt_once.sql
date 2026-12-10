-- A paper (book) receipt number confirms one patient's collection once (finding F-CTRL-05).
-- The same number used to confirm payments of different patients, so one paper receipt could
-- stand behind two collections. One receipt may still cover several invoices of the same patient
-- paid together, but never two payments of the same invoice nor invoices of another patient.
-- A trigger, not a unique index: it checks new payments only, so rows already stored cannot
-- block this migration. Refunds are not checked (they refer back to the original receipt).
CREATE OR REPLACE FUNCTION payment_book_receipt_once() RETURNS trigger AS $$
DECLARE
  pat INT;
BEGIN
  IF NEW.kind <> 'payment' OR NEW.book_receipt_number IS NULL OR btrim(NEW.book_receipt_number) = '' THEN
    RETURN NEW;
  END IF;
  -- Two cashiers typing the same number at the same moment wait for each other.
  PERFORM pg_advisory_xact_lock(hashtext('book_receipt:' || NEW.branch_id || ':' || NEW.book_receipt_number));
  SELECT patient_id INTO pat FROM invoices WHERE id = NEW.invoice_id;
  IF EXISTS (
    SELECT 1 FROM payments p JOIN invoices i ON i.id = p.invoice_id
     WHERE p.branch_id = NEW.branch_id AND p.kind = 'payment'
       AND p.book_receipt_number = NEW.book_receipt_number
       AND (p.invoice_id = NEW.invoice_id OR i.patient_id IS DISTINCT FROM pat)
  ) THEN
    RAISE EXCEPTION 'رقم سند القبض الدفتري % مستخدم من قبل', NEW.book_receipt_number USING ERRCODE = 'HL001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_payment_book_receipt_once ON payments;
CREATE TRIGGER trg_payment_book_receipt_once
  BEFORE INSERT ON payments FOR EACH ROW EXECUTE FUNCTION payment_book_receipt_once();
