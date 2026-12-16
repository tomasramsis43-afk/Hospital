/**
 * Patient advances (finding F-REV-07 of the forensic audit).
 *
 * Money a patient leaves before the service is owed back to him until it pays for something, so it is
 * a liability: Dr cash or bank / Cr 2460. An invoice paid from the advance is an ordinary payment with
 * method 'deposit' (billing.pay posts Dr 2460 / Cr 1300), and a refund of such an invoice may go back to
 * the advance (method 'deposit' again). Money handed back from the advance is a refund here and, like
 * any refund, needs invoice:refund: the cashier's own or a supervisor's credentials.
 * Cash in and out belongs to the cashier's open shift, so the drawer formulas count it.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { Money } = require('../../core/money/Money');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const ledger = require('../ledger/ledger.service');
const auth = require('../auth/auth.service');
const { hasPermission } = require('../../../../../packages/shared/roles');

const ADVANCES = '2460';
const METHODS = ['cash', 'card', 'transfer'];
const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الدفعات المقدمة تحتاج قاعدة بيانات', 503);
}
const bad = (msg, fields) => new AppError(ErrorCodes.VALIDATION_ERROR, msg, 400, fields ? { fields } : undefined);

// A patient's advance: deposits less refunds, less invoices paid from it, plus invoice refunds put back into it.
const BALANCE_SQL = `
  COALESCE((SELECT SUM(CASE WHEN d.kind = 'deposit' THEN d.amount ELSE -d.amount END) FROM patient_deposits d WHERE d.patient_id = $1), 0)
  - COALESCE((SELECT SUM(CASE WHEN p.kind = 'payment' THEN p.amount ELSE -p.amount END)
                FROM payments p JOIN invoices i ON i.id = p.invoice_id WHERE i.patient_id = $1 AND p.method = 'deposit'), 0)`;

// The same for a whole branch: what account 2460 should hold.
const BRANCH_BALANCE_SQL = `
  COALESCE((SELECT SUM(CASE WHEN d.kind = 'deposit' THEN d.amount ELSE -d.amount END) FROM patient_deposits d WHERE d.branch_id = $1), 0)
  - COALESCE((SELECT SUM(CASE WHEN p.kind = 'payment' THEN p.amount ELSE -p.amount END)
                FROM payments p WHERE p.branch_id = $1 AND p.method = 'deposit'), 0)`;

/** Locks the patient (so two movements cannot both use one balance) and returns the advance balance. */
async function lockBalance(client, patientId, user) {
  const { rows: [patient] } = await client.query(
    'SELECT id, full_name, branch_id FROM patients WHERE id = $1 FOR UPDATE', [patientId]);
  if (!patient || Number(patient.branch_id) !== Number(branchOf(user))) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  const { rows: [r] } = await client.query(`SELECT (${BALANCE_SQL})::numeric(14,2)::text AS balance`, [patientId]);
  return { patient, balance: r.balance };
}

async function openShift(client, user) {
  const { rows: [s] } = await client.query(
    "SELECT id FROM shifts WHERE user_id = $1 AND status = 'open' ORDER BY opened_at DESC, id DESC LIMIT 1 FOR UPDATE", [user.id]);
  return s || null;
}

function checkAmount(amount) {
  if (!/^\d{1,12}(\.\d{1,2})?$/.test(String(amount ?? '')) || !(Number(amount) > 0)) throw bad('مبلغ غير صالح', ['amount']);
  return Money.normalize(amount);
}

const rowToMovement = (r) => ({
  id: r.id, receiptNumber: r.receipt_number, kind: r.kind, method: r.method, amount: Number(r.amount),
  bookReceiptNumber: r.book_receipt_number || null, reason: r.reason || null, invoiceNumber: r.invoice_number || null,
  createdAt: r.created_at, createdBy: r.created_by_name || null, approvedBy: r.approved_by_name || null
});

async function collectDeposit(patientId, { amount, method = 'cash', bookReceiptNumber } = {}, user) {
  requireDb();
  const amt = checkAmount(amount);
  if (!METHODS.includes(method)) throw bad('طريقة الدفع غير صالحة', ['method']);
  if (!bookReceiptNumber || !String(bookReceiptNumber).trim()) throw bad('أدخل رقم سند القبض الدفتري', ['bookReceiptNumber']);
  return withTransaction(async (client) => {
    const shift = await openShift(client, user);
    if (!shift) throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية أولاً قبل استلام أي مبلغ', 409);
    const { patient, balance } = await lockBalance(client, patientId, user);
    const { rows: [row] } = await client.query(
      `INSERT INTO patient_deposits (receipt_number, patient_id, kind, method, amount, shift_id, book_receipt_number, created_by, branch_id)
       VALUES ('DP' || lpad(nextval('patient_deposit_seq')::text, 8, '0'), $1, 'deposit', $2, $3, $4, $5, $6, $7) RETURNING *`,
      [patientId, method, amt, shift.id, String(bookReceiptNumber).trim().slice(0, 60), user.id, branchOf(user)]);
    await ledger.postBalancedJournal(client, {
      description: `دفعة مقدمة من ${patient.full_name} — ${row.receipt_number}`,
      lines: [
        { accountCode: ledger.accountForMethod(method), debit: amt, memo: method === 'cash' ? 'نقدية الدرج' : 'بنك' },
        { accountCode: ADVANCES, credit: amt, memo: 'دفعة مقدمة من مريض' }
      ],
      branchId: branchOf(user), createdBy: user.id, referenceType: 'patient_deposit', referenceId: row.id
    });
    await audit.record(client, { user, action: 'patient.deposit', entity: 'patient', entityId: patientId,
      after: { receipt: row.receipt_number, amount: amt, method } });
    return { ...rowToMovement(row), balance: Number(Money.add(balance, amt)) };
  }, user);
}

async function refundDeposit(patientId, { amount, method = 'cash', reason, approvalUsername, approvalPassword, approvalCode = null } = {}, user) {
  requireDb();
  const amt = checkAmount(amount);
  if (!METHODS.includes(method)) throw bad('طريقة الرد غير صالحة', ['method']);
  if (!reason || !String(reason).trim()) throw bad('سبب الرد مطلوب', ['reason']);
  // Money leaves the drawer: the same rule as any refund (F-SOD-04).
  let approver = null;
  if (!hasPermission(user?.roles || [], 'invoice:refund')) {
    if (!approvalUsername || !approvalPassword) {
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'رد الدفعة المقدمة يحتاج موافقة مشرف', 403, { requiresApproval: true });
    }
    approver = await auth.verifyCredentials(approvalUsername, approvalPassword, 'invoice:refund', approvalCode);
    if (Number(approver.id) === Number(user.id)) throw new AppError(ErrorCodes.FORBIDDEN, 'اعتماد الرد من مشرف غيرك', 403);
  }
  return withTransaction(async (client) => {
    const shift = await openShift(client, user);
    if (method === 'cash' && !shift) throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية أولاً قبل رد أي مبلغ نقدي', 409);
    const { patient, balance } = await lockBalance(client, patientId, user);
    if (Money.compare(amt, balance) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, `رصيد الدفعات المقدمة للمريض ${balance} فقط`, 409, { balance });
    }
    if (method === 'cash') {
      const { EXPECTED_SQL } = require('../cashier/cashier.service');
      const { rows: [{ expected }] } = await client.query(EXPECTED_SQL, [shift.id]);
      if (Number(expected) < Number(amt)) {
        throw new AppError(ErrorCodes.CONFLICT, `رصيد الدرج (${Number(expected).toFixed(2)}) لا يكفي لهذا المبلغ`, 409);
      }
    }
    const { rows: [row] } = await client.query(
      `INSERT INTO patient_deposits (receipt_number, patient_id, kind, method, amount, shift_id, reason, approved_by, created_by, branch_id)
       VALUES ('DR' || lpad(nextval('patient_deposit_seq')::text, 8, '0'), $1, 'refund', $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [patientId, method, amt, shift?.id ?? null, String(reason).trim(), approver ? approver.id : user.id, user.id, branchOf(user)]);
    await ledger.postBalancedJournal(client, {
      description: `رد دفعة مقدمة إلى ${patient.full_name} — ${row.receipt_number}`,
      lines: [
        { accountCode: ADVANCES, debit: amt, memo: 'رد دفعة مقدمة' },
        { accountCode: ledger.accountForMethod(method), credit: amt, memo: method === 'cash' ? 'من نقدية الدرج' : 'من البنك' }
      ],
      branchId: branchOf(user), createdBy: user.id, referenceType: 'patient_deposit_refund', referenceId: row.id
    });
    await audit.record(client, { user, action: 'patient.deposit_refund', entity: 'patient', entityId: patientId,
      after: { receipt: row.receipt_number, amount: amt, method, approvedBy: approver ? approver.id : user.id } });
    return { ...rowToMovement(row), balance: Number(Money.subtract(balance, amt)) };
  }, user);
}

async function getDeposits(patientId, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows: [patient] } = await client.query('SELECT id, branch_id FROM patients WHERE id = $1', [patientId]);
    if (!patient || Number(patient.branch_id) !== Number(branchOf(user))) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    const { rows: [r] } = await client.query(`SELECT (${BALANCE_SQL})::numeric(14,2)::text AS balance`, [patientId]);
    const { rows } = await client.query(
      `SELECT d.id, d.receipt_number, d.kind, d.method, d.amount, d.book_receipt_number, d.reason, NULL AS invoice_number,
              d.created_at, u.full_name AS created_by_name, a.full_name AS approved_by_name
         FROM patient_deposits d LEFT JOIN users u ON u.id = d.created_by LEFT JOIN users a ON a.id = d.approved_by
        WHERE d.patient_id = $1
       UNION ALL
       SELECT p.id, p.receipt_number, CASE WHEN p.kind = 'payment' THEN 'applied' ELSE 'returned' END, p.method, p.amount,
              NULL, p.reason, i.invoice_number, p.created_at, u.full_name, NULL
         FROM payments p JOIN invoices i ON i.id = p.invoice_id LEFT JOIN users u ON u.id = p.created_by
        WHERE i.patient_id = $1 AND p.method = 'deposit'
        ORDER BY created_at DESC`, [patientId]);
    return { patientId: Number(patientId), balance: Number(r.balance), movements: rows.map(rowToMovement) };
  });
}

/** Called by billing.pay inside its transaction before a payment from the advance. */
async function assertCanApply(client, patientId, amount, user) {
  const { balance } = await lockBalance(client, patientId, user);
  if (Money.compare(Money.normalize(amount), balance) > 0) {
    throw new AppError(ErrorCodes.CONFLICT, `رصيد الدفعات المقدمة للمريض ${balance} فقط`, 409, { balance });
  }
}

module.exports = { ADVANCES, BALANCE_SQL, BRANCH_BALANCE_SQL, collectDeposit, refundDeposit, getDeposits, assertCanApply };
