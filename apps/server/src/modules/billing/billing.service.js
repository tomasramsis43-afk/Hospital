/**
 * Billing Service - invoices, payments, refunds, cancellation requests
 * - Reception owns invoice creation, discount and cancellation requests.
 * - Treasury collects payments, prints waiting receipts and reviews requests.
 * - Treasury never edits or voids an invoice directly.
 * - All arithmetic is NUMERIC in PostgreSQL, never JavaScript floats
 * - Payment + invoice update + ledger entry + audit + outbox event: one transaction
 * - Nothing is deleted. Void and refund are new facts with reason, user and time
 * - Invoice rows are locked while changing; `version` backs If-Match checks
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const ledger = require('../ledger/ledger.service');
const { Roles } = require('../../../../../packages/shared/roles');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الفواتير تحتاج قاعدة بيانات', 503);
}

const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const branchOf = (user) => user?.branchId || 1;

const rowToInvoice = (r) => ({
  id: r.id, invoiceNumber: r.invoice_number, visitId: r.visit_id, patientId: r.patient_id,
  subtotal: r.subtotal, discountAmount: r.discount_amount,
  discountPercent: r.discount_percent, discountReason: r.discount_reason,
  total: r.total, paidAmount: r.paid_amount, remaining: r.remaining ?? undefined,
  status: r.status, version: r.version, branchId: r.branch_id, createdAt: r.created_at,
  createdBy: r.created_by, voidedAt: r.voided_at, voidReason: r.void_reason,
  patientName: r.patient_name, patientMrn: r.patient_mrn,
  visitNumber: r.visit_number, queueNumber: r.queue_number, specialty: r.specialty,
  voidRequested: r.void_requested ?? undefined
});

const rowToPayment = (p) => ({
  id: p.id, receiptNumber: p.receipt_number, invoiceId: p.invoice_id, shiftId: p.shift_id,
  kind: p.kind, method: p.method, amount: p.amount, reason: p.reason, createdAt: p.created_at
});

const rowToVoidRequest = (r) => ({
  id: r.id, invoiceId: r.invoice_id, reason: r.reason, status: r.status,
  requestedBy: r.requested_by, requestedAt: r.requested_at,
  reviewedBy: r.reviewed_by, reviewedAt: r.reviewed_at, reviewReason: r.review_reason,
  invoiceNumber: r.invoice_number, invoiceStatus: r.invoice_status,
  total: r.total, paidAmount: r.paid_amount, remaining: r.remaining,
  patientName: r.patient_name, patientMrn: r.patient_mrn,
  requestedByName: r.requested_by_name, reviewedByName: r.reviewed_by_name
});

async function lockInvoice(client, id, user, ifMatch) {
  const { rows } = await client.query(
    'SELECT *, total - paid_amount AS remaining FROM invoices WHERE id = $1 FOR UPDATE', [id]);
  const inv = rows[0];
  if (!inv || inv.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
  if (ifMatch != null && Number(ifMatch) !== inv.version) {
    throw new AppError(ErrorCodes.OPTIMISTIC_LOCK, 'الفاتورة تغيرت منذ آخر عرض، أعد التحميل', 412, { version: inv.version });
  }
  return inv;
}

async function createInvoice({ visitId, items, discount }, user) {
  requireDb();
  const created = await withTransaction(async (client) => {
    const v = await client.query('SELECT id, patient_id, branch_id FROM visits WHERE id = $1', [visitId]);
    const visit = v.rows[0];
    if (!visit || visit.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    const { rows } = await client.query(
      `INSERT INTO invoices (invoice_number, visit_id, patient_id, branch_id, created_by)
       VALUES ('INV' || lpad(nextval('invoice_seq')::text, 8, '0'), $1,$2,$3,$4) RETURNING id`,
      [visit.id, visit.patient_id, visit.branch_id, userId(user)]);
    const invoiceId = rows[0].id;
    await client.query(
      `INSERT INTO invoice_items (invoice_id, description, amount, quantity)
       SELECT $1, d, a::numeric, q FROM unnest($2::text[], $3::text[], $4::int[]) AS t(d, a, q)`,
      [invoiceId, items.map((i) => i.description), items.map((i) => i.amount), items.map((i) => i.quantity)]);

    const discountType = discount?.type || null;
    const discountValue = discount?.value || null;
    const discountReason = discount?.reason || null;
    const calc = await client.query(
      `WITH sums AS (
         SELECT COALESCE(SUM(amount * quantity), 0)::numeric(14,2) AS subtotal
         FROM invoice_items WHERE invoice_id = $1
       )
       SELECT subtotal,
         CASE WHEN $2::text = 'percent' THEN ROUND(subtotal * $3::numeric / 100, 2)
              WHEN $2::text = 'amount' THEN $3::numeric
              ELSE 0::numeric END AS discount_amount,
         CASE WHEN $2::text = 'percent' THEN $3::numeric ELSE NULL::numeric END AS discount_percent,
         subtotal - (CASE WHEN $2::text = 'percent' THEN ROUND(subtotal * $3::numeric / 100, 2)
                          WHEN $2::text = 'amount' THEN $3::numeric
                          ELSE 0::numeric END) AS total
       FROM sums`, [invoiceId, discountType, discountValue]);
    const calculated = calc.rows[0];
    if (!(Number(calculated.subtotal) > 0)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'إجمالي الفاتورة يجب أن يكون أكبر من صفر', 400, { fields: ['items'] });
    }
    if (!(Number(calculated.total) > 0)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الخصم يجب أن يقل عن إجمالي الفاتورة', 400, { fields: ['discount'] });
    }
    const upd = await client.query(
      `UPDATE invoices SET subtotal = $2, discount_percent = $3, discount_amount = $4,
         discount_reason = $5,
         discount_by = CASE WHEN $3::numeric IS NOT NULL OR $4::numeric > 0 THEN $6::int ELSE NULL::int END,
         total = $7::numeric, version = version + 1
       WHERE id = $1 RETURNING *`,
      [invoiceId, calculated.subtotal, calculated.discount_percent, calculated.discount_amount,
        discountReason, userId(user), calculated.total]);
    await audit.record(client, { user, action: 'invoice.create', entity: 'invoice', entityId: invoiceId,
      after: { invoiceNumber: upd.rows[0].invoice_number, subtotal: calculated.subtotal,
        discountAmount: calculated.discount_amount, total: calculated.total, visitId } });
    await outbox.enqueue(client, DomainEvents.INVOICE_CREATED, {
      invoiceId, invoiceNumber: upd.rows[0].invoice_number, patientId: visit.patient_id,
      visitId: visit.id, total: calculated.total, discountAmount: calculated.discount_amount });
    await outbox.enqueue(client, DomainEvents.INVOICE_SENT_TO_TREASURY, {
      invoiceId, invoiceNumber: upd.rows[0].invoice_number, patientId: visit.patient_id,
      visitId: visit.id, total: calculated.total });
    return rowToInvoice(upd.rows[0]);
  });
  outbox.notify();
  logger.info('Invoice sent to treasury', { invoiceNumber: created.invoiceNumber, total: created.total });
  return created;
}

async function getInvoice(id, user) {
  requireDb();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT i.*, i.total - i.paid_amount AS remaining,
       p.full_name AS patient_name, p.mrn AS patient_mrn,
       v.visit_number, v.queue_number, v.specialty,
       EXISTS (SELECT 1 FROM invoice_void_requests r WHERE r.invoice_id = i.id AND r.status = 'pending') AS void_requested
     FROM invoices i
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN visits v ON v.id = i.visit_id
     WHERE i.id = $1`, [id]);
  const inv = rows[0];
  if (!inv || inv.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
  const [items, payments, requests] = await Promise.all([
    pool.query('SELECT description, amount, quantity, amount * quantity AS line_total FROM invoice_items WHERE invoice_id = $1 ORDER BY id', [id]),
    pool.query('SELECT * FROM payments WHERE invoice_id = $1 ORDER BY id', [id]),
    pool.query(`SELECT r.*, i.invoice_number, i.status AS invoice_status, i.total, i.paid_amount,
                 p.full_name AS patient_name, p.mrn AS patient_mrn
               FROM invoice_void_requests r
               JOIN invoices i ON i.id = r.invoice_id
               JOIN patients p ON p.id = i.patient_id
               WHERE r.invoice_id = $1 ORDER BY r.id DESC`, [id])
  ]);
  const entries = payments.rows.length ? await ledger.getEntriesByReference('payment', payments.rows.map((p) => p.id)) : [];
  await audit.recordAccess(user, [inv.patient_id], 'invoice.view');
  return {
    ...rowToInvoice(inv),
    items: items.rows.map((i) => ({ description: i.description, amount: i.amount, quantity: i.quantity, lineTotal: i.line_total })),
    payments: payments.rows.map(rowToPayment),
    voidRequests: requests.rows.map(rowToVoidRequest),
    ledger: entries
  };
}

async function listInvoices({ visitId, patientId, status, limit = 50 }, user) {
  requireDb();
  const where = ['i.branch_id = $1'];
  const params = [branchOf(user)];
  if (visitId) { params.push(visitId); where.push(`i.visit_id = $${params.length}`); }
  if (patientId) { params.push(patientId); where.push(`i.patient_id = $${params.length}`); }
  if (status) { params.push(status); where.push(`i.status = $${params.length}`); }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  const { rows } = await getPool().query(
    `SELECT i.*, i.total - i.paid_amount AS remaining,
       p.full_name AS patient_name, p.mrn AS patient_mrn,
       v.visit_number, v.queue_number, v.specialty,
       EXISTS (SELECT 1 FROM invoice_void_requests r WHERE r.invoice_id = i.id AND r.status = 'pending') AS void_requested
     FROM invoices i
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN visits v ON v.id = i.visit_id
     WHERE ${where.join(' AND ')}
     ORDER BY i.id DESC LIMIT $${params.length}`, params);
  await audit.recordAccess(user, [...new Set(rows.map((r) => r.patient_id))], 'invoice.list');
  return rows.map(rowToInvoice);
}

async function recordMovement(client, inv, { kind, method, amount, reason, shiftId }, user) {
  const { rows } = await client.query(
    `INSERT INTO payments (receipt_number, invoice_id, shift_id, kind, method, amount, reason, created_by, branch_id)
     VALUES ('RCT' || lpad(nextval('receipt_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
    [inv.id, shiftId, kind, method, amount, reason ?? null, userId(user), inv.branch_id]);
  const payment = rows[0];
  const account = ledger.accountForMethod(method);
  await ledger.postEntry(client, {
    referenceType: 'payment', referenceId: payment.id,
    debitAccount: kind === 'payment' ? account : ledger.Accounts.REVENUE,
    creditAccount: kind === 'payment' ? ledger.Accounts.REVENUE : account,
    amount, branchId: inv.branch_id, createdBy: userId(user),
    description: `${kind === 'payment' ? 'سداد' : 'استرداد'} فاتورة ${inv.invoice_number} - ${payment.receipt_number}`
  });
  return payment;
}

async function pay(invoiceId, { amount, method }, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const shift = await client.query("SELECT id FROM shifts WHERE user_id = $1 AND status = 'open'", [user.id]);
    if (!shift.rows[0]) throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية أولاً قبل استلام أي مبلغ', 409);
    const inv = await lockInvoice(client, invoiceId, user);
    const pendingVoid = await client.query(
      "SELECT 1 FROM invoice_void_requests WHERE invoice_id = $1 AND status = 'pending'", [invoiceId]);
    if (pendingVoid.rows[0]) {
      throw new AppError(ErrorCodes.CONFLICT, 'يوجد طلب إلغاء قيد مراجعة الخزينة، لا يمكن التحصيل الآن', 409);
    }
    if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن سداد فاتورة ملغاة', 409);
    if (inv.status === 'paid') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة مسددة بالفعل', 409);
    if (inv.created_by && inv.created_by === userId(user) && !(user.roles || []).includes(Roles.SUPER_ADMIN)) {
      throw new AppError(ErrorCodes.FORBIDDEN, 'لا يمكنك تحصيل فاتورة أصدرتها بنفسك، التحصيل من اختصاص الخزينة', 403);
    }
    const over = await client.query('SELECT $1::numeric > $2::numeric AS over', [amount, inv.remaining]);
    if (over.rows[0].over) {
      throw new AppError(ErrorCodes.CONFLICT, 'المبلغ أكبر من المتبقي على الفاتورة', 409, { remaining: inv.remaining });
    }
    const payment = await recordMovement(client, inv, { kind: 'payment', method, amount, shiftId: shift.rows[0].id }, user);
    const upd = await client.query(
      `UPDATE invoices SET paid_amount = paid_amount + $2::numeric,
         status = CASE WHEN paid_amount + $2::numeric = total THEN 'paid' ELSE 'partial' END,
         version = version + 1
       WHERE id = $1 RETURNING *, total - paid_amount AS remaining`, [invoiceId, amount]);
    await audit.record(client, { user, action: 'invoice.pay', entity: 'invoice', entityId: invoiceId,
      before: { paidAmount: inv.paid_amount, status: inv.status },
      after: { paidAmount: upd.rows[0].paid_amount, status: upd.rows[0].status, receipt: payment.receipt_number, amount, method } });
    await outbox.enqueue(client, DomainEvents.INVOICE_PAID, {
      invoiceId, invoiceNumber: inv.invoice_number, receiptNumber: payment.receipt_number,
      amount, patientId: inv.patient_id, visitId: inv.visit_id, status: upd.rows[0].status });
    return { invoice: rowToInvoice(upd.rows[0]), payment: rowToPayment(payment) };
  });
  outbox.notify();
  logger.info('Payment confirmed', { invoice: result.invoice.invoiceNumber, receipt: result.payment.receiptNumber });
  return result;
}

async function refund(invoiceId, { amount, method, reason }, user, ifMatch) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user, ifMatch);
    if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة', 409);
    const over = await client.query('SELECT $1::numeric > $2::numeric AS over', [amount, inv.paid_amount]);
    if (over.rows[0].over) {
      throw new AppError(ErrorCodes.CONFLICT, 'مبلغ الاسترداد أكبر من المدفوع', 409, { paidAmount: inv.paid_amount });
    }
    // Cash taken back out of a drawer counts against the refunder's open shift, if there is one
    const shift = await client.query("SELECT id FROM shifts WHERE user_id = $1 AND status = 'open'", [user.id]);
    const payment = await recordMovement(client, inv,
      { kind: 'refund', method, amount, reason, shiftId: shift.rows[0]?.id ?? null }, user);
    const upd = await client.query(
      `UPDATE invoices SET paid_amount = paid_amount - $2::numeric,
         status = CASE WHEN paid_amount - $2::numeric = 0 THEN 'pending'
                       WHEN paid_amount - $2::numeric < total THEN 'partial' ELSE 'paid' END,
         version = version + 1
       WHERE id = $1 RETURNING *, total - paid_amount AS remaining`, [invoiceId, amount]);
    await audit.record(client, { user, action: 'invoice.refund', entity: 'invoice', entityId: invoiceId,
      before: { paidAmount: inv.paid_amount, status: inv.status },
      after: { paidAmount: upd.rows[0].paid_amount, status: upd.rows[0].status, receipt: payment.receipt_number, amount, reason } });
    await outbox.enqueue(client, DomainEvents.REFUND_ISSUED, {
      invoiceId, invoiceNumber: inv.invoice_number, receiptNumber: payment.receipt_number, amount, reason });
    return { invoice: rowToInvoice(upd.rows[0]), payment: rowToPayment(payment) };
  });
  outbox.notify();
  return result;
}

async function requestVoid(invoiceId, reason, user, ifMatch) {
  requireDb();
  let request;
  try {
    request = await withTransaction(async (client) => {
      const inv = await lockInvoice(client, invoiceId, user, ifMatch);
      if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة بالفعل', 409);
      const { rows } = await client.query(
        `INSERT INTO invoice_void_requests (invoice_id, reason, requested_by, branch_id)
         VALUES ($1,$2,$3,$4) RETURNING *`,
        [invoiceId, reason, userId(user), inv.branch_id]);
      await audit.record(client, { user, action: 'invoice.void_requested', entity: 'invoice', entityId: invoiceId,
        after: { requestId: rows[0].id, reason } });
      await outbox.enqueue(client, DomainEvents.INVOICE_VOID_REQUESTED, {
        invoiceId, invoiceNumber: inv.invoice_number, requestId: rows[0].id, reason, requestedBy: userId(user) });
      return { ...rows[0], invoice_number: inv.invoice_number, invoice_status: inv.status,
        total: inv.total, paid_amount: inv.paid_amount, remaining: inv.remaining };
    });
  } catch (err) {
    if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'يوجد طلب إلغاء قيد المراجعة لهذه الفاتورة', 409);
    throw err;
  }
  outbox.notify();
  return rowToVoidRequest(request);
}

async function listVoidRequests({ status = 'pending', limit = 50 }, user) {
  requireDb();
  const params = [branchOf(user)];
  const where = ['r.branch_id = $1'];
  if (status) { params.push(status); where.push(`r.status = $${params.length}`); }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  const { rows } = await getPool().query(
    `SELECT r.*, i.invoice_number, i.status AS invoice_status, i.total, i.paid_amount,
       i.total - i.paid_amount AS remaining, p.full_name AS patient_name, p.mrn AS patient_mrn,
       req.full_name AS requested_by_name, rev.full_name AS reviewed_by_name
     FROM invoice_void_requests r
     JOIN invoices i ON i.id = r.invoice_id
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN users req ON req.id = r.requested_by
     LEFT JOIN users rev ON rev.id = r.reviewed_by
     WHERE ${where.join(' AND ')}
     ORDER BY r.requested_at DESC LIMIT $${params.length}`, params);
  return rows.map(rowToVoidRequest);
}

async function reviewVoidRequest(requestId, { decision, reason }, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const requestResult = await client.query(
      `SELECT r.*, i.invoice_number, i.status AS invoice_status, i.total, i.paid_amount,
         i.total - i.paid_amount AS remaining, i.branch_id AS invoice_branch_id
       FROM invoice_void_requests r
       JOIN invoices i ON i.id = r.invoice_id
       WHERE r.id = $1 FOR UPDATE OF r, i`, [requestId]);
    const req = requestResult.rows[0];
    if (!req || req.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الإلغاء غير موجود', 404);
    if (req.status !== 'pending') throw new AppError(ErrorCodes.CONFLICT, 'تمت مراجعة طلب الإلغاء بالفعل', 409);

    let invoice;
    if (decision === 'approve') {
      if (req.invoice_status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة بالفعل', 409);
      if (Number(req.paid_amount) > 0) {
        throw new AppError(ErrorCodes.CONFLICT,
          'الفاتورة عليها مدفوعات، يلزم استرداد المبلغ أولاً ثم إعادة طلب الإلغاء', 409,
          { paidAmount: req.paid_amount });
      }
      const updated = await client.query(
        `UPDATE invoices SET status = 'voided', voided_at = NOW(), void_reason = $2,
           voided_by = $3, version = version + 1
         WHERE id = $1 RETURNING *, total - paid_amount AS remaining`,
        [req.invoice_id, req.reason, userId(user)]);
      invoice = rowToInvoice({ ...updated.rows[0], invoice_number: req.invoice_number });
      await audit.record(client, { user, action: 'invoice.void', entity: 'invoice', entityId: req.invoice_id,
        before: { status: req.invoice_status }, after: { status: 'voided', reason: req.reason, requestId } });
      await outbox.enqueue(client, DomainEvents.INVOICE_VOIDED, {
        invoiceId: req.invoice_id, invoiceNumber: req.invoice_number, reason: req.reason,
        requestId, approvedBy: userId(user) });
    }

    const updatedRequest = await client.query(
      `UPDATE invoice_void_requests SET status = $2, reviewed_by = $3, reviewed_at = NOW(), review_reason = $4
       WHERE id = $1 RETURNING *`,
      [requestId, decision === 'approve' ? 'approved' : 'rejected', userId(user), reason ?? null]);
    await audit.record(client, { user, action: 'invoice.void_reviewed', entity: 'invoice', entityId: req.invoice_id,
      before: { requestStatus: 'pending' },
      after: { requestStatus: updatedRequest.rows[0].status, decision, reason } });
    await outbox.enqueue(client, DomainEvents.INVOICE_VOID_REVIEWED, {
      invoiceId: req.invoice_id, invoiceNumber: req.invoice_number, requestId,
      decision, reason, reviewedBy: userId(user) });
    return {
      request: rowToVoidRequest({ ...updatedRequest.rows[0], invoice_number: req.invoice_number,
        invoice_status: invoice?.status || req.invoice_status, total: req.total,
        paid_amount: req.paid_amount, remaining: req.remaining }),
      invoice
    };
  });
  outbox.notify();
  return result;
}

async function getWaitingReceipt(invoiceId, user) {
  requireDb();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT i.*, i.total - i.paid_amount AS remaining,
       p.full_name AS patient_name, p.mrn AS patient_mrn, p.phone AS patient_phone,
       v.visit_number, v.queue_number, v.specialty,
       d.full_name AS doctor_name, b.name AS branch_name
     FROM invoices i
     JOIN patients p ON p.id = i.patient_id
     LEFT JOIN visits v ON v.id = i.visit_id
     LEFT JOIN users d ON d.id = v.doctor_id
     LEFT JOIN branches b ON b.id = i.branch_id
     WHERE i.id = $1`, [invoiceId]);
  const inv = rows[0];
  if (!inv || inv.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
  const payment = await pool.query(
    `SELECT receipt_number, amount, method, created_at FROM payments
     WHERE invoice_id = $1 AND kind = 'payment' ORDER BY id DESC LIMIT 1`, [invoiceId]);
  const last = payment.rows[0] || null;
  await audit.record(pool, { user, action: 'invoice.receipt_print', entity: 'invoice', entityId: invoiceId,
    after: { invoiceNumber: inv.invoice_number, receiptNumber: last?.receipt_number || null } });
  await audit.recordAccess(user, [inv.patient_id], 'invoice.receipt_print');
  return {
    invoiceNumber: inv.invoice_number,
    patientName: inv.patient_name, patientMrn: inv.patient_mrn, patientPhone: inv.patient_phone,
    visitNumber: inv.visit_number, queueNumber: inv.queue_number, specialty: inv.specialty,
    doctorName: inv.doctor_name, branchName: inv.branch_name,
    subtotal: inv.subtotal, discountAmount: inv.discount_amount, total: inv.total,
    paidAmount: inv.paid_amount, remaining: inv.remaining, status: inv.status,
    receiptNumber: last?.receipt_number || null, paymentAmount: last?.amount || null,
    paymentMethod: last?.method || null, paidAt: last?.created_at || null,
    printedAt: new Date().toISOString()
  };
}

module.exports = {
  createInvoice, getInvoice, listInvoices, pay, refund,
  requestVoid, listVoidRequests, reviewVoidRequest, getWaitingReceipt
};
