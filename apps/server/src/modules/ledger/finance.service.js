/**
 * Finance reports and controls built on the journal:
 * - balance sheet (as of a date) and cash-flow statement (direct method)
 * - accounting period closing / reopening
 * - paying the medical-team fees that completed surgeries accrue in account 2400
 * - invoiced revenue by doctor or specialty
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const ledger = require('./ledger.service');

const branchOf = (user) => user?.branchId || 1;
const num = (v) => Number(Money.normalize(v));
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const CASH_CODES = [ledger.Accounts.CASH, ledger.Accounts.BANK];

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المحاسبة تحتاج قاعدة بيانات', 503);
}
function validDate(value, label) {
  if (value == null || value === '') return null;
  if (!DATE.test(String(value)) || Number.isNaN(Date.parse(value))) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `${label} غير صالح (YYYY-MM-DD)`, 400);
  }
  return String(value);
}
const today = () => new Date().toLocaleDateString('en-CA');

// ---------------------------------------------------------------- balance sheet

async function balanceSheet({ asOf } = {}, user) {
  requireDb();
  const to = validDate(asOf, 'التاريخ') || today();
  const tb = await ledger.trialBalance({ to }, user);
  const side = (type, sign) => tb.accounts.filter((a) => a.type === type).map((a) => ({
    code: a.code, nameAr: a.nameAr, amount: num(sign * (a.debit - a.credit))
  }));
  const assets = side('asset', 1);
  const liabilities = side('liability', -1);
  const equity = side('equity', -1);
  const revenue = tb.accounts.filter((a) => a.type === 'revenue').reduce((s, a) => s + (a.credit - a.debit), 0);
  const expense = tb.accounts.filter((a) => a.type === 'expense').reduce((s, a) => s + (a.debit - a.credit), 0);
  const sum = (rows) => rows.reduce((s, r) => s + r.amount, 0);
  // Revenue and expense are not closed into equity yet, so their net shows as current earnings.
  const currentEarnings = num(revenue - expense);
  const totalAssets = num(sum(assets));
  const totalLiabilities = num(sum(liabilities));
  const totalEquity = num(sum(equity) + currentEarnings);
  return {
    asOf: to, assets, liabilities, equity, currentEarnings,
    totalAssets, totalLiabilities, totalEquity,
    balanced: Math.abs(totalAssets - (totalLiabilities + totalEquity)) < 0.02
  };
}

// ---------------------------------------------------------------- cash flow

async function cashFlow({ from, to } = {}, user) {
  requireDb();
  const start = validDate(from, 'تاريخ البداية');
  const end = validDate(to, 'تاريخ النهاية') || today();
  if (!start) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ البداية مطلوب', 400);
  if (start > end) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ البداية بعد النهاية', 400);
  const branchId = branchOf(user);
  const pool = getPool();

  const { rows: [open] } = await pool.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::text AS v
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.status = 'posted' AND e.branch_id = $1 AND l.account_code = ANY($2) AND e.entry_date < $3::date`,
    [branchId, CASH_CODES, start]);

  // Every non-cash line of an entry that moved cash. Its credit-minus-debit is that account's
  // share of the cash change, so the shares of one entry add up to the entry's net cash.
  const { rows } = await pool.query(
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
}

// ---------------------------------------------------------------- period closing

async function listPeriods(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT period_year, period_month, status, closed_at, reopened_at, reopen_reason
       FROM accounting_periods WHERE branch_id = $1 ORDER BY period_year DESC, period_month DESC`, [branchOf(user)]);
  return rows.map((r) => ({
    year: r.period_year, month: r.period_month, status: r.status,
    closedAt: r.closed_at, reopenedAt: r.reopened_at, reopenReason: r.reopen_reason
  }));
}

function parsePeriod({ year, month }) {
  const y = Number(year); const m = Number(month);
  if (!Number.isInteger(y) || y < 2000 || y > 2100 || !Number.isInteger(m) || m < 1 || m > 12) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سنة وشهر صالحان مطلوبان', 400);
  }
  return { y, m };
}

async function closePeriod(data, user) {
  requireDb();
  const { y, m } = parsePeriod(data);
  const lastDay = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  if (lastDay >= today()) {
    throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إقفال شهر لم ينتهِ بعد', 409);
  }
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO accounting_periods (branch_id, period_year, period_month, status, closed_by, closed_at)
       VALUES ($1,$2,$3,'closed',$4,NOW())
       ON CONFLICT (branch_id, period_year, period_month) DO UPDATE
         SET status = 'closed', closed_by = $4, closed_at = NOW()
       WHERE accounting_periods.status = 'open'
       RETURNING period_year, period_month, status`,
      [branchOf(user), y, m, user?.id ?? null]);
    if (!rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'الفترة مقفلة بالفعل', 409);
    await audit.record(client, { user, action: 'accounting.period_close', entity: 'accounting_period', entityId: `${y}-${m}`, after: { year: y, month: m } });
    return { year: y, month: m, status: 'closed' };
  }, user);
}

async function reopenPeriod(data, user) {
  requireDb();
  const { y, m } = parsePeriod(data);
  const reason = String(data.reason || '').trim();
  if (reason.length < 3) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب إعادة الفتح مطلوب', 400);
  return withTransaction(async (client) => {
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
  SELECT u.id AS user_id, u.full_name,
         COALESCE(f.owed, 0) AS owed, COALESCE(p.paid, 0) AS paid
    FROM users u
    LEFT JOIN (SELECT t.user_id, SUM(t.fee) AS owed
                 FROM surgery_team t JOIN surgeries s ON s.id = t.surgery_id
                WHERE s.status = 'completed' AND s.branch_id = $1 GROUP BY t.user_id) f ON f.user_id = u.id
    LEFT JOIN (SELECT user_id, SUM(amount) AS paid FROM team_fee_payments WHERE branch_id = $1 GROUP BY user_id) p ON p.user_id = u.id
   WHERE (COALESCE(f.owed, 0) > 0 OR COALESCE(p.paid, 0) > 0)`;

async function teamFeeBalances(user) {
  requireDb();
  const { rows } = await getPool().query(`${OWED_SQL} ORDER BY u.full_name`, [branchOf(user)]);
  return rows.map((r) => ({
    userId: r.user_id, fullName: r.full_name,
    owed: num(r.owed), paid: num(r.paid), balance: num(r.owed - r.paid)
  }));
}

async function payTeamFee({ userId, amount, method = 'cash', note = '' }, user) {
  requireDb();
  const uid = Number(userId);
  if (!Number.isInteger(uid) || uid <= 0) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الموظف مطلوب', 400);
  if (!['cash', 'bank'].includes(method)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'طريقة الدفع غير صالحة', 400);
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(String(amount)) || Number(amount) <= 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'مبلغ غير صالح', 400);
  }
  const pay = Money.normalize(amount);
  return withTransaction(async (client) => {
    // Serialise payments to the same person so two requests cannot overpay together.
    const { rows: locked } = await client.query('SELECT id FROM users WHERE id = $1 AND branch_id = $2 FOR UPDATE', [uid, branchOf(user)]);
    if (!locked[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود', 404);
    const { rows } = await client.query(`${OWED_SQL} AND u.id = $2`, [branchOf(user), uid]);
    const balance = rows[0] ? Number(rows[0].owed) - Number(rows[0].paid) : 0;
    if (Number(pay) > balance + 0.001) {
      throw new AppError(ErrorCodes.CONFLICT, `المبلغ أكبر من المستحق (${Money.normalize(balance)})`, 409);
    }
    const journal = await ledger.postBalancedJournal(client, {
      description: `صرف أتعاب فريق طبي - موظف ${uid}`,
      lines: [
        { accountCode: '2400', debit: pay, memo: 'سداد مستحقات الفريق الطبي' },
        { accountCode: ledger.accountForMethod(method), credit: pay, memo: method === 'cash' ? 'من الصندوق' : 'من البنك' }
      ],
      branchId: branchOf(user), createdBy: user?.id, referenceType: 'team_fee_payment', referenceId: uid
    });
    const { rows: [row] } = await client.query(
      `INSERT INTO team_fee_payments (user_id, amount, method, note, journal_entry_id, branch_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [uid, pay, method, String(note).slice(0, 300), journal?.id ?? null, branchOf(user), user?.id ?? null]);
    await audit.record(client, { user, action: 'accounting.team_fee_pay', entity: 'team_fee_payment', entityId: row.id, after: { userId: uid, amount: pay, method } });
    return { id: row.id, userId: uid, amount: Number(pay), method, journal: journal?.entryNumber || null, remaining: num(balance - Number(pay)) };
  }, user);
}

// ---------------------------------------------------------------- revenue breakdown

async function revenueBreakdown({ by = 'doctor', from, to } = {}, user) {
  requireDb();
  if (!['doctor', 'specialty'].includes(by)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'by يجب أن يكون doctor أو specialty', 400);
  const params = [branchOf(user)];
  let filter = '';
  const start = validDate(from, 'تاريخ البداية'); const end = validDate(to, 'تاريخ النهاية');
  if (start) { params.push(start); filter += ` AND i.created_at >= $${params.length}::date`; }
  if (end) { params.push(end); filter += ` AND i.created_at < ($${params.length}::date + 1)`; }
  const key = by === 'doctor' ? "COALESCE(u.full_name, 'غير محدد')" : "COALESCE(NULLIF(v.specialty, ''), 'غير محدد')";
  const { rows } = await getPool().query(
    `SELECT ${key} AS name, COUNT(*)::int AS invoices,
            COALESCE(SUM(i.total),0)::text AS invoiced, COALESCE(SUM(i.paid_amount),0)::text AS paid,
            COALESCE(SUM(i.company_share),0)::text AS company_share
       FROM invoices i
       LEFT JOIN visits v ON v.id = i.visit_id
       LEFT JOIN users u ON u.id = v.doctor_id
      WHERE i.branch_id = $1 AND i.status <> 'voided' ${filter}
      GROUP BY 1 ORDER BY SUM(i.total) DESC, 1`, params);
  const items = rows.map((r) => ({
    name: r.name, invoices: r.invoices, invoiced: num(r.invoiced), paid: num(r.paid),
    companyShare: num(r.company_share), outstanding: num(Number(r.invoiced) - Number(r.paid))
  }));
  return { by, from: start, to: end, items, totalInvoiced: num(items.reduce((s, i) => s + i.invoiced, 0)) };
}

module.exports = {
  balanceSheet, cashFlow, listPeriods, closePeriod, reopenPeriod,
  teamFeeBalances, payTeamFee, revenueBreakdown
};
