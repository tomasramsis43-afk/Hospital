-- Doctor statement: removed operations and services that were not provided.
-- 1) A refund (or void) no longer shows as a negative line in the doctor's statement: the share it
--    takes back and the share it undoes both move to the "removed operations" box, where they show
--    as a pair (+ and -) and cancel out. The statement shows neither.
-- 2) The finance director can cancel the doctor's share of an operation the patient paid for but
--    never received: the share leaves the statement for the "services not provided" box and goes
--    back to the hospital's revenue. An undo in that box puts it back.
-- 3) A refund request can name one service of the invoice: only that service's share is taken back.
-- Nothing is deleted. Every entry stays in doctor_account_entries; statement_box only says where it is shown.
-- The entries of each box add up to zero, so the doctor's balance is the same whichever way it is read.

ALTER TABLE doctor_account_entries
  ADD COLUMN IF NOT EXISTS statement_box VARCHAR(20),
  ADD COLUMN IF NOT EXISTS split_from BIGINT REFERENCES doctor_account_entries(id);
ALTER TABLE doctor_account_entries DROP CONSTRAINT IF EXISTS doctor_account_entries_box_check;
ALTER TABLE doctor_account_entries ADD CONSTRAINT doctor_account_entries_box_check
  CHECK (statement_box IS NULL OR statement_box IN ('removed', 'not_provided', 'restored'));
ALTER TABLE doctor_account_entries DROP CONSTRAINT IF EXISTS doctor_account_entries_kind_check;
ALTER TABLE doctor_account_entries ADD CONSTRAINT doctor_account_entries_kind_check
  CHECK (kind IN ('share_release','share_reversal','payout','bonus','deduction','opening','share_cancel','share_restore'));
CREATE INDEX IF NOT EXISTS idx_doctor_entries_line ON doctor_account_entries(line_id) WHERE line_id IS NOT NULL;

-- A share cancelled as "not provided" earns nothing more, whatever the invoice's payments do
ALTER TABLE doctor_share_lines
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_by INT REFERENCES users(id);

-- Refund of one service of the invoice
ALTER TABLE invoice_cancel_requests ADD COLUMN IF NOT EXISTS item_id INT REFERENCES invoice_items(id);
ALTER TABLE invoice_items
  ADD COLUMN IF NOT EXISTS refunded_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS refunded_amount NUMERIC(14,2);
-- What was refunded through named services: it leaves what the patient owes for the rest of the invoice
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS item_refunded_amount NUMERIC(14,2) NOT NULL DEFAULT 0;

INSERT INTO permission_catalog (code, resource, action, name_ar, is_sensitive)
VALUES ('doctor_statement:cancel_share','doctor_statement','cancel_share','إلغاء نسبة الطبيب لخدمة لم تُقدَّم',true)
ON CONFLICT DO NOTHING;

-- Existing reversals: pair each with the share it took back, as new ones are.
DO $$
DECLARE
  rev RECORD; rel RECORD; left_c BIGINT; c BIGINT;
BEGIN
  FOR rev IN SELECT id, line_id, round(debit * 100)::bigint AS cents FROM doctor_account_entries
              WHERE kind = 'share_reversal' AND statement_box IS NULL AND line_id IS NOT NULL ORDER BY id LOOP
    left_c := rev.cents;
    FOR rel IN SELECT * FROM doctor_account_entries
                WHERE line_id = rev.line_id AND kind = 'share_release' AND statement_box IS NULL AND id < rev.id
                ORDER BY id DESC LOOP
      EXIT WHEN left_c <= 0;
      c := round(rel.credit * 100)::bigint;
      IF c <= left_c THEN
        UPDATE doctor_account_entries SET statement_box = 'removed' WHERE id = rel.id;
        left_c := left_c - c;
      ELSE
        UPDATE doctor_account_entries SET credit = (c - left_c) / 100.0 WHERE id = rel.id;
        INSERT INTO doctor_account_entries (employee_id, kind, credit, debit, line_id, invoice_id, patient_id, description,
                                            created_by, branch_id, created_at, statement_box, split_from)
        VALUES (rel.employee_id, 'share_release', left_c / 100.0, 0, rel.line_id, rel.invoice_id, rel.patient_id, rel.description,
                rel.created_by, rel.branch_id, rel.created_at, 'removed', rel.id);
        left_c := 0;
      END IF;
    END LOOP;
    IF left_c = 0 THEN
      UPDATE doctor_account_entries SET statement_box = 'removed' WHERE id = rev.id;
    ELSIF left_c < rev.cents THEN
      -- only part of it found its share: that part goes to the box, the rest stays on the statement
      UPDATE doctor_account_entries SET debit = left_c / 100.0 WHERE id = rev.id;
      INSERT INTO doctor_account_entries (employee_id, kind, credit, debit, line_id, invoice_id, patient_id, description,
                                          created_by, branch_id, created_at, statement_box, split_from)
      SELECT employee_id, kind, 0, (rev.cents - left_c) / 100.0, line_id, invoice_id, patient_id, description,
             created_by, branch_id, created_at, 'removed', id
        FROM doctor_account_entries WHERE id = rev.id;
    END IF;
  END LOOP;
END $$;
