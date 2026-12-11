/**
 * The administrative operations that touch the books: fixed asset acquisition, monthly depreciation
 * and disposal; petty cash issue, settlement and return; stores issues to departments.
 *
 * Cash leaves or returns through the main safe (1110) or the bank (1200) only: the drawers' cash
 * account 1100 is reconciled against cashier documents and is never touched here.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, withTransaction } = require('../../core/db/pool');
const { Money } = require('../../core/money/Money');
const audit = require('../../core/audit/audit');
const ledger = require('../ledger/ledger.service');
const inventory = require('../inventory/inventory.service');
const { guard, branchOf, requireDb, coerce, bad } = require('./engine');

const Accounts = {
  FIXED_ASSETS: '1600', ACCUMULATED_DEPRECIATION: '1690', DEPRECIATION_EXPENSE: '5400',
  DISPOSAL_GAIN: '4320', DISPOSAL_LOSS: '5410', PETTY_CASH: '1500'
};
const CASH_ACCOUNTS = [['1110', 'الخزنة الرئيسية'], ['1200', 'البنك']];
const ACQUISITION_CREDIT = [...CASH_ACCOUNTS, ['3300', 'أرصدة افتتاحية']];
const DISPOSAL_METHODS = [['sale', 'بيع'], ['scrap', 'تكهين'], ['donation', 'تبرع'], ['lost', 'فقد']];

const field = (label, type, extra = {}) => ({ key: extra.key, label, type, ...extra });
const pick = (spec, body) => {
  const out = {};
  for (const [key, f] of Object.entries(spec)) {
    const v = coerce({ ...f, key }, body?.[key]);
    if ((v === undefined || v === null) && f.required) throw bad(`${f.label} مطلوب`, key);
    out[key] = v ?? f.default ?? null;
  }
  return out;
};
const lastDay = (month) => {
  const [y, m] = month.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const cairoToday = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());

async function lockAsset(client, id, user) {
  const { rows } = await client.query(
    `SELECT a.*, to_char(a.acquired_on, 'YYYY-MM-DD') AS acquired,
            (SELECT COALESCE(SUM(d.amount), 0) FROM asset_depreciation d WHERE d.asset_id = a.id)::numeric(14,2)::text AS accumulated
       FROM fixed_assets a WHERE a.id = $1 AND a.branch_id = $2 FOR UPDATE`, [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الأصل غير موجود', 404);
  return rows[0];
}

/** Dr 1600 / Cr the chosen account, once per asset. */
async function postAcquisition(id, body, user) {
  requireDb();
  guard(user, 'accounting:manage');
  const v = pick({
    creditAccount: { label: 'الحساب الدائن', type: 'enum', values: ACQUISITION_CREDIT, required: true },
    entryDate: { label: 'تاريخ القيد', type: 'date' }
  }, body);
  return withTransaction(async (client) => {
    const a = await lockAsset(client, id, user);
    if (a.acquisition_journal_id) throw new AppError(ErrorCodes.CONFLICT, 'قيد الشراء مرحل من قبل', 409);
    if (a.status !== 'in_service') throw new AppError(ErrorCodes.CONFLICT, 'الأصل مستبعد', 409);
    const amount = Money.normalize(a.cost);
    if (!Money.isPositive(amount)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تكلفة الأصل صفر', 400);
    const desc = `شراء أصل ثابت ${a.number} — ${a.name}`;
    const je = await ledger.postBalancedJournal(client, {
      description: desc, entryDate: v.entryDate || a.acquired, branchId: branchOf(user), createdBy: user?.id,
      referenceType: 'fixed_asset_acquisition', referenceId: a.id,
      lines: [{ accountCode: Accounts.FIXED_ASSETS, debit: amount, memo: desc }, { accountCode: v.creditAccount, credit: amount, memo: desc }]
    });
    await client.query('UPDATE fixed_assets SET acquisition_journal_id = $2, updated_at = NOW() WHERE id = $1', [a.id, je.id]);
    await audit.record(client, { user, action: 'fixed_asset.acquisition_posted', entity: 'fixed_assets', entityId: a.id, after: { journal: je.entryNumber, amount } });
    return { assetId: Number(a.id), journal: je };
  }, user);
}

/**
 * Straight line, one month at a time, from the month after the asset was bought, until the book value
 * reaches the salvage value. A month is posted once per asset; running it again only adds assets missed.
 */
async function runDepreciation(body, user) {
  requireDb();
  guard(user, 'accounting:manage');
  const { month } = pick({ month: { label: 'الشهر', type: 'date', month: true, required: true } }, body);
  if (month > cairoToday().slice(0, 8) + '01') throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يحسب إهلاك شهر لم يبدأ', 400);
  const end = lastDay(month);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `SELECT a.id, a.number, a.name,
              LEAST(ROUND((a.cost - a.salvage_value) / a.useful_life_months, 2),
                    a.cost - a.salvage_value - COALESCE((SELECT SUM(d.amount) FROM asset_depreciation d WHERE d.asset_id = a.id), 0))::numeric(14,2)::text AS amount
         FROM fixed_assets a
        WHERE a.branch_id = $1 AND a.status = 'in_service' AND a.acquired_on < $2::date
          AND NOT EXISTS (SELECT 1 FROM asset_depreciation d WHERE d.asset_id = a.id AND d.period_month = $2::date)
        ORDER BY a.id FOR UPDATE OF a`, [branchOf(user), month]);
    const items = rows.filter((r) => Money.isPositive(r.amount));
    let total = '0.00';
    for (const r of items) total = Money.add(total, r.amount);
    if (!items.length) return { month, assets: 0, total, journal: null };
    const desc = `إهلاك الأصول الثابتة عن ${month.slice(0, 7)}`;
    const je = await ledger.postBalancedJournal(client, {
      description: desc, entryDate: end, branchId: branchOf(user), createdBy: user?.id,
      referenceType: 'asset_depreciation', referenceId: month.slice(0, 7),
      lines: [{ accountCode: Accounts.DEPRECIATION_EXPENSE, debit: total, memo: desc }, { accountCode: Accounts.ACCUMULATED_DEPRECIATION, credit: total, memo: desc }]
    });
    for (const r of items) {
      await client.query(
        `INSERT INTO asset_depreciation (asset_id, period_month, amount, journal_id, branch_id, created_by) VALUES ($1,$2,$3,$4,$5,$6)`,
        [r.id, month, r.amount, je.id, branchOf(user), user?.id ?? null]);
    }
    await audit.record(client, { user, action: 'fixed_asset.depreciation', entity: 'asset_depreciation', entityId: je.id, after: { month, assets: items.length, total } });
    return { month, assets: items.length, total, journal: je };
  }, user);
}

/** Retire an asset. With the purchase on the books, the entry takes cost and accumulated depreciation off and books the gain or loss. */
async function disposeAsset(id, body, user) {
  requireDb();
  guard(user, 'asset:dispose');
  const v = pick({
    disposedOn: { label: 'تاريخ الاستبعاد', type: 'date', required: true },
    method: { label: 'طريقة الاستبعاد', type: 'enum', values: DISPOSAL_METHODS, required: true },
    value: { label: 'المتحصل', type: 'money', default: '0.00' },
    cashAccount: { label: 'حساب التحصيل', type: 'enum', values: CASH_ACCOUNTS }
  }, body);
  if (v.disposedOn > cairoToday()) throw bad('تاريخ الاستبعاد في المستقبل', 'disposedOn');
  if (Money.isPositive(v.value) && !v.cashAccount) throw bad('اختر حساب التحصيل', 'cashAccount');
  return withTransaction(async (client) => {
    const a = await lockAsset(client, id, user);
    if (a.status !== 'in_service') throw new AppError(ErrorCodes.CONFLICT, 'الأصل مستبعد من قبل', 409);
    let je = null;
    if (a.acquisition_journal_id) {
      const cost = Money.normalize(a.cost);
      const acc = Money.normalize(a.accumulated);
      const book = Money.subtract(cost, acc);
      const result = Money.subtract(v.value, book); // positive = gain
      const desc = `استبعاد أصل ثابت ${a.number} — ${a.name}`;
      const lines = [{ accountCode: Accounts.FIXED_ASSETS, credit: cost, memo: desc }];
      if (Money.isPositive(acc)) lines.push({ accountCode: Accounts.ACCUMULATED_DEPRECIATION, debit: acc, memo: desc });
      if (Money.isPositive(v.value)) lines.push({ accountCode: v.cashAccount, debit: v.value, memo: desc });
      if (Money.compare(result, '0') > 0) lines.push({ accountCode: Accounts.DISPOSAL_GAIN, credit: result, memo: desc });
      if (Money.compare(result, '0') < 0) lines.push({ accountCode: Accounts.DISPOSAL_LOSS, debit: Money.subtract('0', result), memo: desc });
      je = await ledger.postBalancedJournal(client, {
        description: desc, entryDate: v.disposedOn, branchId: branchOf(user), createdBy: user?.id,
        referenceType: 'fixed_asset_disposal', referenceId: a.id, lines
      });
    }
    await client.query(
      `UPDATE fixed_assets SET status = 'disposed', disposed_on = $2, disposal_method = $3, disposal_value = $4, disposal_journal_id = $5, updated_at = NOW()
        WHERE id = $1`, [a.id, v.disposedOn, v.method, v.value, je?.id ?? null]);
    await audit.record(client, { user, action: 'fixed_asset.dispose', entity: 'fixed_assets', entityId: a.id, after: { ...v, journal: je?.entryNumber || null } });
    return { assetId: Number(a.id), journal: je };
  }, user);
}

async function assetHistory(id, user) {
  requireDb();
  guard(user, ['asset:manage', 'asset:dispose', 'accounting:manage', 'admin_ops:read']);
  const q = getPool();
  const { rows: [a] } = await q.query('SELECT id FROM fixed_assets WHERE id = $1 AND branch_id = $2', [id, branchOf(user)]);
  if (!a) throw new AppError(ErrorCodes.NOT_FOUND, 'الأصل غير موجود', 404);
  const [moves, dep] = await Promise.all([
    q.query(`SELECT m.moved_at, m.note, (SELECT full_name FROM employees e WHERE e.id = m.from_employee_id) AS from_name,
                    (SELECT full_name FROM employees e WHERE e.id = m.to_employee_id) AS to_name,
                    (SELECT name_ar FROM departments d WHERE d.id = m.to_department_id) AS to_department
               FROM asset_custody_moves m WHERE m.asset_id = $1 ORDER BY m.moved_at DESC`, [id]),
    q.query(`SELECT to_char(d.period_month, 'YYYY-MM') AS month, d.amount, j.entry_number
               FROM asset_depreciation d LEFT JOIN journal_entries j ON j.id = d.journal_id
              WHERE d.asset_id = $1 ORDER BY d.period_month DESC`, [id])
  ]);
  return {
    custody: moves.rows.map((m) => ({ at: m.moved_at, from: m.from_name, to: m.to_name, department: m.to_department, note: m.note })),
    depreciation: dep.rows.map((d) => ({ month: d.month, amount: d.amount, journal: d.entry_number }))
  };
}

// ---------------- Petty cash ----------------
async function lockFund(client, id, user) {
  const { rows } = await client.query(
    `SELECT f.*, (SELECT COALESCE(SUM(CASE e.kind WHEN 'issue' THEN e.amount ELSE -e.amount END), 0)
                    FROM petty_cash_entries e WHERE e.fund_id = f.id)::numeric(14,2)::text AS cash
       FROM petty_cash_funds f WHERE f.id = $1 AND f.branch_id = $2 FOR UPDATE`, [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'العهدة غير موجودة', 404);
  if (rows[0].status !== 'active') throw new AppError(ErrorCodes.CONFLICT, 'العهدة مقفلة', 409);
  return rows[0];
}

async function insertEntry(client, fund, user, e) {
  const { rows } = await client.query(
    `INSERT INTO petty_cash_entries (fund_id, kind, amount, entry_on, description, receipt_no, expense_account, cash_account, journal_id, branch_id, created_by)
     VALUES ($1,$2,$3,COALESCE($4::date, CURRENT_DATE),$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
    [fund.id, e.kind, e.amount, e.entryOn || null, e.description || null, e.receiptNo || null, e.expenseAccount || null,
      e.cashAccount || null, e.journalId ?? null, branchOf(user), user?.id ?? null]);
  return Number(rows[0].id);
}

/** Cash handed to the custodian: Dr 1500 / Cr safe or bank. The fund never holds more than its limit. */
async function pettyIssue(fundId, body, user) {
  requireDb();
  guard(user, 'pettycash:manage');
  const v = pick({
    amount: { label: 'المبلغ', type: 'money', required: true },
    cashAccount: { label: 'من حساب', type: 'enum', values: CASH_ACCOUNTS, required: true },
    description: { label: 'البيان', type: 'text', max: 300 }
  }, body);
  if (!Money.isPositive(v.amount)) throw bad('المبلغ يجب أن يكون أكبر من صفر', 'amount');
  return withTransaction(async (client) => {
    const f = await lockFund(client, fundId, user);
    if (Money.compare(Money.add(f.cash, v.amount), f.limit_amount) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, `يتجاوز سقف العهدة (${f.limit_amount}); الرصيد الحالي ${f.cash}`, 409);
    }
    const desc = `صرف عهدة نثرية: ${f.name}${v.description ? ' — ' + v.description : ''}`;
    const je = await ledger.postBalancedJournal(client, {
      description: desc, branchId: branchOf(user), createdBy: user?.id, referenceType: 'petty_cash_issue', referenceId: f.id,
      lines: [{ accountCode: Accounts.PETTY_CASH, debit: v.amount, memo: desc }, { accountCode: v.cashAccount, credit: v.amount, memo: desc }]
    });
    const id = await insertEntry(client, f, user, { kind: 'issue', amount: v.amount, description: v.description, cashAccount: v.cashAccount, journalId: je.id });
    await audit.record(client, { user, action: 'petty_cash.issue', entity: 'petty_cash_entries', entityId: id, after: { fund: f.id, amount: v.amount, journal: je.entryNumber } });
    return { id, journal: je };
  }, user);
}

/** A purchase paid from the fund, with its receipt. Booked when the finance team settles it. */
async function pettyExpense(fundId, body, user) {
  requireDb();
  guard(user, ['pettycash:use', 'pettycash:manage']);
  const v = pick({
    amount: { label: 'المبلغ', type: 'money', required: true },
    description: { label: 'البيان', type: 'text', max: 300, required: true },
    receiptNo: { label: 'رقم الإيصال', type: 'text', max: 60 },
    expenseAccount: { label: 'حساب المصروف', type: 'text', max: 20, required: true },
    entryOn: { label: 'التاريخ', type: 'date' }
  }, body);
  if (!Money.isPositive(v.amount)) throw bad('المبلغ يجب أن يكون أكبر من صفر', 'amount');
  if (v.entryOn && v.entryOn > cairoToday()) throw bad('التاريخ في المستقبل', 'entryOn');
  return withTransaction(async (client) => {
    const f = await lockFund(client, fundId, user);
    const { rows: [acc] } = await client.query(
      `SELECT 1 FROM chart_of_accounts WHERE code = $1 AND account_type = 'expense' AND is_postable AND active`, [v.expenseAccount]);
    if (!acc) throw bad('اختر حساب مصروف صحيح', 'expenseAccount');
    if (Money.compare(v.amount, f.cash) > 0) throw new AppError(ErrorCodes.CONFLICT, `المبلغ أكبر من رصيد العهدة (${f.cash})`, 409);
    const id = await insertEntry(client, f, user, { kind: 'expense', ...v });
    await audit.record(client, { user, action: 'petty_cash.expense', entity: 'petty_cash_entries', entityId: id, after: { fund: f.id, ...v } });
    return { id };
  }, user);
}

/** Book every pending expense of the fund: Dr each expense account / Cr 1500. */
async function pettySettle(fundId, user) {
  requireDb();
  guard(user, 'pettycash:manage');
  return withTransaction(async (client) => {
    const f = await lockFund(client, fundId, user);
    const { rows } = await client.query(
      `SELECT expense_account, SUM(amount)::numeric(14,2)::text AS amount, array_agg(id) AS ids
         FROM petty_cash_entries WHERE fund_id = $1 AND kind = 'expense' AND NOT settled GROUP BY expense_account ORDER BY expense_account`, [f.id]);
    if (!rows.length) throw new AppError(ErrorCodes.CONFLICT, 'لا توجد مصروفات معلقة', 409);
    let total = '0.00';
    for (const r of rows) total = Money.add(total, r.amount);
    const desc = `تسوية عهدة نثرية: ${f.name}`;
    const je = await ledger.postBalancedJournal(client, {
      description: desc, branchId: branchOf(user), createdBy: user?.id, referenceType: 'petty_cash_settlement', referenceId: f.id,
      lines: [...rows.map((r) => ({ accountCode: r.expense_account, debit: r.amount, memo: desc })), { accountCode: Accounts.PETTY_CASH, credit: total, memo: desc }]
    });
    const ids = rows.flatMap((r) => r.ids);
    await client.query(
      'UPDATE petty_cash_entries SET settled = true, settled_at = NOW(), settled_by = $2, journal_id = $3 WHERE id = ANY($1::bigint[])',
      [ids, user?.id ?? null, je.id]);
    await audit.record(client, { user, action: 'petty_cash.settle', entity: 'petty_cash_funds', entityId: f.id, after: { total, entries: ids.length, journal: je.entryNumber } });
    return { total, entries: ids.length, journal: je };
  }, user);
}

/** Unused cash back to the safe or bank: Dr safe or bank / Cr 1500. */
async function pettyReturn(fundId, body, user) {
  requireDb();
  guard(user, 'pettycash:manage');
  const v = pick({
    amount: { label: 'المبلغ', type: 'money', required: true },
    cashAccount: { label: 'إلى حساب', type: 'enum', values: CASH_ACCOUNTS, required: true }
  }, body);
  if (!Money.isPositive(v.amount)) throw bad('المبلغ يجب أن يكون أكبر من صفر', 'amount');
  return withTransaction(async (client) => {
    const f = await lockFund(client, fundId, user);
    if (Money.compare(v.amount, f.cash) > 0) throw new AppError(ErrorCodes.CONFLICT, `المبلغ أكبر من رصيد العهدة (${f.cash})`, 409);
    const desc = `رد عهدة نثرية: ${f.name}`;
    const je = await ledger.postBalancedJournal(client, {
      description: desc, branchId: branchOf(user), createdBy: user?.id, referenceType: 'petty_cash_return', referenceId: f.id,
      lines: [{ accountCode: v.cashAccount, debit: v.amount, memo: desc }, { accountCode: Accounts.PETTY_CASH, credit: v.amount, memo: desc }]
    });
    const id = await insertEntry(client, f, user, { kind: 'return', amount: v.amount, cashAccount: v.cashAccount, journalId: je.id });
    await audit.record(client, { user, action: 'petty_cash.return', entity: 'petty_cash_entries', entityId: id, after: { fund: f.id, amount: v.amount, journal: je.entryNumber } });
    return { id, journal: je };
  }, user);
}

/** Drop an expense the finance team refuses, before it is settled. */
async function pettyRejectExpense(entryId, user) {
  requireDb();
  guard(user, 'pettycash:manage');
  return withTransaction(async (client) => {
    const { rows: [e] } = await client.query(
      `SELECT * FROM petty_cash_entries WHERE id = $1 AND branch_id = $2 AND kind = 'expense' FOR UPDATE`, [entryId, branchOf(user)]);
    if (!e) throw new AppError(ErrorCodes.NOT_FOUND, 'المصروف غير موجود', 404);
    if (e.settled) throw new AppError(ErrorCodes.CONFLICT, 'المصروف تمت تسويته', 409);
    await client.query('DELETE FROM petty_cash_entries WHERE id = $1', [entryId]);
    await audit.record(client, { user, action: 'petty_cash.reject_expense', entity: 'petty_cash_entries', entityId: entryId, before: { amount: e.amount, description: e.description } });
    return { id: Number(entryId) };
  }, user);
}

async function expenseAccounts(user) {
  requireDb();
  guard(user, ['pettycash:use', 'pettycash:manage']);
  const { rows } = await getPool().query(
    `SELECT code, name_ar FROM chart_of_accounts WHERE account_type = 'expense' AND is_postable AND active ORDER BY code`);
  return rows.map((r) => ({ code: r.code, name: r.name_ar }));
}

// ---------------- Stores issues to departments ----------------
/** Issue stock to a department through the stores' own issue (lots and the 5150 entry), and keep which department took it. */
async function issueToDepartment(body, user) {
  requireDb();
  guard(user, 'supply:issue');
  const v = pick({
    departmentId: { label: 'القسم', type: 'department', required: true },
    sku: { label: 'الصنف', type: 'text', max: 80, required: true },
    quantity: { label: 'الكمية', type: 'number', required: true },
    note: { label: 'ملاحظة', type: 'text', max: 300 }
  }, body);
  if (!(Number(v.quantity) > 0)) throw bad('الكمية يجب أن تكون أكبر من صفر', 'quantity');
  const { rows: [dept] } = await getPool().query('SELECT name_ar FROM departments WHERE id = $1 AND branch_id = $2', [v.departmentId, branchOf(user)]);
  if (!dept) throw bad('القسم غير موجود', 'departmentId');
  const { movement, item } = await inventory.moveStock({
    sku: v.sku, quantity: v.quantity, type: 'out', reason: `صرف لقسم ${dept.name_ar}${v.note ? ' — ' + v.note : ''}`, referenceType: 'department_issue'
  }, user);
  return withTransaction(async (client) => {
    const { rows: [val] } = await client.query(
      `SELECT COALESCE(SUM(l.debit), 0)::numeric(14,2)::text AS value FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
        WHERE e.reference_type = 'stock_issue' AND e.reference_id = $1 AND e.branch_id = $2`, [String(movement.id), branchOf(user)]);
    const { rows } = await client.query(
      `INSERT INTO department_supply_issues (department_id, item_id, quantity, value, movement_id, note, branch_id, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [v.departmentId, item.id, v.quantity, val.value, movement.id, v.note, branchOf(user), user?.id ?? null]);
    await audit.record(client, { user, action: 'supply.issue_department', entity: 'department_supply_issues', entityId: rows[0].id, after: { ...v, value: val.value } });
    return { id: Number(rows[0].id), value: val.value, balance: item.quantity };
  }, user);
}

module.exports = {
  Accounts, CASH_ACCOUNTS, ACQUISITION_CREDIT, DISPOSAL_METHODS, field,
  postAcquisition, runDepreciation, disposeAsset, assetHistory,
  pettyIssue, pettyExpense, pettySettle, pettyReturn, pettyRejectExpense, expenseAccounts,
  issueToDepartment
};
