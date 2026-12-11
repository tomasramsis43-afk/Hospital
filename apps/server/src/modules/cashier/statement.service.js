/**
 * Treasury statement: the cash account (1100) with the document behind every line,
 * period totals, reconciliation against the drawers, and the shift closing report.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, isDatabaseMock } = require('../../core/db/pool');
const ledger = require('../ledger/ledger.service');
const { BRANCH_CASH_SQL, EXPECTED_SQL, UNBOOKED_FLOAT_SQL } = require('./cashier.service');

const branchOf = (user) => user.branchId || 1;
const round = (n) => Math.round(n * 100) / 100;
const isoDate = (value) => (/^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) ? String(value) : null);

const DOCUMENTS = {
  payment: `
    SELECT p.id, p.receipt_number, p.book_receipt_number, p.method, p.kind, p.shift_id, i.invoice_number AS reference,
           pat.full_name AS party, pat.mrn, ms.name_ar AS clinic, COALESCE(emp.full_name, du.full_name) AS doctor,
           (SELECT string_agg(it.description, '، ' ORDER BY it.id) FROM invoice_items it WHERE it.invoice_id = i.id) AS item,
           u.full_name AS actor, NULL::text AS approver
      FROM payments p
      JOIN invoices i ON i.id = p.invoice_id
      LEFT JOIN patients pat ON pat.id = i.patient_id
      LEFT JOIN visits v ON v.id = i.visit_id
      LEFT JOIN medical_specialties ms ON ms.code = v.specialty_code
      LEFT JOIN employees emp ON emp.id = v.doctor_employee_id
      LEFT JOIN users du ON du.id = v.doctor_id
      LEFT JOIN users u ON u.id = p.created_by
     WHERE p.id = ANY($1)`,
  other_income: `
    SELECT r.id, r.receipt_number, r.method, r.shift_id, r.receipt_number AS reference, r.payer_name AS party,
           it.name_ar AS item, u.full_name AS actor
      FROM other_receipts r JOIN other_income_items it ON it.id = r.item_id JOIN users u ON u.id = r.received_by
     WHERE r.id = ANY($1)`,
  cash_expense: `
    SELECT e.id, e.request_number AS reference, e.beneficiary AS party, e.reason AS item, e.paid_shift_id AS shift_id,
           'cash' AS method, u.full_name AS actor, a.full_name AS approver, e.attachment_name
      FROM cash_expense_requests e JOIN users u ON u.id = e.requested_by LEFT JOIN users a ON a.id = e.decided_by
     WHERE e.id = ANY($1)`,
  cash_deposit: `
    SELECT d.id, d.deposit_number AS reference, d.slip_number AS receipt_number, d.shift_id, 'cash' AS method,
           CASE WHEN d.destination = 'bank' THEN 'البنك' ELSE 'الخزنة الرئيسية' END AS party, d.notes AS item, u.full_name AS actor
      FROM cash_deposits d JOIN users u ON u.id = d.created_by
     WHERE d.id = ANY($1)`,
  shift_variance: `
    SELECT s.id, s.id AS shift_id, u.full_name AS party, u.full_name AS actor,
           COALESCE(s.closing_variance_reason, s.opening_variance_reason) AS item
      FROM shifts s JOIN users u ON u.id = s.user_id
     WHERE s.id = ANY($1)`
};

async function documentsFor(lines) {
  const found = new Map();
  for (const [type, sql] of Object.entries(DOCUMENTS)) {
    const ids = lines.filter((l) => l.referenceType === type).map((l) => Number(l.referenceId));
    if (!ids.length) continue;
    const { rows } = await getPool().query(sql, [ids]);
    for (const row of rows) found.set(`${type}:${row.id}`, row);
  }
  return found;
}

const CATEGORY = (line) => {
  if (line.referenceType === 'payment') return line.debit ? 'invoices' : 'refunds';
  return { other_income: 'otherIncome', cash_expense: 'expenses', cash_deposit: 'deposits', shift_variance: 'variances' }[line.referenceType] || 'other';
};

function groupBy(rows, key, value) {
  const totals = new Map();
  for (const row of rows) {
    const name = row[key] || null;
    const entry = totals.get(name) || { name, total: 0, count: 0 };
    entry.total = round(entry.total + value(row));
    entry.count += 1;
    totals.set(name, entry);
  }
  return [...totals.values()].sort((a, b) => b.total - a.total);
}

/** Today's drawer: the statement of the cash account plus any first float it does not hold, so it matches the money on hand. */
async function today(user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الخزينة تحتاج قاعدة بيانات', 503);
  const { rows: [r] } = await getPool().query(
    `SELECT CURRENT_DATE::text AS day,
            ${UNBOOKED_FLOAT_SQL} AS first_float`,
    [branchOf(user)]);
  const s = await ledger.accountStatement(ledger.Accounts.CASH, { from: r.day, to: r.day }, user);
  const float = Number(r.first_float);
  return {
    date: r.day, openingBalance: round(s.openingBalance + float), totalIn: s.totalDebit,
    totalOut: s.totalCredit, closingBalance: round(s.closingBalance + float)
  };
}

async function statement({ from, to } = {}, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الخزينة تحتاج قاعدة بيانات', 503);
  const period = { from: isoDate(from), to: isoDate(to) };
  const base = await ledger.accountStatement(ledger.Accounts.CASH, period, user);
  const documents = await documentsFor(base.lines);
  const lines = base.lines.map((l) => {
    const d = documents.get(`${l.referenceType}:${l.referenceId}`) || {};
    return {
      ...l, category: CATEGORY(l), reference: d.reference || null, receiptNumber: d.receipt_number || null,
      bookReceiptNumber: d.book_receipt_number || null, method: d.method || null, party: d.party || null,
      mrn: d.mrn || null, item: d.item || null, clinic: d.clinic || null, doctor: d.doctor || null,
      actor: d.actor || null, approver: d.approver || null, shiftId: d.shift_id || null,
      attachmentName: d.attachment_name || null
    };
  });

  const totals = { invoices: 0, otherIncome: 0, refunds: 0, expenses: 0, deposits: 0, variances: 0, other: 0 };
  for (const l of lines) totals[l.category] = round(totals[l.category] + l.debit - l.credit);

  // Collections by method include card and transfer, which never pass through the cash account
  const range = [branchOf(user), period.from, period.to];
  const { rows: collected } = await getPool().query(
    `SELECT method, amount, actor FROM (
       SELECT p.method, CASE WHEN p.kind = 'refund' THEN -p.amount ELSE p.amount END AS amount,
              u.full_name AS actor, p.created_at, p.branch_id
         FROM payments p LEFT JOIN users u ON u.id = p.created_by
       UNION ALL
       SELECT r.method, r.amount, u.full_name, r.created_at, r.branch_id
         FROM other_receipts r JOIN users u ON u.id = r.received_by
     ) c
     WHERE branch_id = $1 AND ($2::date IS NULL OR created_at >= $2::date)
       AND ($3::date IS NULL OR created_at < $3::date + 1)`, range);

  const { rows: variances } = await getPool().query(
    `SELECT u.full_name AS name,
            COUNT(*) FILTER (WHERE s.variance < 0 OR s.opening_variance < 0)::int AS shortages,
            COUNT(*) FILTER (WHERE s.variance > 0 OR s.opening_variance > 0)::int AS surpluses,
            SUM(COALESCE(s.variance, 0) + s.opening_variance) AS net
       FROM shifts s JOIN users u ON u.id = s.user_id
      WHERE s.branch_id = $1 AND ($2::date IS NULL OR s.opened_at >= $2::date)
        AND ($3::date IS NULL OR s.opened_at < $3::date + 1)
        AND (COALESCE(s.variance, 0) <> 0 OR s.opening_variance <> 0)
      GROUP BY u.full_name ORDER BY net`, range);

  const [{ rows: [drawer] }, ledgerNow] = await Promise.all([
    getPool().query(
      `SELECT (${BRANCH_CASH_SQL}) AS balance,
              ${UNBOOKED_FLOAT_SQL} AS first_float`,
      [branchOf(user)]),
    ledger.accountStatement(ledger.Accounts.CASH, {}, user)
  ]);
  const cashInvoices = lines.filter((l) => l.category === 'invoices');
  return {
    ...base, lines, totals,
    byMethod: groupBy(collected, 'method', (r) => Number(r.amount)),
    byCashier: groupBy(collected, 'actor', (r) => Number(r.amount)),
    byClinic: groupBy(cashInvoices, 'clinic', (l) => l.debit),
    variances: variances.map((v) => ({ ...v, net: Number(v.net) })),
    reconciliation: {
      drawer: Number(drawer.balance), ledger: ledgerNow.closingBalance, firstFloat: Number(drawer.first_float),
      difference: round(Number(drawer.balance) - ledgerNow.closingBalance - Number(drawer.first_float))
    }
  };
}

async function entryDetail(entryId, user) {
  const { rows: [entry] } = await getPool().query(
    `SELECT e.*, u.full_name AS created_by_name FROM journal_entries e LEFT JOIN users u ON u.id = e.created_by
      WHERE e.id = $1 AND e.branch_id = $2`, [entryId, branchOf(user)]);
  if (!entry) throw new AppError(ErrorCodes.NOT_FOUND, 'القيد غير موجود', 404);
  const entity = { payment: 'payment', other_income: 'other_receipt', cash_expense: 'cash_expense_request',
    cash_deposit: 'cash_deposit', shift_variance: 'shift' }[entry.reference_type];
  const [{ rows: lines }, { rows: history }] = await Promise.all([
    getPool().query(
      `SELECT l.account_code, a.name_ar, l.debit, l.credit FROM journal_lines l
         JOIN chart_of_accounts a ON a.code = l.account_code WHERE l.entry_id = $1 ORDER BY l.debit DESC`, [entryId]),
    getPool().query(
      `SELECT a.action, a.created_at, u.full_name AS actor FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
        WHERE a.entity = $1 AND a.entity_id = $2 ORDER BY a.id`, [entity || '', String(entry.reference_id)])
  ]);
  return {
    entryNumber: entry.entry_number, createdAt: entry.created_at, createdBy: entry.created_by_name,
    lines: lines.map((l) => ({ code: l.account_code, name: l.name_ar, debit: Number(l.debit), credit: Number(l.credit) })),
    history: history.map((h) => ({ action: h.action, at: h.created_at, actor: h.actor }))
  };
}

async function shiftReport(shiftId, user) {
  const { rows: [s] } = await getPool().query(
    `SELECT s.*, u.full_name AS user_name, c.full_name AS closed_by_name, h.full_name AS handover_from_name
       FROM shifts s JOIN users u ON u.id = s.user_id
       LEFT JOIN users c ON c.id = s.closed_by LEFT JOIN users h ON h.id = s.handover_from_user_id
      WHERE s.id = $1 AND s.branch_id = $2`, [shiftId, branchOf(user)]);
  const mayReview = (user.roles || []).some((r) => ['super_admin', 'cashier_supervisor', 'accountant', 'financial_director'].includes(r));
  if (!s || (!mayReview && s.user_id !== user.id)) throw new AppError(ErrorCodes.NOT_FOUND, 'الوردية غير موجودة', 404);
  const { rows: [m] } = await getPool().query(
    `SELECT
       COALESCE((SELECT SUM(amount) FROM payments WHERE shift_id = $1 AND method = 'cash' AND kind = 'payment'), 0) AS invoices,
       COALESCE((SELECT SUM(amount) FROM payments WHERE shift_id = $1 AND method = 'cash' AND kind = 'refund'), 0) AS refunds,
       COALESCE((SELECT SUM(amount) FROM other_receipts WHERE shift_id = $1 AND method = 'cash'), 0) AS other_income,
       COALESCE((SELECT SUM(amount) FROM cash_expense_requests WHERE paid_shift_id = $1 AND status = 'approved'), 0) AS expenses,
       COALESCE((SELECT SUM(amount) FROM cash_deposits WHERE shift_id = $1), 0) AS deposits,
       COALESCE((SELECT SUM(CASE WHEN kind = 'deposit' THEN amount ELSE -amount END) FROM patient_deposits
                  WHERE shift_id = $1 AND method = 'cash'), 0) AS patient_advances,
       COALESCE((SELECT SUM(amount) FROM payments WHERE shift_id = $1 AND method IN ('card', 'transfer') AND kind = 'payment'), 0)
         + COALESCE((SELECT SUM(amount) FROM other_receipts WHERE shift_id = $1 AND method <> 'cash'), 0) AS non_cash`,
    [shiftId]);
  const expected = s.status === 'closed' ? s.expected_balance : (await getPool().query(EXPECTED_SQL, [shiftId])).rows[0].expected;
  return {
    id: s.id, status: s.status, userName: s.user_name, closedByName: s.closed_by_name,
    handoverFromName: s.handover_from_name, openedAt: s.opened_at, closedAt: s.closed_at,
    opening: Number(s.opening_balance), openingVariance: Number(s.opening_variance), openingReason: s.opening_variance_reason,
    openingCounts: s.opening_counts, invoices: Number(m.invoices), refunds: Number(m.refunds),
    otherIncome: Number(m.other_income), expenses: Number(m.expenses), deposits: Number(m.deposits),
    patientAdvances: Number(m.patient_advances),
    nonCash: Number(m.non_cash), expected: Number(expected),
    closing: s.closing_balance === null ? null : Number(s.closing_balance),
    variance: s.variance === null ? null : Number(s.variance),
    closingReason: s.closing_variance_reason, closingCounts: s.closing_counts
  };
}

module.exports = { statement, entryDetail, shiftReport, today };
