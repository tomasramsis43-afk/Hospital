/**
 * Finance reports and controls built on the journal:
 * - balance sheet (as of a date) and cash-flow statement (direct method)
 * - accounting period closing and reopening
 * - paying the medical-team fees that completed surgeries accrue in account 2400
 * - invoiced revenue by doctor or by specialty
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { businessToday } = require('../../core/time/businessDay');
const { hasPermission } = require('../../../../../packages/shared/roles');
const ledger = require('./ledger.service');

const branchOf = (user) => user?.branchId || 1;
const num = (v) => Number(Money.normalize(v));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Cash and cash equivalents: the cashier box, the main safe (1110, added with the treasury) and the bank.
const CASH_CODES = [ledger.Accounts.CASH, '1110', ledger.Accounts.BANK];
const TEAM_FEES = '2400';

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المحاسبة تحتاج قاعدة بيانات', 503);
}
const bad = (msg) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400);
function validDate(value, label) {
  if (value == null || value === '') return null;
  if (!DATE.test(String(value)) || Number.isNaN(Date.parse(value))) throw bad(`${label} غير صالح (YYYY-MM-DD)`);
  return String(value);
}
const today = () => businessToday();

// ---------------------------------------------------------------- balance sheet

async function balanceSheet({ asOf } = {}, user) {
  requireDb();
  const to = validDate(asOf, 'التاريخ') || today();
  const tb = await ledger.trialBalance({ to }, user);
  const side = (type, sign) => tb.accounts.filter((a) => a.type === type)
    .map((a) => ({ code: a.code, nameAr: a.nameAr, amount: num(sign * (a.debit - a.credit)) }));
  const assets = side('asset', 1);
  const liabilities = side('liability', -1);
  const equity = side('equity', -1);
  const revenue = tb.accounts.filter((a) => a.type === 'revenue').reduce((s, a) => s + (a.credit - a.debit), 0);
  const expense = tb.accounts.filter((a) => a.type === 'expense').reduce((s, a) => s + (a.debit - a.credit), 0);
  const sum = (rows) => rows.reduce((s, r) => s + r.amount, 0);
  // Revenue and expense are not closed into equity, so their net shows as current earnings.
  const currentEarnings = num(revenue - expense);
  const totalAssets = num(sum(assets));
  const totalLiabilities = num(sum(liabilities));
  const totalEquity = num(sum(equity) + currentEarnings);
  return {
    asOf: to, assets, liabilities, equity, currentEarnings, totalAssets, totalLiabilities, totalEquity,
    balanced: Math.abs(totalAssets - (totalLiabilities + totalEquity)) < 0.02
  };
}

// ---------------------------------------------------------------- cash flow

async function cashFlow({ from, to } = {}, user) {
  requireDb();
  const start = validDate(from, 'تاريخ البداية');
  const end = validDate(to, 'تاريخ النهاية') || today();
  if (!start) throw bad('تاريخ البداية مطلوب');
  if (start > end) throw bad('تاريخ البداية بعد النهاية');
  const branchId = branchOf(user);
  return withUserContext(user, async (client) => {
    const { rows: [open] } = await client.query(
      `SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS v
         FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
        WHERE e.status = 'posted' AND e.branch_id = $1 AND l.account_code = ANY($2) AND e.entry_date < $3::date`,
      [branchId, CASH_CODES, start]);
    // Every non-cash line of an entry that moved cash. Its credit minus debit is that account's
    // share of the cash change, so the shares of one entry add up to the entry's net cash.
    const { rows } = await client.query(
      `WITH moved AS (
         SELECT e.id FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
          WHERE e.status = 'posted' AND e.branch_id = $1 AND e.entry_date BETWEEN $3::date AND $4::date
            AND l.account_code = ANY($2)
          GROUP BY e.id HAVING SUM(l.debit - l.credit) <> 0)
       SELECT l.entry_id, l.account_code, c.name_ar, c.account_type, (l.credit - l.debit)::text AS effect
         FROM moved m
         JOIN journal_lines l ON l.entry_id = m.id
         JOIN chart_of_accounts c ON c.code = l.account_code
        WHERE NOT (l.account_code = ANY($2))`,
      [branchId, CASH_CODES, start, end]);

    const financingEntries = new Set(rows.filter((r) => r.account_type === 'equity').map((r) => r.entry_id));
    const sections = {
      operating: { inflows: 0, outflows: 0, accounts: new Map() },
      financing: { inflows: 0, outflows: 0, accounts: new Map() }
    };
    for (const r of rows) {
      const sec = sections[financingEntries.has(r.entry_id) ? 'financing' : 'operating'];
      const v = Number(r.effect);
      if (v > 0) sec.inflows += v; else sec.outflows += -v;
      const acc = sec.accounts.get(r.account_code) || { code: r.account_code, nameAr: r.name_ar, amount: 0 };
      acc.amount += v;
      sec.accounts.set(r.account_code, acc);
    }
    const finish = (sec) => ({
      inflows: num(sec.inflows), outflows: num(sec.outflows), net: num(sec.inflows - sec.outflows),
      accounts: [...sec.accounts.values()].map((a) => ({ ...a, amount: num(a.amount) })).sort((a, b) => a.code.localeCompare(b.code))
    });
    const operating = finish(sections.operating);
    const financing = finish(sections.financing);
    const netChange = num(operating.net + financing.net);
    const opening = num(open.v);
    return { from: start, to: end, opening, operating, financing, netChange, closing: num(opening + netChange) };
  });
}

// ---------------------------------------------------------------- period closing

async function listPeriods(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT p.period_year, p.period_month, p.status, p.closed_at, p.reopened_at, p.reopen_reason,
              cu.full_name AS closed_by_name, ru.full_name AS reopened_by_name
         FROM accounting_periods p
         LEFT JOIN users cu ON cu.id = p.closed_by
         LEFT JOIN users ru ON ru.id = p.reopened_by
        WHERE p.branch_id = $1 ORDER BY p.period_year DESC, p.period_month DESC`, [branchOf(user)]);
    return rows.map((r) => ({
      year: r.period_year, month: r.period_month, status: r.status,
      closedAt: r.closed_at, closedBy: r.closed_by_name, reopenedAt: r.reopened_at,
      reopenedBy: r.reopened_by_name, reopenReason: r.reopen_reason
    }));
  });
}

function parsePeriod({ year, month }) {
  const y = Number(year); const m = Number(month);
  if (!Number.isInteger(y) || y < 2000 || y > 2100 || !Number.isInteger(m) || m < 1 || m > 12) {
    throw bad('سنة وشهر صالحان مطلوبان');
  }
  return { y, m };
}

async function closePeriod(data, user) {
  requireDb();
  const { y, m } = parsePeriod(data);
  const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  if (lastDay >= today()) throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إقفال شهر لم ينتهِ بعد', 409);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO accounting_periods (branch_id, period_year, period_month, status, closed_by, closed_at)
       VALUES ($1, $2, $3, 'closed', $4, NOW())
       ON CONFLICT (branch_id, period_year, period_month) DO UPDATE
         SET status = 'closed', closed_by = $4, closed_at = NOW()
       WHERE accounting_periods.status = 'open'
       RETURNING period_year`,
      [branchOf(user), y, m, user?.id ?? null]);
    if (!rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'الفترة مقفلة بالفعل', 409);
    await audit.record(client, { user, action: 'accounting.period_close', entity: 'accounting_period', entityId: `${y}-${m}`, after: { year: y, month: m } });
    return { year: y, month: m, status: 'closed' };
  }, user);
}

async function reopenPeriod(data, user) {
  requireDb();
  const { y, m } = parsePeriod(data);
  const reason = String(data.reason || '').trim().slice(0, 500);
  if (reason.length < 3) throw bad('سبب إعادة الفتح مطلوب');
  // A closed month is reopened by the financial director, and not by whoever closed it (F-GL-04):
  // otherwise one accountant can close, reopen, back-post and close again with no second eye.
  if (!hasPermission(user?.roles || [], 'period:reopen') && !(user?.tempPermissions || []).includes('period:reopen')) {
    throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'إعادة فتح فترة مقفلة للمدير المالي فقط', 403);
  }
  return withTransaction(async (client) => {
    const { rows: [period] } = await client.query(
      'SELECT closed_by FROM accounting_periods WHERE branch_id = $1 AND period_year = $2 AND period_month = $3 FOR UPDATE',
      [branchOf(user), y, m]);
    if (period && period.closed_by != null && Number(period.closed_by) === Number(user?.id)
        && !(user?.roles || []).includes('super_admin')) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يعيد فتح الفترة من أقفلها؛ يعيد فتحها مسؤول آخر', 403);
    }
    const { rows } = await client.query(
      `UPDATE accounting_periods SET status = 'open', reopened_by = $4, reopened_at = NOW(), reopen_reason = $5
        WHERE branch_id = $1 AND period_year = $2 AND period_month = $3 AND status = 'closed'
        RETURNING period_year`,
      [branchOf(user), y, m, user?.id ?? null, reason]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'لا توجد فترة مقفلة بهذا التاريخ', 404);
    await audit.record(client, { user, action: 'accounting.period_reopen', entity: 'accounting_period', entityId: `${y}-${m}`, after: { reason } });
    return { year: y, month: m, status: 'open' };
  }, user);
}

// ---------------------------------------------------------------- team fees

const OWED_SQL = `
  SELECT u.id AS user_id, u.full_name, COALESCE(f.owed, 0) AS owed, COALESCE(p.paid, 0) AS paid
    FROM users u
    LEFT JOIN (SELECT t.user_id, SUM(t.fee) AS owed
                 FROM surgery_team t JOIN surgeries s ON s.id = t.surgery_id
                WHERE s.status = 'completed' AND s.branch_id = $1 GROUP BY t.user_id) f ON f.user_id = u.id
    LEFT JOIN (SELECT user_id, SUM(amount) AS paid FROM team_fee_payments WHERE branch_id = $1 GROUP BY user_id) p ON p.user_id = u.id
   WHERE (COALESCE(f.owed, 0) > 0 OR COALESCE(p.paid, 0) > 0)`;

async function teamFeeBalances(user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(`${OWED_SQL} ORDER BY u.full_name`, [branchOf(user)]);
    return rows.map((r) => ({
      userId: r.user_id, fullName: r.full_name, owed: num(r.owed), paid: num(r.paid), balance: num(r.owed - r.paid)
    }));
  });
}

async function payTeamFee({ userId, amount, method = 'cash', note = '' } = {}, user) {
  requireDb();
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) throw bad('الموظف مطلوب');
  if (!['cash', 'bank'].includes(method)) throw bad('طريقة الدفع غير صالحة');
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(String(amount)) || Number(amount) <= 0) throw bad('مبلغ غير صالح');
  const pay = Money.normalize(amount);
  return withTransaction(async (client) => {
    // Lock the payee so two requests cannot overpay together.
    const { rows: locked } = await client.query('SELECT id, full_name FROM users WHERE id = $1 FOR UPDATE', [uid]);
    if (!locked[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    const { rows } = await client.query(`${OWED_SQL} AND u.id = $2`, [branchOf(user), uid]);
    const balance = rows[0] ? Money.subtract(Money.normalize(rows[0].owed), Money.normalize(rows[0].paid)) : '0.00';
    if (Money.compare(pay, balance) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, `المبلغ أكبر من المستحق (${balance})`, 409);
    }
    // F-CASH-05: a cash fee leaves the main safe (1110), like salaries and loans. Crediting the cashier
    // drawer account (1100) outside any shift took money from no drawer and split 1100 from the drawers.
    const fund = method === 'cash' ? '1110' : ledger.Accounts.BANK;
    await ledger.assertFunds(client, fund, pay, branchOf(user));
    const journal = await ledger.postBalancedJournal(client, {
      description: `صرف أتعاب فريق طبي - ${locked[0].full_name}`,
      lines: [
        { accountCode: TEAM_FEES, debit: pay, memo: 'سداد مستحقات الفريق الطبي' },
        { accountCode: fund, credit: pay, memo: method === 'cash' ? 'من الخزنة الرئيسية' : 'من البنك' }
      ],
      branchId: branchOf(user), createdBy: user?.id, referenceType: 'team_fee_payment', referenceId: uid
    });
    const { rows: [row] } = await client.query(
      `INSERT INTO team_fee_payments (user_id, amount, method, note, journal_entry_id, branch_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id, created_at`,
      [uid, pay, method, String(note || '').slice(0, 300) || null, journal?.id ?? null, branchOf(user), user?.id ?? null]);
    await audit.record(client, { user, action: 'accounting.team_fee_pay', entity: 'team_fee_payment', entityId: row.id, after: { userId: uid, amount: pay, method } });
    return { id: row.id, userId: uid, amount: Number(pay), method, journal: journal?.entryNumber || null, remaining: num(Money.subtract(balance, pay)) };
  }, user);
}

// ---------------------------------------------------------------- revenue breakdown

async function revenueBreakdown({ by = 'doctor', from, to } = {}, user) {
  requireDb();
  if (!['doctor', 'specialty'].includes(by)) throw bad('التجميع يكون حسب الطبيب أو التخصص');
  const params = [branchOf(user)];
  let filter = '';
  const start = validDate(from, 'تاريخ البداية');
  const end = validDate(to, 'تاريخ النهاية');
  if (start) { params.push(start); filter += ` AND i.created_at >= $${params.length}::date`; }
  if (end) { params.push(end); filter += ` AND i.created_at < ($${params.length}::date + 1)`; }
  // A visit names its doctor as a user account or, since HR doctors, as an employee record.
  const key = by === 'doctor'
    ? "COALESCE(emp.full_name, u.full_name, 'غير محدد')"
    : "COALESCE(NULLIF(v.specialty, ''), 'غير محدد')";
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT ${key} AS name, COUNT(*)::int AS invoices,
              COALESCE(SUM(i.total), 0)::text AS invoiced, COALESCE(SUM(i.paid_amount), 0)::text AS paid,
              COALESCE(SUM(i.company_share), 0)::text AS company_share,
              COALESCE(SUM(i.credited_amount), 0)::text AS credited,
              COALESCE(SUM(${INVOICE_DUE_SQL}) FILTER (WHERE ${ISSUED_INVOICE_SQL}), 0)::text AS outstanding
         FROM invoices i
         LEFT JOIN visits v ON v.id = i.visit_id
         LEFT JOIN users u ON u.id = v.doctor_id
         LEFT JOIN employees emp ON emp.id = v.doctor_employee_id
        WHERE i.branch_id = $1 AND i.status IN ('approved', 'partial', 'paid') ${filter}
        GROUP BY 1 ORDER BY SUM(i.total) DESC, 1`, params);
    const items = rows.map((r) => ({
      name: r.name, invoices: r.invoices, invoiced: num(r.invoiced), paid: num(r.paid),
      // F-RPT-01: what is still owed is the receivable the books carry (1300): patient share less credit
      // notes and payments plus unsettled company shares, not total less paid.
      companyShare: num(r.company_share), credited: num(r.credited), outstanding: num(r.outstanding)
    }));
    return { by, from: start, to: end, items, totalInvoiced: num(items.reduce((s, i) => s + i.invoiced, 0)) };
  });
}

// ---------------------------------------------------------------- reconciliation (F-REC-01..05)

// What patients and insurers still owe on issued invoices: the patient share less credit notes and
// payments, plus company shares no paid claim has settled. Pharmacy credit sales are added after.
const INVOICE_DUE_SQL = `(COALESCE(i.patient_share, i.total) - i.credited_amount - i.paid_amount
           + CASE WHEN EXISTS (SELECT 1 FROM insurance_claim_items ci JOIN insurance_claims c ON c.id = ci.claim_id
                                WHERE ci.invoice_id = i.id AND c.status = 'paid')
                  THEN 0 ELSE COALESCE(i.company_share, 0) END)`;
// An invoice is a receivable once its issue is booked; drafts, returned and voided invoices are not.
// An invoice booked on sending and taken out again ('invoice_unissue', migration 0083) is not booked
// until the treasury approves it, so the issue entries are counted net of those.
const BOOKED_INVOICE_SQL = `(SELECT COUNT(*) FILTER (WHERE je.reference_type = 'invoice_issue')
              - COUNT(*) FILTER (WHERE je.reference_type = 'invoice_unissue')
         FROM journal_entries je WHERE je.reference_id = i.id::text AND je.status = 'posted'
          AND je.reference_type IN ('invoice_issue', 'invoice_unissue')) > 0`;
const ISSUED_INVOICE_SQL = `i.status <> 'voided' AND ${BOOKED_INVOICE_SQL}`;
const OPEN_INVOICES_SQL = `SELECT COALESCE(SUM(${INVOICE_DUE_SQL}), 0) FROM invoices i WHERE i.branch_id = $1 AND ${ISSUED_INVOICE_SQL}`;

const RECONCILIATIONS = [
  { key: 'cash', account: '1100', label: 'النقدية في الأدراج', sign: 1,
    documents: () => require('../cashier/cashier.service').BRANCH_CASH_SQL },
  { key: 'inventory', account: '1400', label: 'المخزون بالتكلفة', sign: 1,
    documents: () => `SELECT COALESCE(SUM(l.quantity * l.unit_cost), 0) FROM inventory_lots l
                        JOIN inventory_items i ON i.id = l.item_id WHERE i.branch_id = $1` },
  { key: 'receivables', account: '1300', label: 'الفواتير المفتوحة وبيع الصيدلية الآجل', sign: 1,
    documents: () => `(${OPEN_INVOICES_SQL})
      + (SELECT COALESCE(SUM(total - paid_amount), 0) FROM pharmacy_sales
          WHERE branch_id = $1 AND payment_method = 'credit' AND status = 'completed')` },
  { key: 'doctors', account: '2440', label: 'أرصدة كشوف حساب الأطباء', sign: -1,
    documents: () => 'SELECT COALESCE(SUM(credit - debit), 0) FROM doctor_account_entries WHERE branch_id = $1' },
  { key: 'providers', account: '2450', label: 'المستحق لموردي الخدمات', sign: -1,
    documents: () => `SELECT COALESCE((SELECT SUM(ii.cost_released) FROM invoice_items ii JOIN invoices i ON i.id = ii.invoice_id
                                        WHERE i.branch_id = $1 AND ii.provider_id IS NOT NULL), 0)
                           - COALESCE((SELECT SUM(e.amount) FROM cash_expense_requests e
                                        WHERE e.branch_id = $1 AND e.provider_id IS NOT NULL AND e.status = 'approved'), 0)` },
  { key: 'advances', account: '2460', label: 'أرصدة الدفعات المقدمة من المرضى', sign: -1,
    documents: () => `SELECT ${require('../billing/deposits.service').BRANCH_BALANCE_SQL}` },
  { key: 'suppliers', account: '2100', label: 'فواتير الموردين ومشتريات الصيدلية غير المسددة', sign: -1,
    documents: () => `(SELECT COALESCE(SUM(total - paid_amount), 0) FROM pharmacy_purchases WHERE branch_id = $1)
      + (SELECT COALESCE(SUM(total - paid_amount), 0) FROM supplier_invoices
          WHERE branch_id = $1 AND posted_at IS NOT NULL AND status <> 'voided')` }
];

/**
 * Daily reconciliation: each control account in the books next to the documents it summarises, and the
 * difference. Management reports read documents; this is where they are proved against the ledger.
 * Liabilities are shown as positive amounts owed (sign -1 turns the credit balance around).
 */
async function reconciliation(user) {
  requireDb();
  const branchId = branchOf(user);
  return withUserContext(user, async (client) => {
    const items = [];
    for (const r of RECONCILIATIONS) {
      const { rows: [row] } = await client.query(
        `SELECT ((SELECT COALESCE(SUM(l.debit - l.credit), 0) FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
                   WHERE e.branch_id = $1 AND e.status = 'posted' AND l.account_code = $2) * $3)::numeric(14,2)::text AS book,
                (${r.documents()})::numeric(14,2)::text AS documents`, [branchId, r.account, r.sign]);
      const difference = Money.subtract(row.book, row.documents);
      items.push({ key: r.key, account: r.account, label: r.label, book: num(row.book), documents: num(row.documents),
        difference: num(difference), reconciled: Money.compare(difference, '0') === 0 });
    }
    return { branchId, asOf: new Date().toISOString(), items, reconciled: items.every((i) => i.reconciled) };
  });
}

module.exports = {
  INVOICE_DUE_SQL, ISSUED_INVOICE_SQL, reconciliation, balanceSheet, cashFlow, listPeriods, closePeriod, reopenPeriod, teamFeeBalances, payTeamFee, revenueBreakdown
};
