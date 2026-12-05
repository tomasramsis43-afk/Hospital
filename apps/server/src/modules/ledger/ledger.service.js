/**
 * Accounting / Ledger
 * - Legacy postEntry (cashier) maps cash/bank/revenue → chart codes
 * - Full journal vouchers, trial balance, P&L, account statement
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const Accounts = { CASH: '1100', BANK: '1200', REVENUE: '4100', AR: '1300', AP: '2100', INV: '1400', PHARM_REV: '4200' };
const LEGACY_MAP = { cash: '1100', bank: '1200', revenue: '4100' };

const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المحاسبة تحتاج قاعدة بيانات', 503);
}

const accountForMethod = (method) => (method === 'cash' ? Accounts.CASH : Accounts.BANK);

function mapCode(code) {
  return LEGACY_MAP[code] || code;
}

/** Called inside cashier payment transaction — keeps append-only ledger_entries + posts journal */
async function postEntry(client, { referenceType, referenceId, debitAccount, creditAccount, amount, description, branchId, createdBy }) {
  const debit = mapCode(debitAccount);
  const credit = mapCode(creditAccount);
  const amt = Money.normalize(amount);
  const { rows } = await client.query(
    `INSERT INTO ledger_entries (reference_type, reference_id, debit_account, credit_account, amount, description, branch_id, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [referenceType, Number(referenceId), debit, credit, amt, description || '', branchId, createdBy ?? null]);

  // Mirror into formal journal if chart exists
  try {
    const { rows: je } = await client.query(
      `INSERT INTO journal_entries (entry_number, entry_date, description, reference_type, reference_id, status, branch_id, created_by)
       VALUES ('JV' || lpad(nextval('journal_entry_seq')::text, 8, '0'), CURRENT_DATE, $1, $2, $3, 'posted', $4, $5)
       RETURNING id`,
      [description || `${referenceType} #${referenceId}`, referenceType, String(referenceId), branchId, createdBy ?? null]);
    await client.query(
      `INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo) VALUES
         ($1,$2,$3,0,$5), ($1,$4,0,$3,$5)`,
      [je[0].id, debit, amt, credit, description || '']);
  } catch (_) {
    // journal tables may not exist yet during partial migrate
  }
  return rows[0];
}

async function getEntriesByReference(referenceType, referenceIds) {
  const { rows } = await getPool().query(
    'SELECT * FROM ledger_entries WHERE reference_type = $1 AND reference_id = ANY($2::int[]) ORDER BY id',
    [referenceType, referenceIds.map(Number)]);
  return rows.map((e) => ({
    id: e.id, referenceType: e.reference_type, referenceId: e.reference_id,
    debitAccount: e.debit_account, creditAccount: e.credit_account, amount: e.amount,
    description: e.description, createdAt: e.created_at
  }));
}

async function listAccounts({ includeInactive = false } = {}) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT * FROM chart_of_accounts
      WHERE ($1::boolean OR active = true)
      ORDER BY code`, [!!includeInactive]);
  return rows.map((r) => ({
    code: r.code, nameAr: r.name_ar, nameEn: r.name_en, type: r.account_type,
    parentCode: r.parent_code, isPostable: r.is_postable, active: r.active
  }));
}

async function upsertAccount(data, user) {
  requireDb();
  const { code, nameAr, nameEn = null, type, parentCode = null, isPostable = true, active = true } = data;
  if (!code || !nameAr || !type) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كود واسم ونوع الحساب مطلوبون', 400);
  const { rows } = await getPool().query(
    `INSERT INTO chart_of_accounts (code, name_ar, name_en, account_type, parent_code, is_postable, active)
     VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (code) DO UPDATE SET
       name_ar = EXCLUDED.name_ar, name_en = EXCLUDED.name_en, account_type = EXCLUDED.account_type,
       parent_code = EXCLUDED.parent_code, is_postable = EXCLUDED.is_postable, active = EXCLUDED.active
     RETURNING *`,
    [code, nameAr, nameEn, type, parentCode, !!isPostable, !!active]);
  await audit.record(getPool(), { user, action: 'accounting.account_upsert', entity: 'chart_of_accounts', entityId: code });
  const r = rows[0];
  return { code: r.code, nameAr: r.name_ar, type: r.account_type, active: r.active };
}

/**
 * Post balanced multi-line journal inside an existing transaction client.
 * lines: [{ accountCode, debit?, credit?, memo? }]
 */
/** Refuses entries dated inside a closed accounting period (null date = today). */
async function assertPeriodOpen(client, branchId, entryDate) {
  const { rows } = await client.query(
    `SELECT period_year, period_month FROM accounting_periods
      WHERE branch_id = $1 AND status = 'closed'
        AND period_year = EXTRACT(YEAR FROM COALESCE($2::date, CURRENT_DATE))::int
        AND period_month = EXTRACT(MONTH FROM COALESCE($2::date, CURRENT_DATE))::int`,
    [branchId, entryDate || null]);
  if (rows[0]) {
    throw new AppError(ErrorCodes.CONFLICT,
      `الفترة المحاسبية ${rows[0].period_year}/${rows[0].period_month} مقفلة`, 409);
  }
}

async function postBalancedJournal(client, {
  description, lines, branchId, createdBy, referenceType = null, referenceId = null, entryDate = null
}) {
  if (!client) throw new Error('client required');
  if (!lines || lines.length < 2) return null;
  let totalDebit = 0;
  let totalCredit = 0;
  const cleaned = [];
  for (const ln of lines) {
    const d = Number(Money.normalize(ln.debit || 0));
    const c = Number(Money.normalize(ln.credit || 0));
    if (d <= 0 && c <= 0) continue;
    if (d > 0 && c > 0) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سطر قيد لا يكون مدين ودائن معاً', 400);
    totalDebit += d;
    totalCredit += c;
    cleaned.push({ accountCode: ln.accountCode, debit: d, credit: c, memo: ln.memo || null });
  }
  totalDebit = Number(Money.normalize(totalDebit));
  totalCredit = Number(Money.normalize(totalCredit));
  if (cleaned.length < 2) return null;
  if (Math.abs(totalDebit - totalCredit) > 0.02) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR,
      `قيد غير متوازن: مدين ${totalDebit} ≠ دائن ${totalCredit}`, 400);
  }
  await assertPeriodOpen(client, branchId, entryDate);
  try {
    const { rows: je } = await client.query(
      `INSERT INTO journal_entries (entry_number, entry_date, description, reference_type, reference_id, status, branch_id, created_by)
       VALUES ('JV' || lpad(nextval('journal_entry_seq')::text, 8, '0'), COALESCE($1::date, CURRENT_DATE), $2, $3, $4, 'posted', $5, $6)
       RETURNING id, entry_number`,
      [entryDate, description || 'قيد', referenceType, referenceId != null ? String(referenceId) : null,
       branchId, createdBy ?? null]);
    for (const ln of cleaned) {
      await client.query(
        `INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo)
         VALUES ($1,$2,$3,$4,$5)`,
        [je[0].id, ln.accountCode, Money.normalize(ln.debit), Money.normalize(ln.credit), ln.memo]);
    }
    return { id: je[0].id, entryNumber: je[0].entry_number };
  } catch (err) {
    // Chart/journal not migrated yet
    if (err.code === '42P01') return null;
    throw err;
  }
}

async function postJournal(data, user) {
  requireDb();
  const { entryDate = null, description = '', lines = [], referenceType = null, referenceId = null } = data;
  if (!lines.length || lines.length < 2) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'القيد يحتاج سطرين على الأقل', 400);
  }
  let totalDebit = 0;
  let totalCredit = 0;
  for (const ln of lines) {
    const d = Number(ln.debit || 0);
    const c = Number(ln.credit || 0);
    if (!ln.accountCode) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حساب غير محدد', 400);
    if (d < 0 || c < 0 || (d > 0 && c > 0) || (d === 0 && c === 0)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كل سطر يجب أن يكون مدين أو دائن فقط', 400);
    }
    totalDebit += d;
    totalCredit += c;
  }
  totalDebit = Number(Money.normalize(totalDebit));
  totalCredit = Number(Money.normalize(totalCredit));
  if (Math.abs(totalDebit - totalCredit) > 0.009) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `القيد غير متوازن: مدين ${totalDebit} ≠ دائن ${totalCredit}`, 400);
  }

  return withTransaction(async (client) => {
    await assertPeriodOpen(client, branchOf(user), entryDate);
    const { rows: je } = await client.query(
      `INSERT INTO journal_entries (entry_number, entry_date, description, reference_type, reference_id, status, branch_id, created_by)
       VALUES ('JV' || lpad(nextval('journal_entry_seq')::text, 8, '0'), COALESCE($1::date, CURRENT_DATE), $2, $3, $4, 'posted', $5, $6)
       RETURNING *`,
      [entryDate, description || 'قيد يومية', referenceType, referenceId, branchOf(user), user?.id ?? null]);
    const entry = je[0];
    for (const ln of lines) {
      await client.query(
        `INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo)
         VALUES ($1,$2,$3,$4,$5)`,
        [entry.id, ln.accountCode, Money.normalize(ln.debit || 0), Money.normalize(ln.credit || 0), ln.memo || null]);
    }
    await audit.record(client, { user, action: 'accounting.journal_post', entity: 'journal_entry', entityId: entry.id,
      after: { entryNumber: entry.entry_number, totalDebit } });
    return getJournal(entry.id, user, client);
  }, user);
}

async function getJournal(id, user, client) {
  requireDb();
  const q = client || getPool();
  const { rows } = await q.query(
    `SELECT * FROM journal_entries WHERE id = $1 AND branch_id = $2`, [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'القيد غير موجود', 404);
  const e = rows[0];
  const { rows: lines } = await q.query(
    `SELECT jl.*, coa.name_ar FROM journal_lines jl
       JOIN chart_of_accounts coa ON coa.code = jl.account_code
      WHERE jl.entry_id = $1 ORDER BY jl.id`, [id]);
  return {
    id: e.id, entryNumber: e.entry_number, entryDate: e.entry_date, description: e.description,
    status: e.status, referenceType: e.reference_type, referenceId: e.reference_id, createdAt: e.created_at,
    lines: lines.map((l) => ({
      id: l.id, accountCode: l.account_code, accountName: l.name_ar,
      debit: Number(l.debit), credit: Number(l.credit), memo: l.line_memo
    })),
    totalDebit: lines.reduce((s, l) => s + Number(l.debit), 0),
    totalCredit: lines.reduce((s, l) => s + Number(l.credit), 0)
  };
}

async function listJournals({ from, to, limit = 50 } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['branch_id = $1', `status = 'posted'`];
  if (from) { params.push(from); where.push(`entry_date >= $${params.length}::date`); }
  if (to) { params.push(to); where.push(`entry_date <= $${params.length}::date`); }
  params.push(Math.min(Number(limit) || 50, 200));
  const { rows } = await getPool().query(
    `SELECT id, entry_number, entry_date, description, status, created_at
       FROM journal_entries WHERE ${where.join(' AND ')}
       ORDER BY entry_date DESC, id DESC LIMIT $${params.length}`, params);
  return rows.map((e) => ({
    id: e.id, entryNumber: e.entry_number, entryDate: e.entry_date,
    description: e.description, status: e.status, createdAt: e.created_at
  }));
}

async function trialBalance({ from, to } = {}, user) {
  requireDb();
  const branchId = branchOf(user);
  const params = [branchId];
  let dateFilter = '';
  if (from) { params.push(from); dateFilter += ` AND e.entry_date >= $${params.length}::date`; }
  if (to) { params.push(to); dateFilter += ` AND e.entry_date <= $${params.length}::date`; }

  // The entry filters (branch, status, dates) restrict the lines themselves; putting them in the
  // join condition would still sum lines of other branches, voided entries and other periods.
  const { rows } = await getPool().query(
    `SELECT coa.code, coa.name_ar, coa.account_type,
            COALESCE(SUM(jl.debit),0) AS debit, COALESCE(SUM(jl.credit),0) AS credit
       FROM chart_of_accounts coa
       LEFT JOIN (
         SELECT l.account_code, l.debit, l.credit
           FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
          WHERE e.status = 'posted' AND e.branch_id = $1 ${dateFilter}
       ) jl ON jl.account_code = coa.code
      WHERE coa.is_postable = true AND coa.active = true
      GROUP BY coa.code, coa.name_ar, coa.account_type
      HAVING COALESCE(SUM(jl.debit),0) <> 0 OR COALESCE(SUM(jl.credit),0) <> 0
      ORDER BY coa.code`, params);

  const accounts = rows.map((r) => {
    const debit = Number(r.debit);
    const credit = Number(r.credit);
    const balance = debit - credit;
    return {
      code: r.code, nameAr: r.name_ar, type: r.account_type,
      debit, credit,
      balanceDebit: balance > 0 ? balance : 0,
      balanceCredit: balance < 0 ? Math.abs(balance) : 0
    };
  });
  const totalDebit = accounts.reduce((s, a) => s + a.debit, 0);
  const totalCredit = accounts.reduce((s, a) => s + a.credit, 0);
  return {
    from: from || null, to: to || null,
    accounts,
    totalDebit: Number(Money.normalize(totalDebit)),
    totalCredit: Number(Money.normalize(totalCredit)),
    balanced: Math.abs(totalDebit - totalCredit) < 0.02
  };
}

async function incomeStatement({ from, to } = {}, user) {
  requireDb();
  const tb = await trialBalance({ from, to }, user);
  const revenues = tb.accounts.filter((a) => a.type === 'revenue');
  const expenses = tb.accounts.filter((a) => a.type === 'expense');
  // Revenue natural credit → net revenue = credit - debit
  const totalRevenue = revenues.reduce((s, a) => s + (a.credit - a.debit), 0);
  const totalExpense = expenses.reduce((s, a) => s + (a.debit - a.credit), 0);
  return {
    from: from || null, to: to || null,
    revenues: revenues.map((a) => ({ code: a.code, nameAr: a.nameAr, amount: Number(Money.normalize(a.credit - a.debit)) })),
    expenses: expenses.map((a) => ({ code: a.code, nameAr: a.nameAr, amount: Number(Money.normalize(a.debit - a.credit)) })),
    totalRevenue: Number(Money.normalize(totalRevenue)),
    totalExpense: Number(Money.normalize(totalExpense)),
    netIncome: Number(Money.normalize(totalRevenue - totalExpense))
  };
}

async function accountStatement(accountCode, { from, to } = {}, user) {
  requireDb();
  const params = [branchOf(user), accountCode];
  let dateFilter = '';
  if (from) { params.push(from); dateFilter += ` AND e.entry_date >= $${params.length}::date`; }
  if (to) { params.push(to); dateFilter += ` AND e.entry_date <= $${params.length}::date`; }
  const { rows } = await getPool().query(
    `SELECT e.entry_number, e.entry_date, e.description, jl.debit, jl.credit, jl.line_memo
       FROM journal_lines jl
       JOIN journal_entries e ON e.id = jl.entry_id
      WHERE e.branch_id = $1 AND e.status = 'posted' AND jl.account_code = $2 ${dateFilter}
      ORDER BY e.entry_date, e.id, jl.id`, params);
  let running = 0;
  const lines = rows.map((r) => {
    running += Number(r.debit) - Number(r.credit);
    return {
      entryNumber: r.entry_number, entryDate: r.entry_date, description: r.description || r.line_memo,
      debit: Number(r.debit), credit: Number(r.credit), balance: Number(Money.normalize(running))
    };
  });
  return { accountCode, from: from || null, to: to || null, lines, closingBalance: Number(Money.normalize(running)) };
}

async function dashboard(user) {
  requireDb();
  const today = new Date().toLocaleDateString('en-CA');
  const monthStart = today.slice(0, 8) + '01';
  const [tb, pnl, journalsToday] = await Promise.all([
    trialBalance({}, user),
    incomeStatement({ from: monthStart, to: today }, user),
    getPool().query(
      `SELECT COUNT(*)::int AS n FROM journal_entries WHERE branch_id = $1 AND entry_date = $2::date AND status = 'posted'`,
      [branchOf(user), today])
  ]);
  const cash = tb.accounts.find((a) => a.code === '1100');
  const bank = tb.accounts.find((a) => a.code === '1200');
  return {
    cashBalance: cash ? cash.balanceDebit - cash.balanceCredit : 0,
    bankBalance: bank ? bank.balanceDebit - bank.balanceCredit : 0,
    monthRevenue: pnl.totalRevenue,
    monthExpense: pnl.totalExpense,
    monthNetIncome: pnl.netIncome,
    journalsToday: journalsToday.rows[0].n,
    trialBalanced: tb.balanced
  };
}

module.exports = {
  Accounts, accountForMethod, postEntry, postBalancedJournal, getEntriesByReference,
  listAccounts, upsertAccount, postJournal, getJournal, listJournals,
  trialBalance, incomeStatement, accountStatement, dashboard, assertPeriodOpen
};
