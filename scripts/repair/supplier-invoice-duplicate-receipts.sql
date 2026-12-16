-- Read-only check: goods receipts billed by more than one supplier invoice that is not voided.
-- Before the fix two invoices entered at the same moment could both bill one receipt, posting
-- goods-not-invoiced (2150) and payables (2100) twice. Run by hand; it changes nothing.
-- Each extra invoice found here should be reviewed with accounts and voided through the app.
SELECT gr.id AS receipt_id, gr.supplier_id,
       array_agg(si.invoice_number ORDER BY si.id) AS invoices,
       array_agg(si.total ORDER BY si.id) AS totals,
       array_agg(si.status ORDER BY si.id) AS statuses
  FROM supplier_invoices si
  JOIN goods_receipts gr ON gr.id = si.receipt_id
 WHERE si.status <> 'voided'
 GROUP BY gr.id, gr.supplier_id
HAVING COUNT(*) > 1
 ORDER BY gr.id;
