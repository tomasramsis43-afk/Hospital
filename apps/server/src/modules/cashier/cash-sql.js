// Cash balance SQL shared by the cashier service and the audit log.
// This file requires nothing, so core/audit/audit.js can load it at the top without forming a
// circular require with cashier.service (which itself requires audit). cashier.service re-exports both.

// Branch cash balance: first counted float plus every cash movement across all shifts.
// Opening balances of later shifts are handovers, not new money, so they are not added again.
// The first counted float of each drawer (treasury, pharmacy) is the only money brought in from outside.
const FIRST_FLOAT_SQL = `COALESCE((SELECT SUM(f.opening_balance) FROM (
    SELECT DISTINCT ON (s.drawer) s.opening_balance FROM shifts s
     WHERE s.branch_id = $1 ORDER BY s.drawer, s.opened_at, s.id) f), 0)`;
const BRANCH_CASH_SQL = `
  ${FIRST_FLOAT_SQL}
  + COALESCE((SELECT SUM(CASE WHEN p.kind = 'payment' THEN p.amount WHEN p.kind = 'refund' THEN -p.amount END)
               FROM payments p WHERE p.branch_id = $1 AND p.method = 'cash'), 0)
  + COALESCE((SELECT SUM(r.amount) FROM other_receipts r
               WHERE r.branch_id = $1 AND r.method = 'cash'), 0)
  - COALESCE((SELECT SUM(e.amount) FROM cash_expense_requests e
               WHERE e.branch_id = $1 AND e.status = 'approved'), 0)
  - COALESCE((SELECT SUM(d.amount) FROM cash_deposits d WHERE d.branch_id = $1), 0)
  + COALESCE((SELECT SUM(COALESCE(s.variance, 0) + s.opening_variance) FROM shifts s WHERE s.branch_id = $1), 0)
  + COALESCE((SELECT SUM(ps.total) FROM pharmacy_sales ps
               WHERE ps.branch_id = $1 AND ps.payment_method = 'cash' AND ps.shift_id IS NOT NULL), 0)
  - COALESCE((SELECT SUM(ps.total) FROM pharmacy_sales ps
               WHERE ps.branch_id = $1 AND ps.payment_method = 'cash' AND ps.void_shift_id IS NOT NULL), 0)
  + COALESCE((SELECT SUM(pp.amount) FROM pharmacy_sale_payments pp
               WHERE pp.branch_id = $1 AND pp.method = 'cash' AND pp.shift_id IS NOT NULL), 0)
  + COALESCE((SELECT SUM(CASE WHEN pd.kind = 'deposit' THEN pd.amount ELSE -pd.amount END) FROM patient_deposits pd
               WHERE pd.branch_id = $1 AND pd.method = 'cash'), 0)`;

module.exports = { FIRST_FLOAT_SQL, BRANCH_CASH_SQL };
