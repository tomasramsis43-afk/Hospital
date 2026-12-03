/**
 * Billing Service - invoices, payments, voids, refunds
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

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الفواتير تحتاج قاعدة بيانات', 503);
}

const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const branchOf = (user) => user?.branchId || 1;

const rowToInvoice = (r) => ({
  id: r.id, invoiceNumber: r.invoice_number, visitId: r.visit_id, patientId: r.patient_id,
  patientName: r.patient_name, patientMrn: r.patient_mrn,
  subtotal: r.subtotal ?? r.total, discountTotal: r.discount_total ?? '0.00',
  discountPolicyId: r.discount_policy_id ?? null,
  total: r.total, paidAmount: r.paid_amount, remaining: r.remaining ?? undefined,
  status: r.status, version: r.version, branchId: r.branch_id, createdAt: r.created_at,
  voidedAt: r.voided_at, voidReason: r.void_reason
});

const rowToPayment = (p) => ({
  id: p.id, receiptNumber: p.receipt_number, invoiceId: p.invoice_id, shiftId: p.shift_id,
  kind: p.kind, method: p.method, amount: p.amount, reason: p.reason, createdAt: p.created_at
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

async function createInvoice({ visitId, items, discountPolicyId = null }, user) {
  requireDb();
  if (!Array.isArray(items) || items.length === 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب اختيار خدمة واحدة على الأقل', 400);
  }
  const serviceIds = items.map((item) => item.serviceId);
  if (new Set(serviceIds).size !== serviceIds.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا تكرر الخدمة؛ عدّل الكمية في نفس السطر', 400);
  }

  const created = await withTransaction(async (client) => {
    const v = await client.query(
      'SELECT id, patient_id, branch_id FROM visits WHERE id = $1 AND branch_id = $2',
      [visitId, branchOf(user)]);
    const visit = v.rows[0];
    if (!visit) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);

    let policy = null;
    if (discountPolicyId) {
      const p = await client.query(
        `SELECT * FROM discount_policies
         WHERE id = $1 AND is_active = true
           AND (starts_at IS NULL OR starts_at <= NOW())
           AND (ends_at IS NULL OR ends_at > NOW())
         FOR SHARE`, [discountPolicyId]);
      policy = p.rows[0];
      if (!policy) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قاعدة الخصم غير متاحة حالياً', 400);
    }

    const { rows: [invoice] } = await client.query(
      `INSERT INTO invoices (invoice_number, visit_id, patient_id, branch_id, created_by)
       VALUES ('INV' || lpad(nextval('invoice_seq')::text, 8, '0'), $1,$2,$3,$4) RETURNING id`,
      [visit.id, visit.patient_id, visit.branch_id || branchOf(user), userId(user)]);

    const inserted = await client.query(
      `INSERT INTO invoice_items (invoice_id, description, amount, quantity, service_id)
       SELECT $1, s.name_ar, s.price, x.quantity, s.id
       FROM unnest($2::int[], $3::int[]) AS x(service_id, quantity)
       JOIN service_catalog s ON s.id = x.service_id
         AND s.is_active = true AND (s.branch_id IS NULL OR s.branch_id = $4)
       RETURNING id`,
      [invoice.id, serviceIds, items.map((item) => item.quantity), branchOf(user)]);
    if (inserted.rowCount !== items.length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'إحدى الخدمات غير موجودة أو غير مفعلة لهذا الفرع', 400,
        { fields: ['items'] });
    }

    const { rows: [updated] } = await client.query(
      `UPDATE invoices i SET
         subtotal = totals.subtotal,
         discount_total = CASE
           WHEN dp.id IS NULL THEN 0
           WHEN dp.discount_type = 'percent' THEN LEAST(
             totals.subtotal,
             ROUND(totals.subtotal * dp.discount_value / 100, 2),
             COALESCE(dp.max_discount_amount, totals.subtotal))
           ELSE LEAST(totals.subtotal, dp.discount_value,
             COALESCE(dp.max_discount_amount, totals.subtotal))
         END,
         total = totals.subtotal - CASE
           WHEN dp.id IS NULL THEN 0
           WHEN dp.discount_type = 'percent' THEN LEAST(
             totals.subtotal,
             ROUND(totals.subtotal * dp.discount_value / 100, 2),
             COALESCE(dp.max_discount_amount, totals.subtotal))
           ELSE LEAST(totals.subtotal, dp.discount_value,
             COALESCE(dp.max_discount_amount, totals.subtotal))
         END,
         discount_policy_id = dp.id,
         discount_applied_by = CASE WHEN dp.id IS NULL THEN NULL ELSE $2 END
       FROM (SELECT COALESCE(SUM(amount * quantity), 0)::numeric(14,2) AS subtotal
             FROM invoice_items WHERE invoice_id = $1) totals
       LEFT JOIN discount_policies dp ON dp.id = $3
       WHERE i.id = $1
       RETURNING i.*, i.total - i.paid_amount AS remaining`,
      [invoice.id, userId(user), discountPolicyId]);
    if (!(Number(updated.total) > 0)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب أن يكون صافي الفاتورة أكبر من صفر', 400);
    }

    await audit.record(client, { user, action: 'invoice.request', entity: 'invoice', entityId: invoice.id,
      after: { invoiceNumber: updated.invoice_number, subtotal: updated.subtotal,
        discountTotal: updated.discount_total, discountPolicyId: updated.discount_policy_id,
        total: updated.total, visitId, serviceIds } });
    return rowToInvoice(updated);
  });
  logger.info('Treasury collection request created', {
    invoiceNumber: created.invoiceNumber, total: created.total, branchId: created.branchId
  });
  return created;
}

async function getInvoice(id, user) {
  requireDb();
  const pool = getPool();
  const { rows } = await pool.query(
    `SELECT i.*, i.total - i.paid_amount AS remaining,
            p.full_name AS patient_name, p.mrn AS patient_mrn
     FROM invoices i JOIN patients p ON p.id = i.patient_id WHERE i.id = $1`, [id]);
  const inv = rows[0];
  if (!inv || inv.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
  const [items, payments] = await Promise.all([
    pool.query('SELECT description, amount, quantity, amount * quantity AS line_total FROM invoice_items WHERE invoice_id = $1 ORDER BY id', [id]),
    pool.query('SELECT * FROM payments WHERE invoice_id = $1 ORDER BY id', [id])
  ]);
  const entries = payments.rows.length ? await ledger.getEntriesByReference('payment', payments.rows.map((p) => p.id)) : [];
  await audit.recordAccess(user, [inv.patient_id], 'invoice.view');
  return {
    ...rowToInvoice(inv),
    items: items.rows.map((i) => ({ description: i.description, amount: i.amount, quantity: i.quantity, lineTotal: i.line_total })),
    payments: payments.rows.map(rowToPayment),
    ledger: entries
  };
}

async function listInvoices({ visitId, patientId, status, limit = 50 }, user) {
  requireDb();
  const where = ['i.branch_id = $1'];
  const params = [branchOf(user)];
  if (visitId) { params.push(visitId); where.push(`i.visit_id = ${params.length}`); }
  if (patientId) { params.push(patientId); where.push(`i.patient_id = ${params.length}`); }
  if (status) { params.push(status); where.push(`i.status = ${params.length}`); }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  const { rows } = await getPool().query(
    `SELECT i.*, i.total - i.paid_amount AS remaining,
            p.full_name AS patient_name, p.mrn AS patient_mrn
     FROM invoices i JOIN patients p ON p.id = i.patient_id
     WHERE ${where.join(' AND ')}
     ORDER BY i.id DESC LIMIT ${params.length}`, params);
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
    if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن سداد فاتورة ملغاة', 409);
    if (inv.status === 'paid') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة مسددة بالفعل', 409);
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
    if (upd.rows[0].status === 'paid' && inv.visit_id) {
      const released = await client.query(
        `UPDATE visits SET queue_status = 'waiting'
         WHERE id = $1 AND billing_required = true AND queue_status = 'awaiting_payment'
         RETURNING id`, [inv.visit_id]);
      if (released.rows[0]) {
        await audit.record(client, { user, action: 'visit.payment_cleared', entity: 'visit',
          entityId: inv.visit_id, after: { invoiceId, queueStatus: 'waiting' } });
      }
    }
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

async function voidInvoice(invoiceId, reason, user, ifMatch) {
  requireDb();
  const voided = await withTransaction(async (client) => {
    const inv = await lockInvoice(client, invoiceId, user, ifMatch);
    if (inv.status === 'voided') throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة بالفعل', 409);
    if (Number(inv.paid_amount) > 0) {
      throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة عليها مدفوعات، استرد المبالغ أولاً', 409, { paidAmount: inv.paid_amount });
    }
    const { rows } = await client.query(
      `UPDATE invoices SET status = 'voided', voided_at = NOW(), void_reason = $2, voided_by = $3, version = version + 1
       WHERE id = $1 RETURNING *, total - paid_amount AS remaining`, [invoiceId, reason, userId(user)]);
    await audit.record(client, { user, action: 'invoice.void', entity: 'invoice', entityId: invoiceId,
      before: { status: inv.status }, after: { status: 'voided', reason } });
    await outbox.enqueue(client, DomainEvents.INVOICE_VOIDED, {
      invoiceId, invoiceNumber: inv.invoice_number, reason });
    return rowToInvoice(rows[0]);
  });
  outbox.notify();
  return voided;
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

module.exports = { createInvoice, getInvoice, listInvoices, pay, voidInvoice, refund };
