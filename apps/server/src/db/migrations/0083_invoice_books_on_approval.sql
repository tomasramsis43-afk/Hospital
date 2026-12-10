-- An invoice enters the books when the treasury approves it, not when reception sends it.
-- Invoices booked on sending that the treasury has not approved (sent, returned, draft) are taken out
-- again: one reversing entry per invoice that cancels the net of its issue and adjustment entries.
-- When such an invoice is approved later, it is booked then at its final total.
WITH pending AS (
  SELECT i.id, i.invoice_number, i.branch_id
    FROM invoices i
   WHERE i.status IN ('draft', 'sent', 'returned')
     AND EXISTS (SELECT 1 FROM journal_entries je
                  WHERE je.reference_type = 'invoice_issue' AND je.reference_id = i.id::text AND je.status = 'posted')
     AND NOT EXISTS (SELECT 1 FROM journal_entries je
                  WHERE je.reference_type IN ('invoice_unissue', 'invoice_void') AND je.reference_id = i.id::text)
), net AS (
  SELECT p.id, l.account_code, SUM(l.debit) - SUM(l.credit) AS balance
    FROM pending p
    JOIN journal_entries je ON je.reference_id = p.id::text AND je.status = 'posted'
                           AND je.reference_type IN ('invoice_issue', 'invoice_adjust')
    JOIN journal_lines l ON l.entry_id = je.id
   GROUP BY p.id, l.account_code
  HAVING SUM(l.debit) - SUM(l.credit) <> 0
), entries AS (
  INSERT INTO journal_entries (entry_number, entry_date, description, reference_type, reference_id, status, branch_id, created_by)
  SELECT 'JV' || lpad(nextval('journal_entry_seq')::text, 8, '0'), CURRENT_DATE,
         'إخراج فاتورة لم تعتمدها الخزنة بعد ' || p.invoice_number, 'invoice_unissue', p.id::text, 'posted', p.branch_id, NULL
    FROM pending p
   WHERE EXISTS (SELECT 1 FROM net n WHERE n.id = p.id)
  RETURNING id, reference_id
)
INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo)
SELECT e.id, n.account_code,
       CASE WHEN n.balance < 0 THEN -n.balance ELSE 0 END,
       CASE WHEN n.balance > 0 THEN n.balance ELSE 0 END,
       'إخراج فاتورة لم تعتمدها الخزنة بعد'
  FROM entries e JOIN net n ON n.id::text = e.reference_id;
