/**
 * Cashbox: other revenues and cash expenses
 * - Other revenue: the cashier collects an amount that is not a patient invoice (e.g. a doctor's
 *   commission to the hospital). The item comes from a catalog kept by accounting.
 * - Expense: the cashier only REQUESTS it. Nothing leaves the drawer until an accountant approves.
 *   No automatic approval: a request stays pending for as long as nobody decides it.
 * - Every collection / approved expense is a posted journal entry (ledger.postEntry) and moves the
 *   drawer of the shift it belongs to, so it is counted when that shift closes.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const ledger = require('../ledger/ledger.service');
const { EXPECTED_SQL } = require('./cashier.service');
const doctorStatement = require('../doctor-statement/doctor-statement.service');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الخزينة تحتاج قاعدة بيانات', 503);
}
const branchOf = (user) => user.branchId || 1;

const rowToItem = (r) => ({ id: r.id, nameAr: r.name_ar, accountCode: r.account_code, accountName: r.account_name || null, active: r.active });
const rowToReceipt = (r) => ({
  id: r.id, receiptNumber: r.receipt_number, shiftId: r.shift_id, itemId: r.item_id, itemName: r.item_name || null,
  amount: r.amount, method: r.method, payerName: r.payer_name, notes: r.notes || null,
  receivedBy: r.received_by, receivedByName: r.received_by_name || null, createdAt: r.created_at
});
const rowToExpense = (r) => ({
  id: r.id, requestNumber: r.request_number, amount: r.amount, beneficiary: r.beneficiary, reason: r.reason,
  expenseAccount: r.expense_account, expenseAccountName: r.expense_account_name || null, status: r.status,
  requestedBy: r.requested_by, requestedByName: r.requested_by_name || null, requestedAt: r.requested_at,
  decidedBy: r.decided_by, decidedByName: r.decided_by_name || null, decidedAt: r.decided_at,
  decisionNote: r.decision_note || null, requestedShiftId: r.requested_shift_id, paidShiftId: r.paid_shift_id,
  doctorEmployeeId: r.doctor_employee_id || null, doctorName: r.doctor_name || null
});

// ---------- other-revenue catalog (kept by accounting) ----------
async function listIncomeItems({ includeInactive = false } = {}) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT i.*, a.name_ar AS account_name FROM other_income_items i
       JOIN chart_of_accounts a ON a.code = i.account_code
      ${includeInactive ? '' : 'WHERE i.active'} ORDER BY i.active DESC, i.name_ar`);
  return rows.map(rowToItem);
}

async function assertAccount(client, code, type) {
  const { rows } = await client.query(
    'SELECT 1 FROM chart_of_accounts WHERE code = $1 AND account_type = $2 AND is_postable AND active', [code, type]);
  if (!rows[0]) throw new AppError(ErrorCodes.VALIDATION_ERROR,
    type === 'revenue' ? 'حساب الإيراد غير صالح' : 'حساب المصروف غير صالح', 400);
}

async function saveIncomeItem({ id, nameAr, accountCode = '4300', active = true }, user) {
  requireDb();
  try {
    return await withTransaction(async (client) => {
      await assertAccount(client, accountCode, 'revenue');
      let rows;
      if (id) {
        ({ rows } = await client.query(
          'UPDATE other_income_items SET name_ar = $2, account_code = $3, active = $4 WHERE id = $1 RETURNING *',
          [id, nameAr, accountCode, active]));
        if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'البند غير موجود', 404);
      } else {
        ({ rows } = await client.query(
          'INSERT INTO other_income_items (name_ar, account_code, active, created_by) VALUES ($1,$2,$3,$4) RETURNING *',
          [nameAr, accountCode, active, user.id]));
      }
      await audit.record(client, { user, action: id ? 'cashbox.income_item.update' : 'cashbox.income_item.create',
        entity: 'other_income_item', entityId: rows[0].id, after: { nameAr, accountCode, active } });
      return rowToItem(rows[0]);
    }, user);
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'يوجد بند بنفس الاسم', 409);
    throw err;
  }
}

async function listExpenseAccounts() {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT code, name_ar FROM chart_of_accounts
      WHERE account_type = 'expense' AND is_postable AND active ORDER BY code`);
  return rows.map((r) => ({ code: r.code, nameAr: r.name_ar }));
}

async function openShiftOf(client, userId) {
  const { rows } = await client.query("SELECT * FROM shifts WHERE user_id = $1 AND status = 'open' FOR UPDATE", [userId]);
  return rows[0] || null;
}

// ---------- other revenues ----------
async function collectOtherIncome({ itemId, amount, method = 'cash', payerName, notes }, user) {
  requireDb();
  return withTransaction(async (client) => {
    const shift = await openShiftOf(client, user.id);
    if (!shift) throw new AppError(ErrorCodes.CONFLICT, 'افتح وردية أولاً قبل التحصيل', 409);
    const { rows: [item] } = await client.query('SELECT * FROM other_income_items WHERE id = $1 AND active', [itemId]);
    if (!item) throw new AppError(ErrorCodes.NOT_FOUND, 'بند الإيراد غير موجود أو موقوف', 404);
    const { rows: [rec] } = await client.query(
      `INSERT INTO other_receipts (receipt_number, shift_id, item_id, amount, method, payer_name, notes, received_by, branch_id)
       VALUES ('OR' || lpad(nextval('other_receipt_seq')::text, 6, '0'), $1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [shift.id, item.id, amount, method, payerName, notes || null, user.id, branchOf(user)]);
    await ledger.postEntry(client, {
      referenceType: 'other_income', referenceId: rec.id,
      debitAccount: ledger.accountForMethod(method), creditAccount: item.account_code, amount,
      description: `إيراد آخر · ${item.name_ar} · ${payerName} · ${rec.receipt_number}`,
      branchId: branchOf(user), createdBy: user.id
    });
    await audit.record(client, { user, action: 'cashbox.collect', entity: 'other_receipt', entityId: rec.id,
      after: { item: item.name_ar, amount, method, payerName, shiftId: shift.id } });
    return rowToReceipt({ ...rec, item_name: item.name_ar });
  }, user);
}

async function listReceipts({ shiftId } = {}, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT r.*, i.name_ar AS item_name, u.full_name AS received_by_name
       FROM other_receipts r JOIN other_income_items i ON i.id = r.item_id JOIN users u ON u.id = r.received_by
      WHERE r.branch_id = $1 AND r.shift_id = COALESCE($2::int, (SELECT id FROM shifts WHERE user_id = $3 AND status = 'open'))
      ORDER BY r.created_at DESC`, [branchOf(user), shiftId || null, user.id]);
  return rows.map(rowToReceipt);
}

// Unified, branch-scoped cashbox history: invoice payments/refunds, other receipts,
// expense requests, and shift opening/closing movements in one chronological feed.
async function listOperations({ from, to, type, method, q, limit = 200 } = {}, user) {
  requireDb();
  const validDate = (value) => value && /^\d{4}-\d{2}-\d{2}$/.test(String(value)) ? String(value) : null;
  const end = new Date();
  const start = new Date(end.getTime() - (30 * 24 * 60 * 60 * 1000));
  const iso = (date) => date.toISOString().slice(0, 10);
  const fromDate = validDate(from) || iso(start);
  const toDate = validDate(to) || iso(end);
  const params = [branchOf(user), fromDate, toDate];
  const filters = ['operation_branch_id = $1', 'created_at >= $2::date', "created_at < ($3::date + INTERVAL '1 day')"];
  if (['invoice_payment', 'other_income', 'cash_expense', 'shift'].includes(type)) { params.push(type); filters.push(`operation_type = $${params.length}`); }
  if (['cash', 'card', 'transfer'].includes(method)) { params.push(method); filters.push(`method = $${params.length}`); }
  if (q && String(q).trim()) {
    params.push(`%${String(q).trim()}%`);
    filters.push(`(reference ILIKE $${params.length} OR receipt_number ILIKE $${params.length} OR book_receipt_number ILIKE $${params.length} OR counterparty ILIKE $${params.length} OR actor_name ILIKE $${params.length} OR description ILIKE $${params.length})`);
  }
  params.push(Math.min(Math.max(Number(limit) || 200, 1), 500));
  const { rows } = await getPool().query(`
    WITH operations AS (
      SELECT p.id::text AS id, 'invoice_payment' AS operation_type, p.kind AS kind, i.status AS status,
             i.invoice_number AS reference, p.receipt_number, p.book_receipt_number, p.amount, p.method, pat.full_name AS counterparty, pat.mrn,
             CONCAT_WS(' · ', CASE WHEN p.kind = 'refund' THEN 'استرداد فاتورة' ELSE 'تحصيل فاتورة' END, NULLIF(p.reason, '')) AS description,
             u.full_name AS actor_name, NULL::text AS approver_name, p.created_at, p.shift_id, p.branch_id AS operation_branch_id
        FROM payments p JOIN invoices i ON i.id = p.invoice_id
        LEFT JOIN patients pat ON pat.id = i.patient_id LEFT JOIN users u ON u.id = p.created_by
      UNION ALL
      SELECT r.id::text, 'other_income', 'receipt', 'posted', r.receipt_number, r.receipt_number, NULL, r.amount, r.method,
             r.payer_name, NULL, CONCAT_WS(' · ', i.name_ar, NULLIF(r.notes, '')), u.full_name, NULL::text, r.created_at, r.shift_id, r.branch_id
        FROM other_receipts r JOIN other_income_items i ON i.id = r.item_id LEFT JOIN users u ON u.id = r.received_by
      UNION ALL
      SELECT e.id::text, 'cash_expense', 'expense', e.status, e.request_number, NULL, NULL, e.amount, NULL,
             e.beneficiary, NULL, CONCAT_WS(' · ', e.reason, NULLIF(e.decision_note, '')), u.full_name, ud.full_name,
             e.requested_at, e.requested_shift_id, e.branch_id
        FROM cash_expense_requests e LEFT JOIN users u ON u.id = e.requested_by LEFT JOIN users ud ON ud.id = e.decided_by
      UNION ALL
      SELECT s.id::text, 'shift', 'shift_open', s.status, ('SHIFT-' || s.id), NULL, NULL, s.opening_balance, 'cash',
             u.full_name, NULL::text, 'فتح وردية', u.full_name, NULL::text, s.opened_at, s.id, s.branch_id
        FROM shifts s JOIN users u ON u.id = s.user_id
      UNION ALL
      SELECT s.id::text, 'shift', 'shift_close', s.status, ('SHIFT-' || s.id), NULL, NULL, s.closing_balance, 'cash',
             u.full_name, NULL::text, 'إقفال وردية', u.full_name, NULL::text, s.closed_at, s.id, s.branch_id
        FROM shifts s JOIN users u ON u.id = s.closed_by
       WHERE s.closed_at IS NOT NULL
    )
    SELECT * FROM operations WHERE ${filters.join(' AND ')}
    ORDER BY created_at DESC LIMIT $${params.length}`, params);
  return rows.map((r) => ({
    id: `${r.operation_type}:${r.id}`, type: r.operation_type, kind: r.kind, status: r.status,
    reference: r.reference, receiptNumber: r.receipt_number, bookReceiptNumber: r.book_receipt_number,
    amount: r.amount, method: r.method, counterparty: r.counterparty,
    mrn: r.mrn, description: r.description, actorName: r.actor_name, approverName: r.approver_name,
    flow: r.kind === 'payment' || r.kind === 'receipt' ? 'in' : r.kind === 'refund' || r.kind === 'expense' ? 'out' : 'neutral',
    createdAt: r.created_at,
    shiftId: r.shift_id
  }));
}

// ---------- expenses (request -> accountant approval) ----------
async function requestExpense({ amount, beneficiary, reason, expenseAccount = '5200', doctorEmployeeId = null }, user) {
  requireDb();
  return withTransaction(async (client) => {
    const shift = await openShiftOf(client, user.id);
    if (!shift) throw new AppError(ErrorCodes.CONFLICT, 'افتح وردية أولاً قبل طلب الصرف', 409);
    // A payout to a doctor is settled against his account (2440), not booked as an expense
    if (doctorEmployeeId) {
      const doc = await doctorStatement.assertCanRequestPayout(client, doctorEmployeeId, amount, user);
      beneficiary = doc.full_name;
      expenseAccount = doctorStatement.PAYABLE;
    } else {
      await assertAccount(client, expenseAccount, 'expense');
    }
    const { rows: [row] } = await client.query(
      `INSERT INTO cash_expense_requests (request_number, amount, beneficiary, reason, expense_account, requested_by, requested_shift_id, branch_id, doctor_employee_id)
       VALUES ('EX' || lpad(nextval('cash_expense_seq')::text, 6, '0'), $1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [amount, beneficiary, reason, expenseAccount, user.id, shift.id, branchOf(user), doctorEmployeeId || null]);
    await audit.record(client, { user, action: 'cashbox.expense.request', entity: 'cash_expense_request', entityId: row.id,
      after: { amount, beneficiary, expenseAccount, doctorEmployeeId: doctorEmployeeId || null } });
    return rowToExpense(row);
  }, user);
}

async function listExpenses({ status, mine = false } = {}, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['e.branch_id = $1'];
  if (['pending', 'approved', 'rejected', 'cancelled'].includes(status)) { params.push(status); where.push(`e.status = $${params.length}`); }
  if (mine) { params.push(user.id); where.push(`e.requested_by = $${params.length}`); }
  const { rows } = await getPool().query(
    `SELECT e.*, a.name_ar AS expense_account_name, ur.full_name AS requested_by_name, ud.full_name AS decided_by_name,
            dr.full_name AS doctor_name
       FROM cash_expense_requests e
       JOIN chart_of_accounts a ON a.code = e.expense_account
       LEFT JOIN employees dr ON dr.id = e.doctor_employee_id
       JOIN users ur ON ur.id = e.requested_by
       LEFT JOIN users ud ON ud.id = e.decided_by
      WHERE ${where.join(' AND ')}
      ORDER BY (e.status = 'pending') DESC, e.requested_at DESC LIMIT 200`, params);
  return rows.map(rowToExpense);
}

async function cancelExpense(id, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM cash_expense_requests WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود', 404);
    if (row.requested_by !== user.id) throw new AppError(ErrorCodes.FORBIDDEN, 'يلغي الطلب من أنشأه فقط', 403);
    if (row.status !== 'pending') throw new AppError(ErrorCodes.CONFLICT, 'الطلب لم يعد معلقاً', 409);
    const { rows: [upd] } = await client.query(
      "UPDATE cash_expense_requests SET status = 'cancelled', decided_at = NOW() WHERE id = $1 RETURNING *", [id]);
    await audit.record(client, { user, action: 'cashbox.expense.cancel', entity: 'cash_expense_request', entityId: id });
    return rowToExpense(upd);
  }, user);
}

async function decideExpense(id, { decision, note, expenseAccount }, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [row] } = await client.query('SELECT * FROM cash_expense_requests WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود', 404);
    if (row.status !== 'pending') throw new AppError(ErrorCodes.CONFLICT, 'تم البت في هذا الطلب بالفعل', 409);
    if (row.requested_by === user.id) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك اعتماد طلب صرف أنشأته بنفسك', 403);
    }
    if (decision === 'reject') {
      if (!note) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اكتب سبب الرفض', 400);
      const { rows: [upd] } = await client.query(
        `UPDATE cash_expense_requests SET status = 'rejected', decided_by = $2, decided_at = NOW(), decision_note = $3
          WHERE id = $1 RETURNING *`, [id, user.id, note]);
      await audit.record(client, { user, action: 'cashbox.expense.reject', entity: 'cash_expense_request', entityId: id, after: { note } });
      return rowToExpense(upd);
    }
    // approve: the money leaves the drawer of the requester's CURRENT open shift
    const shift = await openShiftOf(client, row.requested_by);
    if (!shift) throw new AppError(ErrorCodes.CONFLICT, 'لا توجد وردية مفتوحة لصاحب الطلب، لا يمكن الصرف الآن', 409);
    const isDoctorPayout = !!row.doctor_employee_id;
    const account = isDoctorPayout ? doctorStatement.PAYABLE : (expenseAccount || row.expense_account);
    if (!isDoctorPayout) await assertAccount(client, account, 'expense');
    const { rows: [{ expected }] } = await client.query(EXPECTED_SQL, [shift.id]);
    if (Number(expected) < Number(row.amount)) {
      throw new AppError(ErrorCodes.CONFLICT, `رصيد الدرج (${Number(expected).toFixed(2)}) لا يكفي لهذا المبلغ`, 409);
    }
    const { rows: [upd] } = await client.query(
      `UPDATE cash_expense_requests SET status = 'approved', decided_by = $2, decided_at = NOW(), decision_note = $3,
         expense_account = $4, paid_shift_id = $5 WHERE id = $1 RETURNING *`,
      [id, user.id, note || null, account, shift.id]);
    if (isDoctorPayout) {
      await doctorStatement.recordPayout(client, {
        employeeId: row.doctor_employee_id, amount: row.amount, expenseRequestId: id,
        requestNumber: row.request_number, user });
    }
    await ledger.postEntry(client, {
      referenceType: 'cash_expense', referenceId: id,
      debitAccount: account, creditAccount: ledger.Accounts.CASH, amount: row.amount,
      description: `مصروف خزنة · ${row.beneficiary} · ${row.request_number}`,
      branchId: branchOf(user), createdBy: user.id
    });
    await audit.record(client, { user, action: 'cashbox.expense.approve', entity: 'cash_expense_request', entityId: id,
      after: { amount: row.amount, account, shiftId: shift.id } });
    return rowToExpense(upd);
  }, user);
}

/** Doctors the treasury can pay out to: names only (balances are for the accountant; the server checks the balance on request). */
async function listPayableDoctors(user) {
  requireDb();
  const { rows } = await getPool().query(
    'SELECT id, full_name, employee_code FROM employees WHERE branch_id = $1 AND is_doctor AND is_active ORDER BY full_name',
    [branchOf(user)]);
  return rows.map((r) => ({ id: r.id, name: r.full_name, code: r.employee_code }));
}

module.exports = {
  listPayableDoctors,
  listIncomeItems, saveIncomeItem, listExpenseAccounts,
  collectOtherIncome, listReceipts,
  listOperations,
  requestExpense, listExpenses, cancelExpense, decideExpense
};
