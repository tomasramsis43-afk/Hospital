/**
 * Employee advances and loans.
 * request (HR) -> approve or reject (another person) -> disburse (accounting: main safe or bank)
 * -> monthly installments deducted by generatePayroll -> settled once the approved payroll runs
 * have recovered the whole principal. An advance is repaid in one installment.
 * Disbursement: Dr 1500 custody and advances / Cr 1110 main safe or 1200 bank.
 * Repayment is part of the payroll accrual: Cr 1500 instead of salaries payable.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const { Money } = require('../../core/money/Money');
const audit = require('../../core/audit/audit');
const ledger = require('../ledger/ledger.service');

const branchOf = (user) => user?.branchId || 1;
const cents = (a) => BigInt(Money.normalize(a).replace('.', ''));
const fromCents = (c) => Money.add('0', `${c / 100n}.${String((c < 0n ? -c : c) % 100n).padStart(2, '0')}`);
const KINDS = { advance: 'سلفة', loan: 'قرض' };
const STATUS = {
  pending: 'بانتظار الاعتماد', approved: 'معتمد بانتظار الصرف', rejected: 'مرفوض',
  cancelled: 'ملغي', disbursed: 'جارٍ السداد', settled: 'مسدد'
};
const isSuperAdmin = (user) => (user?.roles || []).includes('super_admin');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'السلف والقروض تحتاج قاعدة بيانات', 503);
}
const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);
const conflict = (msg) => new AppError(ErrorCodes.CONFLICT, msg, 409);

/** Installment for a principal split over n months; the last one takes the remainder. */
function installmentFor(principal, n) {
  const c = cents(principal);
  return fromCents((c + BigInt(n) - 1n) / BigInt(n));
}

const SELECT = `
  SELECT l.*, e.employee_code, e.full_name,
         COALESCE((SELECT SUM(r.amount) FROM employee_loan_repayments r JOIN payroll_runs p ON p.id = r.run_id
                    WHERE r.loan_id = l.id AND p.status IN ('approved', 'paid')), 0) AS repaid,
         rq.full_name AS requested_by_name, dc.full_name AS decided_by_name
    FROM employee_loans l
    JOIN employees e ON e.id = l.employee_id
    LEFT JOIN users rq ON rq.id = l.requested_by
    LEFT JOIN users dc ON dc.id = l.decided_by`;

function mapLoan(r) {
  const principal = Number(r.principal);
  const repaid = Number(r.repaid || 0);
  return {
    id: Number(r.id), employeeId: r.employee_id, employeeCode: r.employee_code, fullName: r.full_name,
    kind: r.kind, kindLabel: KINDS[r.kind], principal, installments: r.installments,
    installmentAmount: Number(r.installment_amount), startYear: r.start_year, startMonth: r.start_month,
    reason: r.reason, status: r.status, statusLabel: STATUS[r.status],
    repaid, remaining: Number(Money.subtract(r.principal, r.repaid || 0)),
    requestedBy: r.requested_by_name || null, requestedAt: r.requested_at,
    decidedBy: r.decided_by_name || null, decidedAt: r.decided_at, decisionNote: r.decision_note,
    disburseMethod: r.disburse_method, disbursedAt: r.disbursed_at, disburseEntryNumber: r.disburse_entry_number,
    settledAt: r.settled_at
  };
}

async function listLoans(user, { status = null, employeeId = null } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const params = [branchOf(user)];
    let where = 'l.branch_id = $1';
    if (status) { params.push(status); where += ` AND l.status = $${params.length}`; }
    if (employeeId) { params.push(Number(employeeId)); where += ` AND l.employee_id = $${params.length}`; }
    const { rows } = await client.query(`${SELECT} WHERE ${where} ORDER BY l.id DESC LIMIT 300`, params);
    return rows.map(mapLoan);
  });
}

async function lockLoan(client, id, user) {
  const { rows } = await client.query(
    'SELECT * FROM employee_loans WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'السلفة أو القرض غير موجود', 404);
  return rows[0];
}

async function getLoan(client, id) {
  const { rows } = await client.query(`${SELECT} WHERE l.id = $1`, [id]);
  return mapLoan(rows[0]);
}

async function requestLoan({ employeeId, kind, principal, installments = 1, startYear, startMonth, reason }, user) {
  requireDb();
  if (!KINDS[kind]) throw bad('النوع: سلفة أو قرض', ['kind']);
  const n = kind === 'advance' ? 1 : Number(installments);
  if (!Number.isInteger(n) || n < 1 || n > 60) throw bad('عدد الأقساط من 1 إلى 60', ['installments']);
  let amount;
  try { amount = Money.normalize(principal); } catch { throw bad('المبلغ غير صالح', ['principal']); }
  if (!Money.isPositive(amount)) throw bad('المبلغ يجب أن يكون أكبر من صفر', ['principal']);
  return withTransaction(async (client) => {
    const emp = await client.query(
      'SELECT id, base_salary FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true',
      [employeeId, branchOf(user)]);
    if (!emp.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الموظف غير موجود أو غير نشط', 404);
    const open = await client.query(
      `SELECT 1 FROM employee_loans WHERE employee_id = $1 AND status IN ('pending', 'approved') LIMIT 1`, [employeeId]);
    if (open.rows[0]) throw conflict('للموظف طلب سلفة أو قرض لم يُبت فيه أو لم يُصرف بعد');
    const { rows } = await client.query(
      `INSERT INTO employee_loans (employee_id, kind, principal, installments, installment_amount, start_year, start_month,
         reason, branch_id, requested_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [employeeId, kind, amount, n, installmentFor(amount, n), startYear, startMonth,
        reason || null, branchOf(user), user?.id ?? null]);
    await audit.record(client, { user, action: 'hr.loan_request', entity: 'employee_loan', entityId: rows[0].id,
      after: { employeeId, kind, principal: amount, installments: n, startYear, startMonth } });
    return getLoan(client, rows[0].id);
  }, user);
}

async function decideLoan(id, { decision, note }, user) {
  requireDb();
  if (decision !== 'approve' && decision !== 'reject') throw bad('القرار: اعتماد أو رفض', ['decision']);
  if (decision === 'reject' && !String(note || '').trim()) throw bad('اكتب سبب الرفض', ['note']);
  return withTransaction(async (client) => {
    const loan = await lockLoan(client, id, user);
    if (loan.status !== 'pending') throw conflict('تم البت في هذا الطلب من قبل');
    if (Number(loan.requested_by) === Number(user?.id) && !isSuperAdmin(user)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك اعتماد طلب سلفة أو قرض قدمته بنفسك', 403);
    }
    const status = decision === 'approve' ? 'approved' : 'rejected';
    await client.query(
      `UPDATE employee_loans SET status = $2, decided_by = $3, decided_at = NOW(), decision_note = $4 WHERE id = $1`,
      [id, status, user?.id ?? null, note || null]);
    await audit.record(client, { user, action: `hr.loan_${decision}`, entity: 'employee_loan', entityId: id,
      before: { status: loan.status }, after: { status, note: note || null } });
    return getLoan(client, id);
  }, user);
}

async function cancelLoan(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const loan = await lockLoan(client, id, user);
    if (!['pending', 'approved'].includes(loan.status)) throw conflict('يُلغى الطلب قبل الصرف فقط');
    await client.query(`UPDATE employee_loans SET status = 'cancelled' WHERE id = $1`, [id]);
    await audit.record(client, { user, action: 'hr.loan_cancel', entity: 'employee_loan', entityId: id,
      before: { status: loan.status } });
    return getLoan(client, id);
  }, user);
}

async function disburseLoan(id, { method }, user) {
  requireDb();
  if (method !== 'cash' && method !== 'bank') throw bad('طريقة الصرف: الخزينة الرئيسية أو البنك', ['method']);
  return withTransaction(async (client) => {
    const loan = await lockLoan(client, id, user);
    if (loan.status !== 'approved') throw conflict('تُصرف السلفة أو القرض بعد الاعتماد فقط');
    const emp = (await client.query('SELECT employee_code, full_name FROM employees WHERE id = $1', [loan.employee_id])).rows[0];
    const amount = Money.normalize(loan.principal);
    await ledger.assertFunds(client, method === 'cash' ? '1110' : '1200', amount, branchOf(user));
    const journal = await ledger.postBalancedJournal(client, {
      description: `${KINDS[loan.kind]} للموظف ${emp.full_name} (${emp.employee_code})`,
      lines: [
        { accountCode: '1500', debit: amount, memo: `${KINDS[loan.kind]} موظف` },
        { accountCode: method === 'cash' ? '1110' : '1200', credit: amount,
          memo: method === 'cash' ? 'صرف من الخزينة الرئيسية' : 'صرف من البنك' }
      ],
      branchId: branchOf(user),
      createdBy: user?.id ?? null,
      referenceType: 'employee_loan',
      referenceId: id
    });
    if (!journal) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تعذر ترحيل قيد الصرف', 500);
    await client.query(
      `UPDATE employee_loans SET status = 'disbursed', disbursed_by = $2, disbursed_at = NOW(),
              disburse_method = $3, disburse_entry_number = $4 WHERE id = $1`,
      [id, user?.id ?? null, method, journal.entryNumber]);
    await audit.record(client, { user, action: 'hr.loan_disburse', entity: 'employee_loan', entityId: id,
      after: { method, amount, journal: journal.entryNumber } });
    return getLoan(client, id);
  }, user);
}

/**
 * Installments due from one employee in a payroll period, capped by what is left of each loan
 * and by `available` (the employee's net before loans). Repayments of other runs that are not
 * yet approved still count, so two drafts never recover the same money twice.
 */
async function installmentsFor(client, { employeeId, runId, year, month, available }) {
  const { rows } = await client.query(
    `SELECT l.id, l.principal, l.installment_amount,
            COALESCE((SELECT SUM(r.amount) FROM employee_loan_repayments r
                       WHERE r.loan_id = l.id AND r.run_id <> $2), 0) AS taken
       FROM employee_loans l
      WHERE l.employee_id = $1 AND l.status = 'disbursed'
        AND (l.start_year, l.start_month) <= ($3::int, $4::int)
      ORDER BY l.disbursed_at, l.id`, [employeeId, runId, year, month]);
  let left = Money.compare(available, 0) > 0 ? Money.normalize(available) : '0.00';
  const out = [];
  for (const l of rows) {
    const remaining = Money.subtract(l.principal, l.taken);
    let due = Money.normalize(l.installment_amount);
    if (Money.compare(remaining, due) < 0) due = remaining;
    if (Money.compare(left, due) < 0) due = left;
    if (!Money.isPositive(due)) continue;
    out.push({ loanId: Number(l.id), amount: due });
    left = Money.subtract(left, due);
  }
  return out;
}

/** After a payroll run is approved: loans whose principal is fully recovered become settled. */
async function settleRecovered(client, runId) {
  await client.query(
    `UPDATE employee_loans l SET status = 'settled', settled_at = NOW()
      WHERE l.status = 'disbursed'
        AND l.id IN (SELECT loan_id FROM employee_loan_repayments WHERE run_id = $1)
        AND l.principal <= (SELECT COALESCE(SUM(r.amount), 0) FROM employee_loan_repayments r
                              JOIN payroll_runs p ON p.id = r.run_id
                             WHERE r.loan_id = l.id AND p.status IN ('approved', 'paid'))`, [runId]);
}

module.exports = { KINDS, STATUS, listLoans, requestLoan, decideLoan, cancelLoan, disburseLoan, installmentsFor, settleRecovered };
