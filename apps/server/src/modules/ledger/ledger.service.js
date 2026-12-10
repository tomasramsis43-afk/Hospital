/**
 * Accounting / Ledger
 * - Legacy postEntry (cashier) maps cash/bank/revenue → chart codes
 * - Full journal vouchers, trial balance, P&L, account statement
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { businessToday } = require('../../core/time/businessDay');

const Accounts = { VAT: '2200', CASH: '1100', BANK: '1200', REVENUE: '4100', AR: '1300', AP: '2100', INV: '1400', PHARM_REV: '4200', CLAIM_SHORTFALL: '4150', HOSPITAL_SHARE: '4160' };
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

  // The formal journal is mandatory: any failure must abort the enclosing transaction.
  {
    const { rows: je } = await client.query(
      `INSERT INTO journal_entries (entry_number, entry_date, description, reference_type, reference_id, status, branch_id, created_by)
       VALUES ('JV' || lpad(nextval('journal_entry_seq')::text, 8, '0'), CURRENT_DATE, $1, $2, $3, 'posted', $4, $5)
       RETURNING id`,
      [description || `${referenceType} #${referenceId}`, referenceType, String(referenceId), branchId, createdBy ?? null]);
    await client.query(
      `INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo) VALUES
         ($1,$2,$3,0,$5), ($1,$4,0,$3,$5)`,
      [je[0].id, debit, amt, credit, description || '']);
  }
  return rows[0];
}

/**
 * Accrual accounting for invoices (receivable at issue, cash settles the receivable).
 * Marker entries (reference_type invoice_issue / invoice_void) make this idempotent and keep
 * invoices issued before this feature on the old cash-basis path (no negative receivables).
 */
async function hasAccrual(client, invoiceId) {
  try {
    // An invoice is in the books once the treasury approves it. Invoices booked when they were only sent
    // (before that rule) were taken out again by an 'invoice_unissue' entry, so count the net.
    const { rows: [r] } = await client.query(
      `SELECT COUNT(*) FILTER (WHERE reference_type = 'invoice_issue')
              - COUNT(*) FILTER (WHERE reference_type = 'invoice_unissue') AS n
         FROM journal_entries
        WHERE reference_type IN ('invoice_issue', 'invoice_unissue') AND reference_id = $1 AND status = 'posted'`,
      [String(invoiceId)]);
    return Number(r.n) > 0;
  } catch (err) {
    if (err.code === '42P01') return false;
    throw err;
  }
}

/**
 * The accrual of an invoice: the patient and the company owe total - hospitalShare (1300), the
 * hospital carries hospitalShare (4160, contra-revenue, F-INS-01), revenue is total net of VAT.
 */
function accrualLines({ total, vatTotal = 0, hospitalShare = 0 }) {
  const hosp = Money.normalize(hospitalShare || 0);
  return [
    { accountCode: Accounts.AR, amount: Money.subtract(total, hosp) },
    { accountCode: Accounts.HOSPITAL_SHARE, amount: hosp },
    { accountCode: Accounts.REVENUE, amount: Money.subtract('0', Money.subtract(total, vatTotal || 0)) },
    { accountCode: Accounts.VAT, amount: Money.subtract('0', Money.normalize(vatTotal || 0)) }
  ]; // amount = debit - credit
}

/**
 * Net (debit - credit) per account of what the issue and later adjustments of an invoice posted.
 * An 'invoice_unissue' entry (migration 0083_invoice_books_on_approval) took an invoice booked on
 * sending out of the books again; it counts here, or the issue posted on approval would add to the
 * old one and an edit or void would move twice the amount.
 */
async function postedAccrualNet(client, invoiceId) {
  const { rows } = await client.query(
    `SELECT jl.account_code, SUM(jl.debit - jl.credit)::text AS net
       FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE je.reference_type IN ('invoice_issue', 'invoice_unissue', 'invoice_adjust', 'invoice_credit') AND je.reference_id = $1 AND je.status = 'posted'
      GROUP BY jl.account_code`, [String(invoiceId)]);
  return new Map(rows.map((r) => [r.account_code, Money.normalize(r.net)]));
}

/** Journal lines from net amounts (debit - credit) per account; zero amounts are dropped. */
function linesFromNet(entries, memo) {
  return entries
    .filter(([, amt]) => Money.compare(amt, 0) !== 0)
    .map(([accountCode, amt]) => (Money.compare(amt, 0) > 0
      ? { accountCode, debit: amt, memo }
      : { accountCode, credit: Money.subtract('0', amt), memo }));
}

async function postInvoiceAccrual(client, { invoiceId, invoiceNumber, total, vatTotal = 0, hospitalShare = 0, branchId, createdBy }) {
  if (await hasAccrual(client, invoiceId)) return null;
  return postBalancedJournal(client, {
    description: `استحقاق فاتورة ${invoiceNumber}`,
    referenceType: 'invoice_issue', referenceId: invoiceId, branchId, createdBy,
    lines: linesFromNet(accrualLines({ total, vatTotal, hospitalShare }).map((l) => [l.accountCode, l.amount]), `فاتورة ${invoiceNumber}`)
  });
}

/**
 * Credit note for a refund (F-REV-01): revenue and the VAT in it fall by the refunded amount and the
 * receivable is credited, so the refund (debit receivable, credit cash) leaves nothing owed.
 * Invoices from before accrual accounting have no receivable: their refund already reduced revenue.
 */
async function postInvoiceCredit(client, { invoiceId, invoiceNumber, amount, total, vatTotal = 0, branchId, createdBy }) {
  if (!(await hasAccrual(client, invoiceId))) return null;
  const amt = Money.normalize(amount);
  const vatPart = Money.isPositive(vatTotal) && Money.isPositive(total)
    ? Money.normalize(Math.round(Number(amt) * Number(vatTotal) / Number(total) * 100) / 100) : '0.00';
  return postBalancedJournal(client, {
    description: `إشعار دائن لاسترداد من فاتورة ${invoiceNumber}`,
    referenceType: 'invoice_credit', referenceId: invoiceId, branchId, createdBy,
    lines: [
      { accountCode: Accounts.REVENUE, debit: Money.subtract(amt, vatPart), memo: `تخفيض إيراد ${invoiceNumber}` },
      { accountCode: Accounts.VAT, debit: vatPart, memo: `تخفيض ضريبة ${invoiceNumber}` },
      { accountCode: Accounts.AR, credit: amt, memo: `إشعار دائن ${invoiceNumber}` }
    ]
  });
}

/** Reverses exactly what the invoice's issue and adjustments posted, whatever method they used. */
async function reverseInvoiceAccrual(client, { invoiceId, invoiceNumber, branchId, createdBy }) {
  if (!(await hasAccrual(client, invoiceId))) return null;
  const { rows } = await client.query(
    `SELECT 1 FROM journal_entries WHERE reference_type = 'invoice_void' AND reference_id = $1 AND status = 'posted' LIMIT 1`,
    [String(invoiceId)]);
  if (rows.length) return null;
  const net = await postedAccrualNet(client, invoiceId);
  return postBalancedJournal(client, {
    description: `عكس استحقاق فاتورة ملغاة ${invoiceNumber}`,
    referenceType: 'invoice_void', referenceId: invoiceId, branchId, createdBy,
    lines: linesFromNet([...net].map(([code, amt]) => [code, Money.subtract('0', amt)]), `عكس ${invoiceNumber}`)
  });
}

/** Brings the posted accrual of an edited invoice to its new totals (difference only). */
async function adjustInvoiceAccrual(client, { invoiceId, invoiceNumber, newTotal, newVat = 0, newHospitalShare = 0, branchId, createdBy }) {
  if (!(await hasAccrual(client, invoiceId))) return null;
  const net = await postedAccrualNet(client, invoiceId);
  const target = accrualLines({ total: newTotal, vatTotal: newVat, hospitalShare: newHospitalShare });
  const codes = new Set([...net.keys(), ...target.map((l) => l.accountCode)]);
  const delta = [...codes].map((code) => [code,
    Money.subtract(target.find((l) => l.accountCode === code)?.amount || '0.00', net.get(code) || '0.00')]);
  const lines = linesFromNet(delta, `تعديل ${invoiceNumber}`);
  if (!lines.length) return null;
  return postBalancedJournal(client, {
    description: `تسوية تعديل فاتورة ${invoiceNumber}`,
    referenceType: 'invoice_adjust', referenceId: invoiceId, branchId, createdBy, lines
  });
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

/** Refuses entries dated inside a closed accounting period (no date means today). */
async function assertPeriodOpen(client, branchId, entryDate) {
  const { rows } = await client.query(
    `SELECT period_year, period_month FROM accounting_periods
      WHERE branch_id = $1 AND status = 'closed'
        AND period_year = EXTRACT(YEAR FROM COALESCE($2::date, CURRENT_DATE))::int
        AND period_month = EXTRACT(MONTH FROM COALESCE($2::date, CURRENT_DATE))::int`,
    [branchId, entryDate || null]);
  if (rows[0]) {
    throw new AppError(ErrorCodes.CONFLICT, `الفترة المحاسبية ${rows[0].period_year}/${rows[0].period_month} مقفلة`, 409);
  }
}

/** Every account must exist, be a postable (detail) account and be active. Migration 0083 enforces the same in the database. */
async function assertPostableAccounts(client, codes) {
  const unique = [...new Set(codes.map(String))];
  const { rows } = await client.query(
    'SELECT code, is_postable, active FROM chart_of_accounts WHERE code = ANY($1::varchar[])', [unique]);
  const byCode = new Map(rows.map((r) => [r.code, r]));
  for (const code of unique) {
    const acc = byCode.get(code);
    if (!acc) throw new AppError(ErrorCodes.VALIDATION_ERROR, `الحساب ${code} غير موجود في دليل الحسابات`, 400);
    if (!acc.is_postable) throw new AppError(ErrorCodes.VALIDATION_ERROR, `الحساب ${code} حساب تجميعي ولا يقبل الترحيل`, 400);
    if (!acc.active) throw new AppError(ErrorCodes.VALIDATION_ERROR, `الحساب ${code} غير نشط ولا يقبل الترحيل`, 400);
  }
}

/**
 * Post balanced multi-line journal inside an existing transaction client.
 * lines: [{ accountCode, debit?, credit?, memo? }]
 */
async function postBalancedJournal(client, {
  description, lines, branchId, createdBy, referenceType = null, referenceId = null, entryDate = null, reversalOf = null
}) {
  if (!client) throw new Error('client required');
  if (!lines || lines.length < 2) return null;
  let totalDebit = '0.00';
  let totalCredit = '0.00';
  const cleaned = [];
  for (const ln of lines) {
    const d = Money.normalize(ln.debit || 0);
    const c = Money.normalize(ln.credit || 0);
    const dPos = Money.isPositive(d);
    const cPos = Money.isPositive(c);
    if (!dPos && !cPos) continue;
    if (dPos && cPos) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سطر قيد لا يكون مدين ودائن معاً', 400);
    totalDebit = Money.add(totalDebit, dPos ? d : 0);
    totalCredit = Money.add(totalCredit, cPos ? c : 0);
    cleaned.push({ accountCode: ln.accountCode, debit: dPos ? d : '0.00', credit: cPos ? c : '0.00', memo: ln.memo || null });
  }
  if (cleaned.length < 2) return null;
  if (!Money.equals(totalDebit, totalCredit)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR,
      `قيد غير متوازن: مدين ${totalDebit} ≠ دائن ${totalCredit}`, 400);
  }
  await assertPeriodOpen(client, branchId, entryDate);
  // No missing-table tolerance: a financial operation must never complete without its entry (F-GL-09).
  {
    const { rows: je } = await client.query(
      `INSERT INTO journal_entries (entry_number, entry_date, description, reference_type, reference_id, status, branch_id, created_by, reversal_of)
       VALUES ('JV' || lpad(nextval('journal_entry_seq')::text, 8, '0'), COALESCE($1::date, CURRENT_DATE), $2, $3, $4, 'posted', $5, $6, $7)
       RETURNING id, entry_number`,
      [entryDate, description || 'قيد', referenceType, referenceId != null ? String(referenceId) : null,
       branchId, createdBy ?? null, reversalOf]);
    for (const ln of cleaned) {
      await client.query(
        `INSERT INTO journal_lines (entry_id, account_code, debit, credit, line_memo)
         VALUES ($1,$2,$3,$4,$5)`,
        [je[0].id, ln.accountCode, Money.normalize(ln.debit), Money.normalize(ln.credit), ln.memo]);
    }
    return { id: je[0].id, entryNumber: je[0].entry_number };
  }
}

async function postJournal(data, user) {
  requireDb();
  // A manual journal never carries a document reference: only the system posts entries such as
  // invoice_issue, invoice_unissue or invoice_void, whose presence other code reads as fact (F-GL-08).
  const { entryDate = null, description = '', lines = [] } = data;
  const referenceType = null;
  const referenceId = null;
  if (entryDate != null) {
    const parsed = new Date(`${entryDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(entryDate)) || Number.isNaN(parsed.getTime())
      || parsed.toISOString().slice(0, 10) !== String(entryDate)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ القيد غير صحيح', 400);
    }
    const cairoToday = businessToday();
    if (String(entryDate) > cairoToday) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن ترحيل قيد بتاريخ مستقبلي', 400);
    }
  }
  if (!lines.length || lines.length < 2) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'القيد يحتاج سطرين على الأقل', 400);
  }
  let totalDebit = '0.00';
  let totalCredit = '0.00';
  for (const ln of lines) {
    if (!ln.accountCode) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حساب غير محدد', 400);
    let d; let c;
    try { d = Money.normalize(ln.debit || 0); c = Money.normalize(ln.credit || 0); } catch {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'مبلغ غير صالح في سطر القيد', 400);
    }
    const dSign = Money.compare(d, 0); const cSign = Money.compare(c, 0);
    if (dSign < 0 || cSign < 0 || (dSign > 0 && cSign > 0) || (dSign === 0 && cSign === 0)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كل سطر يجب أن يكون مدين أو دائن فقط', 400);
    }
    totalDebit = Money.add(totalDebit, d);
    totalCredit = Money.add(totalCredit, c);
  }
  if (!Money.equals(totalDebit, totalCredit)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, `القيد غير متوازن: مدين ${totalDebit} ≠ دائن ${totalCredit}`, 400);
  }

  return withTransaction(async (client) => {
    await assertPeriodOpen(client, branchOf(user), entryDate);
    await assertPostableAccounts(client, lines.map((ln) => ln.accountCode));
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
    reversalOf: e.reversal_of || null,
    reversedBy: (await q.query('SELECT id, entry_number FROM journal_entries WHERE reversal_of = $1', [id])).rows[0] || null,
    lines: lines.map((l) => ({
      id: l.id, accountCode: l.account_code, accountName: l.name_ar,
      debit: Number(l.debit), credit: Number(l.credit), memo: l.line_memo
    })),
    totalDebit: lines.reduce((s, l) => s + Number(l.debit), 0),
    totalCredit: lines.reduce((s, l) => s + Number(l.credit), 0)
  };
}

/**
 * F-GL-07: reverse a manual journal. The original stays as it was (the journal is append-only); a new
 * entry dated today, in an open period, carries the same lines with debit and credit swapped and
 * reversal_of pointing at it. Only manual entries are reversed here: an entry the system posted for a
 * document (invoice, payment, stock) is undone by that document's own operation, or the document and
 * its books would disagree. A reversal is not reversed again, and an entry is reversed once (the
 * database refuses a second reversal of the same entry).
 */
async function reverseJournal(id, { reason } = {}, user) {
  requireDb();
  if (!reason || !String(reason).trim()) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب عكس القيد مطلوب', 400, { fields: ['reason'] });
  try {
    return await withTransaction(async (client) => {
      const { rows: [e] } = await client.query(
        'SELECT * FROM journal_entries WHERE id = $1 AND branch_id = $2 FOR SHARE', [id, branchOf(user)]);
      if (!e) throw new AppError(ErrorCodes.NOT_FOUND, 'القيد غير موجود', 404);
      if (e.status !== 'posted') throw new AppError(ErrorCodes.CONFLICT, 'القيد غير مرحّل', 409);
      if (e.reference_type && e.reference_type !== 'manual') {
        throw new AppError(ErrorCodes.CONFLICT,
          `هذا القيد مرحّل من مستند (${referenceLabel(e.reference_type)}). يُعكس بإلغاء المستند أو تعديله، لا بعكس القيد`, 409,
          { referenceType: e.reference_type, referenceId: e.reference_id });
      }
      const { rows: [done] } = await client.query('SELECT entry_number FROM journal_entries WHERE reversal_of = $1', [id]);
      if (done) throw new AppError(ErrorCodes.CONFLICT, `القيد معكوس بالفعل بالقيد ${done.entry_number}`, 409);
      const { rows: lines } = await client.query(
        'SELECT account_code, debit, credit, line_memo FROM journal_lines WHERE entry_id = $1 ORDER BY id', [id]);
      const reversal = await postBalancedJournal(client, {
        description: `عكس القيد ${e.entry_number} — ${String(reason).trim().slice(0, 300)}`,
        lines: lines.map((l) => ({ accountCode: l.account_code, debit: l.credit, credit: l.debit, memo: l.line_memo })),
        branchId: e.branch_id, createdBy: user?.id ?? null,
        referenceType: 'journal_reversal', referenceId: id, reversalOf: id
      });
      if (!reversal) throw new AppError(ErrorCodes.CONFLICT, 'القيد بلا سطور تُعكس', 409);
      await audit.record(client, { user, action: 'accounting.journal_reverse', entity: 'journal_entry', entityId: id,
        after: { reversal: reversal.entryNumber, reason: String(reason).trim() } });
      return getJournal(reversal.id, user, client);
    }, user);
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'القيد معكوس بالفعل', 409);
    throw err;
  }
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

  const { rows } = await getPool().query(
    `SELECT coa.code, coa.name_ar, coa.account_type,
            COALESCE(posted.debit,0) AS debit, COALESCE(posted.credit,0) AS credit
       FROM chart_of_accounts coa
       LEFT JOIN (
         SELECT jl.account_code, SUM(jl.debit) AS debit, SUM(jl.credit) AS credit
           FROM journal_lines jl
           JOIN journal_entries e ON e.id = jl.entry_id
          WHERE e.status = 'posted' AND e.branch_id = $1 ${dateFilter}
          GROUP BY jl.account_code
       ) posted ON posted.account_code = coa.code
      -- Every account with postings, whatever its flags: dropping an inactive or header account
      -- that holds a balance would unbalance the trial balance and hide money (F-GL-02).
      WHERE (COALESCE(posted.debit,0) <> 0 OR COALESCE(posted.credit,0) <> 0)
      ORDER BY coa.code`, params);

  // Exact decimal arithmetic (integer cents) — float sums of NUMERIC(14,2) values drift and break Money.normalize
  const accounts = rows.map((r) => {
    const debit = Money.normalize(r.debit);
    const credit = Money.normalize(r.credit);
    const balance = Money.subtract(debit, credit);
    return {
      code: r.code, nameAr: r.name_ar, type: r.account_type,
      debit: Number(debit), credit: Number(credit),
      balanceDebit: Money.isPositive(balance) ? Number(balance) : 0,
      balanceCredit: Money.compare(balance, '0') < 0 ? Number(Money.subtract('0', balance)) : 0
    };
  });
  const sumMoney = (vals) => vals.reduce((acc, v) => Money.add(acc, Money.normalize(v)), '0.00');
  const totalDebit = sumMoney(accounts.map((a) => a.debit));
  const totalCredit = sumMoney(accounts.map((a) => a.credit));
  return {
    from: from || null, to: to || null,
    accounts,
    totalDebit: Number(totalDebit),
    totalCredit: Number(totalCredit),
    balanced: Money.equals(totalDebit, totalCredit)
  };
}

async function incomeStatement({ from, to } = {}, user) {
  requireDb();
  const tb = await trialBalance({ from, to }, user);
  const revenues = tb.accounts.filter((a) => a.type === 'revenue');
  const expenses = tb.accounts.filter((a) => a.type === 'expense');
  // Revenue natural credit → net revenue = credit - debit (exact cents)
  const net = (a, side) => (side === 'cr' ? Money.subtract(Money.normalize(a.credit), Money.normalize(a.debit))
    : Money.subtract(Money.normalize(a.debit), Money.normalize(a.credit)));
  const total = (list, side) => list.reduce((acc, a) => Money.add(acc, net(a, side)), '0.00');
  const totalRevenue = total(revenues, 'cr');
  const totalExpense = total(expenses, 'dr');
  return {
    from: from || null, to: to || null,
    revenues: revenues.map((a) => ({ code: a.code, nameAr: a.nameAr, amount: Number(net(a, 'cr')) })),
    expenses: expenses.map((a) => ({ code: a.code, nameAr: a.nameAr, amount: Number(net(a, 'dr')) })),
    totalRevenue: Number(totalRevenue),
    totalExpense: Number(totalExpense),
    netIncome: Number(Money.subtract(totalRevenue, totalExpense))
  };
}

async function accountStatement(accountCode, { from, to } = {}, user) {
  requireDb();
  const base = [branchOf(user), accountCode];
  const scope = "e.branch_id = $1 AND e.status = 'posted' AND jl.account_code = $2";
  let opening = '0.00';
  if (from) {
    const { rows: [r] } = await getPool().query(
      `SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS balance
         FROM journal_lines jl JOIN journal_entries e ON e.id = jl.entry_id
        WHERE ${scope} AND e.entry_date < $3::date`, [...base, from]);
    opening = Money.normalize(r.balance ?? '0');
  }
  const params = [...base];
  let dateFilter = '';
  if (from) { params.push(from); dateFilter += ` AND e.entry_date >= $${params.length}::date`; }
  if (to) { params.push(to); dateFilter += ` AND e.entry_date <= $${params.length}::date`; }
  const { rows } = await getPool().query(
    `SELECT e.id AS entry_id, e.entry_number, e.entry_date::text AS entry_date, e.created_at, e.reference_type, e.reference_id,
            e.description, jl.debit, jl.credit, jl.line_memo
       FROM journal_lines jl
       JOIN journal_entries e ON e.id = jl.entry_id
      WHERE ${scope} ${dateFilter}
      ORDER BY e.entry_date, e.id, jl.id`, params);
  let running = opening;
  let totalDebit = '0.00';
  let totalCredit = '0.00';
  const lines = rows.map((r) => {
    const debit = Money.normalize(r.debit || 0);
    const credit = Money.normalize(r.credit || 0);
    running = Money.add(running, Money.subtract(debit, credit));
    totalDebit = Money.add(totalDebit, debit);
    totalCredit = Money.add(totalCredit, credit);
    return {
      entryId: r.entry_id, entryNumber: r.entry_number, entryDate: r.entry_date, createdAt: r.created_at,
      referenceType: r.reference_type || 'manual', referenceId: r.reference_id,
      description: r.description || r.line_memo,
      debit: Number(debit), credit: Number(credit), balance: Number(running)
    };
  });
  return {
    accountCode, from: from || null, to: to || null, lines,
    openingBalance: Number(opening), totalDebit: Number(totalDebit), totalCredit: Number(totalCredit),
    closingBalance: Number(running)
  };
}

async function dashboard(user) {
  requireDb();
  const today = businessToday();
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

const REFERENCE_LABELS = {
  payment: 'تحصيل / استرداد', invoice_issue: 'إصدار فاتورة', invoice_unissue: 'إخراج فاتورة لم تُعتمد', invoice_void: 'إلغاء فاتورة', invoice_adjust: 'تعديل فاتورة', invoice_credit: 'إشعار دائن (استرداد)',
  insurance_claim: 'مطالبة تأمين', pharmacy_sale: 'بيع صيدلية', pharmacy_sale_void: 'إلغاء بيع صيدلية',
  pharmacy_purchase: 'شراء صيدلية', pharmacy_writeoff: 'إعدام أدوية', stock_receipt: 'استلام مخزون بلا فاتورة', stock_issue: 'صرف مخزون',
  pharmacy_credit_collection: 'تحصيل بيع صيدلية آجل', stock_count: 'تسوية جرد', goods_receipt: 'استلام أمر شراء', supplier_invoice: 'فاتورة مورد', supplier_payment: 'سداد مورد',
  payroll_accrual: 'استحقاق مرتبات', payroll_payment: 'صرف مرتبات',
  surgery: 'عملية جراحية', other_income: 'إيراد آخر', cash_expense: 'مصروف خزنة', cash_deposit: 'توريد نقدية', shift_variance: 'عجز أو زيادة وردية', journal_reversal: 'عكس قيد', patient_deposit: 'دفعة مقدمة من مريض', patient_deposit_refund: 'رد دفعة مقدمة', payroll_remittance: 'توريد استقطاعات الرواتب', opening_float: 'عهدة افتتاحية', team_fee_payment: 'صرف أتعاب فريق طبي', manual: 'قيد يدوي'
};
const referenceLabel = (type) => REFERENCE_LABELS[type] || (type ? type : REFERENCE_LABELS.manual);

/**
 * Every financial operation in the program is a posted journal entry. This lists them with the
 * data of the document that caused them (patient, invoice, receipt, payment method, user),
 * so accounting sees one box instead of hunting across screens.
 */
async function listTransactions({ from, to, type, q, method, status, by, minAmount, maxAmount, limit = 100 } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['je.branch_id = $1'];
  if (from) { params.push(from); where.push(`je.entry_date >= $${params.length}::date`); }
  if (to) { params.push(to); where.push(`je.entry_date <= $${params.length}::date`); }
  if (type === 'manual') where.push('je.reference_type IS NULL');
  else if (type) { params.push(type); where.push(`je.reference_type = $${params.length}`); }
  if (['cash', 'card', 'transfer'].includes(method)) { params.push(method); where.push(`p.method = $${params.length}`); }
  if (['posted', 'voided', 'draft'].includes(status)) { params.push(status); where.push(`je.status = $${params.length}`); }
  if (by && String(by).trim()) { params.push(`%${String(by).trim()}%`); where.push(`u.full_name ILIKE $${params.length}`); }
  const amountSql = '(SELECT COALESCE(SUM(debit), 0) FROM journal_lines WHERE entry_id = je.id)';
  if (minAmount !== undefined && minAmount !== '' && Number.isFinite(Number(minAmount))) { params.push(Number(minAmount)); where.push(`${amountSql} >= $${params.length}`); }
  if (maxAmount !== undefined && maxAmount !== '' && Number.isFinite(Number(maxAmount))) { params.push(Number(maxAmount)); where.push(`${amountSql} <= $${params.length}`); }
  if (q && String(q).trim()) {
    params.push(`%${String(q).trim()}%`);
    const n = params.length;
    where.push(`(je.entry_number ILIKE $${n} OR je.description ILIKE $${n} OR pt.full_name ILIKE $${n}
      OR pt.mrn ILIKE $${n} OR i.invoice_number ILIKE $${n} OR p.receipt_number ILIKE $${n} OR p.book_receipt_number ILIKE $${n})`);
  }
  params.push(Math.min(Number(limit) || 100, 300));
  const { rows } = await getPool().query(
    `SELECT je.id, je.entry_number, je.entry_date, je.created_at, je.description, je.reference_type, je.reference_id, je.status,
            (SELECT COALESCE(SUM(debit), 0) FROM journal_lines WHERE entry_id = je.id) AS amount,
            u.full_name AS created_by_name,
            pt.full_name AS patient_name, pt.mrn AS patient_mrn,
            i.invoice_number, p.receipt_number, p.book_receipt_number, p.method AS payment_method, p.kind AS payment_kind
       FROM journal_entries je
       LEFT JOIN users u ON u.id = je.created_by
       LEFT JOIN payments p ON p.id = CASE WHEN je.reference_type = 'payment' AND je.reference_id ~ '^[0-9]+$' THEN je.reference_id::int END
       LEFT JOIN invoices i ON i.id = CASE
            WHEN je.reference_type = 'payment' THEN p.invoice_id
            WHEN je.reference_type LIKE 'invoice\\_%' AND je.reference_id ~ '^[0-9]+$' THEN je.reference_id::int END
       LEFT JOIN patients pt ON pt.id = i.patient_id
      WHERE ${where.join(' AND ')}
      ORDER BY je.created_at DESC, je.id DESC LIMIT $${params.length}`, params);
  return rows.map((r) => ({
    id: r.id, entryNumber: r.entry_number, entryDate: r.entry_date, createdAt: r.created_at,
    description: r.description, status: r.status,
    referenceType: r.reference_type, referenceLabel: referenceLabel(r.reference_type), referenceId: r.reference_id,
    amount: Number(r.amount), createdByName: r.created_by_name || null,
    patientName: r.patient_name || null, patientMrn: r.patient_mrn || null,
    invoiceNumber: r.invoice_number || null, receiptNumber: r.receipt_number || null,
    bookReceiptNumber: r.book_receipt_number || null,
    paymentMethod: r.payment_method || null, paymentKind: r.payment_kind || null
  }));
}

/** Full data of the document behind a journal entry (null for entries with no linked document). */
async function loadSource(q, referenceType, referenceId) {
  if (!referenceType || !/^[0-9]+$/.test(String(referenceId || ''))) return null;
  const id = Number(referenceId);
  let invoiceId = null;
  let payment = null;
  if (referenceType === 'payment') {
    const { rows } = await q.query(
      `SELECT p.id, p.receipt_number, p.book_receipt_number, p.kind, p.method, p.amount, p.reason, p.created_at,
              p.shift_id, p.invoice_id, u.full_name AS cashier_name
         FROM payments p LEFT JOIN users u ON u.id = p.created_by WHERE p.id = $1`, [id]);
    if (!rows[0]) return null;
    payment = {
      receiptNumber: rows[0].receipt_number, bookReceiptNumber: rows[0].book_receipt_number,
      kind: rows[0].kind, method: rows[0].method, amount: Number(rows[0].amount), reason: rows[0].reason,
      createdAt: rows[0].created_at, shiftId: rows[0].shift_id, cashierName: rows[0].cashier_name
    };
    invoiceId = rows[0].invoice_id;
  } else if (referenceType.startsWith('invoice_')) {
    invoiceId = id;
  } else {
    return null;
  }
  const { rows: inv } = await q.query(
    `SELECT i.id, i.invoice_number, i.total, i.paid_amount, i.status, i.created_at, i.voided_at, i.void_reason,
            pt.full_name AS patient_name, pt.mrn AS patient_mrn, u.full_name AS created_by_name
       FROM invoices i JOIN patients pt ON pt.id = i.patient_id LEFT JOIN users u ON u.id = i.created_by
      WHERE i.id = $1`, [invoiceId]);
  if (!inv[0]) return { payment, invoice: null };
  const { rows: items } = await q.query(
    `SELECT description, amount, quantity FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [invoiceId]);
  const i = inv[0];
  return {
    payment,
    invoice: {
      invoiceNumber: i.invoice_number, status: i.status, total: Number(i.total), paidAmount: Number(i.paid_amount),
      createdAt: i.created_at, createdByName: i.created_by_name, voidedAt: i.voided_at, voidReason: i.void_reason,
      patientName: i.patient_name, patientMrn: i.patient_mrn,
      items: items.map((x) => ({ description: x.description, amount: Number(x.amount), quantity: Number(x.quantity) }))
    }
  };
}

async function getTransaction(id, user) {
  requireDb();
  const pool = getPool();
  const entry = await getJournal(id, user, pool);
  const { rows } = await pool.query(
    `SELECT u.full_name FROM journal_entries je LEFT JOIN users u ON u.id = je.created_by WHERE je.id = $1`, [id]);
  return {
    ...entry,
    referenceLabel: referenceLabel(entry.referenceType),
    createdByName: rows[0]?.full_name || null,
    source: await loadSource(pool, entry.referenceType, entry.referenceId)
  };
}

const FUND_NAMES = { 1110: 'الخزنة الرئيسية', 1200: 'البنك' };

/**
 * F-CASH-02: money cannot leave the main safe (1110) or the bank (1200) beyond what the books say they
 * hold for the branch. The bank may run an overdraft only up to the limit the treasury settings name
 * (bankOverdraftLimit, 0 unless set). Payments from the same account and branch are serialised so two
 * of them cannot both pass on the same balance.
 */
async function assertFunds(client, accountCode, amount, branchId) {
  const code = String(accountCode);
  if (!FUND_NAMES[code]) return;
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1), $2)', [`funds:${code}`, branchId]);
  const { rows: [r] } = await client.query(
    `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(14,2)::text AS balance
       FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.branch_id = $1 AND e.status = 'posted' AND l.account_code = $2`, [branchId, code]);
  let allowance = '0.00';
  if (code === Accounts.BANK) {
    const { rows: [t] } = await client.query("SELECT value->>'bankOverdraftLimit' AS v FROM settings WHERE key = 'treasury'");
    const limit = Number(t?.v);
    if (Number.isFinite(limit) && limit > 0) allowance = Money.normalize(limit);
  }
  const need = Money.normalize(amount);
  const available = Money.add(r.balance, allowance);
  if (Money.compare(need, available) > 0) {
    throw new AppError(ErrorCodes.CONFLICT,
      `رصيد ${FUND_NAMES[code]} في الدفاتر (${r.balance}) لا يكفي لصرف ${need}`, 409,
      { account: code, balance: r.balance, overdraftLimit: allowance, required: need });
  }
  return r.balance;
}

module.exports = {
  assertFunds, reverseJournal,
  Accounts, accountForMethod, postEntry, postBalancedJournal, getEntriesByReference,
  hasAccrual, postInvoiceAccrual, reverseInvoiceAccrual, adjustInvoiceAccrual, postInvoiceCredit,
  listAccounts, upsertAccount, postJournal, getJournal, listJournals, listTransactions, getTransaction,
  trialBalance, incomeStatement, accountStatement, dashboard, assertPeriodOpen
};
