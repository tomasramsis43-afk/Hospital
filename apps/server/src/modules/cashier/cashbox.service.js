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
const { treasurySettings } = require('./treasury-settings');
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
  doctorEmployeeId: r.doctor_employee_id || null, doctorName: r.doctor_name || null,
  attachmentName: r.attachment_name || null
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
  const params = [branchOf(user), validDate(from), validDate(to)];
  const filters = ['operation_branch_id = $1', 'created_at >= COALESCE($2::date, CURRENT_DATE - 30)', 'created_at < COALESCE($3::date, CURRENT_DATE) + 1'];
  if (['invoice_payment', 'other_income', 'cash_expense', 'cash_deposit', 'shift'].includes(type)) { params.push(type); filters.push(`operation_type = $${params.length}`); }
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
      SELECT e.id::text, 'cash_expense', 'expense', e.status, e.request_number, NULL, NULL, e.amount, 'cash',
             e.beneficiary, NULL, CONCAT_WS(' · ', e.reason, NULLIF(e.decision_note, '')), u.full_name, ud.full_name,
             CASE WHEN e.status = 'approved' THEN e.decided_at ELSE e.requested_at END,
             COALESCE(e.paid_shift_id, e.requested_shift_id), e.branch_id
        FROM cash_expense_requests e LEFT JOIN users u ON u.id = e.requested_by LEFT JOIN users ud ON ud.id = e.decided_by
      UNION ALL
      SELECT d.id::text, 'cash_deposit', 'deposit', 'posted', d.deposit_number, d.slip_number, NULL, d.amount, 'cash',
             CASE WHEN d.destination = 'bank' THEN 'البنك' ELSE 'الخزنة الرئيسية' END, NULL, COALESCE(d.notes, 'توريد نقدية'),
             u.full_name, NULL::text, d.created_at, d.shift_id, d.branch_id
        FROM cash_deposits d JOIN users u ON u.id = d.created_by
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
    flow: r.kind === 'payment' || r.kind === 'receipt' ? 'in'
      : r.kind === 'refund' || r.kind === 'deposit' || (r.kind === 'expense' && r.status === 'approved') ? 'out' : 'neutral',
    createdAt: r.created_at,
    shiftId: r.shift_id
  }));
}

// ---------- expenses (request -> accountant approval) ----------
const ATTACHMENT_TYPES = {
  'image/jpeg': [0xff, 0xd8, 0xff], 'image/png': [0x89, 0x50, 0x4e, 0x47], 'application/pdf': [0x25, 0x50, 0x44, 0x46]
};

function decodeAttachment(attachment) {
  if (!attachment) return null;
  const data = Buffer.from(attachment.data, 'base64');
  const magic = ATTACHMENT_TYPES[attachment.type];
  if (!magic || !magic.every((byte, i) => data[i] === byte)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المرفق يجب أن يكون صورة JPG أو PNG أو ملف PDF', 400);
  }
  if (data.length > 700 * 1024) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حجم المرفق أكبر من 700 كيلوبايت', 400);
  return { name: attachment.name, type: attachment.type, data };
}

/**
 * F-CASH-04: what the treasury may still pay a service provider: the cost released to them by collected
 * invoices, less what was already paid and (when asking) less requests still waiting for approval.
 * Locks the provider so two requests cannot both take the same balance.
 */
async function assertProviderOwed(client, providerId, amount, branchId, { includePending }) {
  const { rows: [provider] } = await client.query(
    'SELECT id, name FROM service_providers WHERE id = $1 AND branch_id = $2 FOR UPDATE', [providerId, branchId]);
  if (!provider) throw new AppError(ErrorCodes.NOT_FOUND, 'المورد غير موجود', 404);
  const { rows: [r] } = await client.query(
    `SELECT COALESCE((SELECT SUM(ii.cost_released) FROM invoice_items ii WHERE ii.provider_id = $1), 0)
          - COALESCE((SELECT SUM(e.amount) FROM cash_expense_requests e
                       WHERE e.provider_id = $1 AND (e.status = 'approved' OR ($2 AND e.status = 'pending'))), 0) AS available`,
    [providerId, includePending]);
  if (Number(amount) > Number(r.available)) {
    throw new AppError(ErrorCodes.CONFLICT,
      `المستحق للمورد ${Number(r.available).toFixed(2)} فقط${includePending ? ' (بعد الطلبات المعلقة)' : ''}`, 409,
      { available: Number(r.available).toFixed(2) });
  }
  return provider;
}

async function requestExpense({ amount, beneficiary, reason, expenseAccount = '5200', doctorEmployeeId = null, providerId = null, attachment }, user) {
  requireDb();
  const file = decodeAttachment(attachment);
  return withTransaction(async (client) => {
    const shift = await openShiftOf(client, user.id);
    if (!shift) throw new AppError(ErrorCodes.CONFLICT, 'افتح وردية أولاً قبل طلب الصرف', 409);
    // A payout to a doctor is settled against his account (2440), not booked as an expense
    if (doctorEmployeeId) {
      const doc = await doctorStatement.assertCanRequestPayout(client, doctorEmployeeId, amount, user);
      beneficiary = doc.full_name;
      expenseAccount = doctorStatement.PAYABLE;
    } else if (providerId) {
      const provider = await assertProviderOwed(client, providerId, amount, branchOf(user), { includePending: true });
      beneficiary = provider.name;
      expenseAccount = doctorStatement.PROVIDERS_PAYABLE;
    } else {
      await assertAccount(client, expenseAccount, 'expense');
    }
    const { rows: [row] } = await client.query(
      `INSERT INTO cash_expense_requests (request_number, amount, beneficiary, reason, expense_account, requested_by, requested_shift_id, branch_id, doctor_employee_id,
         attachment_name, attachment_type, attachment_data, provider_id)
       VALUES ('EX' || lpad(nextval('cash_expense_seq')::text, 6, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [amount, beneficiary, reason, expenseAccount, user.id, shift.id, branchOf(user), doctorEmployeeId || null,
        file?.name || null, file?.type || null, file?.data || null, doctorEmployeeId ? null : providerId]);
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
    `SELECT e.id, e.request_number, e.amount, e.beneficiary, e.reason, e.expense_account, e.status, e.requested_by,
            e.requested_at, e.decided_by, e.decided_at, e.decision_note, e.requested_shift_id, e.paid_shift_id,
            e.doctor_employee_id, e.attachment_name, a.name_ar AS expense_account_name, ur.full_name AS requested_by_name, ud.full_name AS decided_by_name,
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
    const { directorApprovalAbove } = await treasurySettings(client);
    if (directorApprovalAbove > 0 && Number(row.amount) > directorApprovalAbove
        && !(user.roles || []).some((r) => ['super_admin', 'financial_director'].includes(r))) {
      throw new AppError(ErrorCodes.FORBIDDEN, `المبالغ فوق ${directorApprovalAbove} ج.م يعتمدها المدير المالي`, 403);
    }
    // approve: the money leaves the drawer of the requester's CURRENT open shift
    const shift = await openShiftOf(client, row.requested_by);
    if (!shift) throw new AppError(ErrorCodes.CONFLICT, 'لا توجد وردية مفتوحة لصاحب الطلب، لا يمكن الصرف الآن', 409);
    const isDoctorPayout = !!row.doctor_employee_id;
    const settlesPayable = isDoctorPayout || !!row.provider_id;
    const account = settlesPayable ? row.expense_account : (expenseAccount || row.expense_account);
    if (!settlesPayable) await assertAccount(client, account, 'expense');
    if (row.provider_id && !isDoctorPayout) {
      await assertProviderOwed(client, row.provider_id, row.amount, branchOf(user), { includePending: false });
    }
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

async function getExpenseAttachment(id, user) {
  requireDb();
  const { rows: [row] } = await getPool().query(
    `SELECT attachment_name, attachment_type, attachment_data, requested_by FROM cash_expense_requests
      WHERE id = $1 AND branch_id = $2`, [id, branchOf(user)]);
  const mayReview = (user.roles || []).some((r) => ['super_admin', 'accountant', 'financial_director'].includes(r));
  if (!row?.attachment_data || (!mayReview && row.requested_by !== user.id)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'لا يوجد مرفق', 404);
  }
  return { name: row.attachment_name, type: row.attachment_type, data: row.attachment_data.toString('base64') };
}

// ---------- handover of drawer cash to the bank or the main safe ----------
async function depositCash({ amount, destination, slipNumber, notes }, user) {
  requireDb();
  return withTransaction(async (client) => {
    const shift = await openShiftOf(client, user.id);
    if (!shift) throw new AppError(ErrorCodes.CONFLICT, 'افتح وردية أولاً قبل التوريد', 409);
    const { rows: [{ expected }] } = await client.query(EXPECTED_SQL, [shift.id]);
    if (Number(expected) < Number(amount)) {
      throw new AppError(ErrorCodes.CONFLICT, `رصيد الدرج (${Number(expected).toFixed(2)}) لا يكفي لهذا المبلغ`, 409);
    }
    const { rows: [row] } = await client.query(
      `INSERT INTO cash_deposits (deposit_number, shift_id, amount, destination, slip_number, notes, created_by, branch_id)
       VALUES ('DP' || lpad(nextval('cash_deposit_seq')::text, 6, '0'), $1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [shift.id, amount, destination, slipNumber, notes || null, user.id, branchOf(user)]);
    await ledger.postEntry(client, {
      referenceType: 'cash_deposit', referenceId: row.id,
      debitAccount: destination === 'bank' ? ledger.Accounts.BANK : '1110', creditAccount: ledger.Accounts.CASH, amount,
      description: `توريد ${destination === 'bank' ? 'للبنك' : 'للخزنة الرئيسية'} · إيصال ${slipNumber} · ${row.deposit_number}`,
      branchId: branchOf(user), createdBy: user.id
    });
    await audit.record(client, { user, action: 'cashbox.deposit', entity: 'cash_deposit', entityId: row.id,
      after: { amount, destination, slipNumber, shiftId: shift.id } });
    return { id: row.id, depositNumber: row.deposit_number, amount: row.amount, destination, slipNumber, shiftId: shift.id };
  }, user);
}

/** Doctors the treasury can pay out to: names only (balances are for the accountant; the server checks the balance on request). */
/**
 * Doctors the treasury can pay, each with his account balance (positive: the hospital owes him;
 * negative: he was paid more than he earned) and the payouts still waiting for approval.
 */
async function listPayableDoctors(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT e.id, e.full_name, e.employee_code,
            COALESCE((SELECT SUM(a.credit - a.debit) FROM doctor_account_entries a WHERE a.employee_id = e.id), 0) AS balance,
            COALESCE((SELECT SUM(x.amount) FROM cash_expense_requests x WHERE x.doctor_employee_id = e.id AND x.status = 'pending'), 0) AS pending
       FROM employees e WHERE e.branch_id = $1 AND e.is_doctor AND e.is_active ORDER BY e.full_name`,
    [branchOf(user)]);
  return rows.map((r) => ({ id: r.id, name: r.full_name, code: r.employee_code,
    balance: Number(r.balance).toFixed(2), pending: Number(r.pending).toFixed(2) }));
}

/**
 * Suppliers (service providers) the treasury can pay, each with what the hospital owes them: the cost
 * released to them by collected invoices less what was paid, and the payouts waiting for approval.
 */
async function listPayableProviders(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT p.id, p.name,
            COALESCE((SELECT SUM(ii.cost_released) FROM invoice_items ii WHERE ii.provider_id = p.id), 0)
          - COALESCE((SELECT SUM(x.amount) FROM cash_expense_requests x WHERE x.provider_id = p.id AND x.status = 'approved'), 0) AS balance,
            COALESCE((SELECT SUM(x.amount) FROM cash_expense_requests x WHERE x.provider_id = p.id AND x.status = 'pending'), 0) AS pending
       FROM service_providers p WHERE p.branch_id = $1 ORDER BY p.name`,
    [branchOf(user)]);
  return rows.map((r) => ({ id: r.id, name: r.name,
    balance: Number(r.balance).toFixed(2), pending: Number(r.pending).toFixed(2) }));
}

module.exports = {
  listPayableDoctors, listPayableProviders,
  listIncomeItems, saveIncomeItem, listExpenseAccounts,
  collectOtherIncome, listReceipts,
  listOperations,
  requestExpense, listExpenses, cancelExpense, decideExpense,
  getExpenseAttachment, depositCash
};
