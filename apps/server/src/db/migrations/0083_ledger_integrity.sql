-- Ledger integrity, enforced by the database so no code path or script can get around it.
-- Findings F-GL-01, F-GL-02, F-GL-03, F-GL-05, F-GL-06 of docs/forensic-audit/FORENSIC_AUDIT_REPORT.md.
--
-- 1. A posted journal is append-only, like payments and ledger_entries: a correction is a new
--    (reversing) entry, never an UPDATE or DELETE. scripts/reset-data.js lifts every
--    forbid_change trigger for its own transaction, so it keeps working.
-- 2. Every line must go to an account that exists, is postable (not a header) and is active,
--    and must not land in a closed period, even when added to an existing entry.
-- 3. Each entry must balance (debits = credits), checked at commit.
-- Rule violations raise SQLSTATE HL001, which the error handler returns as 409 with the message.
-- 4. An account that already has postings cannot change type or become a header, and cannot be
--    deactivated while its balance is not zero: that would move or hide money in the reports.

DROP TRIGGER IF EXISTS journal_entries_append_only ON journal_entries;
CREATE TRIGGER journal_entries_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON journal_entries
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();
DROP TRIGGER IF EXISTS journal_lines_append_only ON journal_lines;
CREATE TRIGGER journal_lines_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON journal_lines
  FOR EACH STATEMENT EXECUTE FUNCTION forbid_change();

-- No cascade from an entry to its lines: deleting an entry must never take its lines with it.
ALTER TABLE journal_lines DROP CONSTRAINT IF EXISTS journal_lines_entry_id_fkey;
ALTER TABLE journal_lines ADD CONSTRAINT journal_lines_entry_id_fkey
  FOREIGN KEY (entry_id) REFERENCES journal_entries(id) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION journal_line_guard() RETURNS trigger AS $$
DECLARE
  acc RECORD;
  ent RECORD;
BEGIN
  SELECT is_postable, active INTO acc FROM chart_of_accounts WHERE code = NEW.account_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'الحساب % غير موجود في دليل الحسابات', NEW.account_code USING ERRCODE = 'HL001';
  END IF;
  IF NOT acc.is_postable THEN
    RAISE EXCEPTION 'الحساب % حساب تجميعي ولا يقبل الترحيل', NEW.account_code USING ERRCODE = 'HL001';
  END IF;
  IF NOT acc.active THEN
    RAISE EXCEPTION 'الحساب % غير نشط ولا يقبل الترحيل', NEW.account_code USING ERRCODE = 'HL001';
  END IF;
  SELECT branch_id, entry_date INTO ent FROM journal_entries WHERE id = NEW.entry_id;
  IF EXISTS (
    SELECT 1 FROM accounting_periods p
     WHERE p.branch_id = ent.branch_id AND p.status = 'closed'
       AND p.period_year = EXTRACT(YEAR FROM ent.entry_date)::int
       AND p.period_month = EXTRACT(MONTH FROM ent.entry_date)::int
  ) THEN
    RAISE EXCEPTION 'الفترة المحاسبية مقفلة' USING ERRCODE = 'P0001';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_journal_line_guard ON journal_lines;
CREATE TRIGGER trg_journal_line_guard
  BEFORE INSERT ON journal_lines FOR EACH ROW EXECUTE FUNCTION journal_line_guard();

CREATE OR REPLACE FUNCTION journal_entry_balanced() RETURNS trigger AS $$
DECLARE
  d NUMERIC;
  c NUMERIC;
BEGIN
  SELECT COALESCE(SUM(debit), 0), COALESCE(SUM(credit), 0) INTO d, c
    FROM journal_lines WHERE entry_id = NEW.entry_id;
  IF d <> c THEN
    RAISE EXCEPTION 'قيد غير متوازن (رقم %): مدين % ≠ دائن %', NEW.entry_id, d, c USING ERRCODE = 'HL001';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_journal_entry_balanced ON journal_lines;
CREATE CONSTRAINT TRIGGER trg_journal_entry_balanced
  AFTER INSERT ON journal_lines DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION journal_entry_balanced();

CREATE OR REPLACE FUNCTION chart_account_guard() RETURNS trigger AS $$
DECLARE
  has_lines BOOLEAN;
  bal NUMERIC;
BEGIN
  SELECT EXISTS (SELECT 1 FROM journal_lines WHERE account_code = OLD.code) INTO has_lines;
  IF NOT has_lines THEN
    RETURN NEW;
  END IF;
  IF NEW.account_type IS DISTINCT FROM OLD.account_type THEN
    RAISE EXCEPTION 'لا يمكن تغيير نوع الحساب % بعد الترحيل عليه', OLD.code USING ERRCODE = 'HL001';
  END IF;
  IF OLD.is_postable AND NOT NEW.is_postable THEN
    RAISE EXCEPTION 'لا يمكن تحويل الحساب % إلى تجميعي بعد الترحيل عليه', OLD.code USING ERRCODE = 'HL001';
  END IF;
  IF OLD.active AND NOT NEW.active THEN
    SELECT COALESCE(SUM(debit - credit), 0) INTO bal FROM journal_lines WHERE account_code = OLD.code;
    IF bal <> 0 THEN
      RAISE EXCEPTION 'لا يمكن تعطيل الحساب % ورصيده %', OLD.code, bal USING ERRCODE = 'HL001';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public;

DROP TRIGGER IF EXISTS trg_chart_account_guard ON chart_of_accounts;
CREATE TRIGGER trg_chart_account_guard
  BEFORE UPDATE ON chart_of_accounts FOR EACH ROW EXECUTE FUNCTION chart_account_guard();
