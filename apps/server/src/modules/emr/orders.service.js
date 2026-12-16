/**
 * Clinical Orders — Phase 3/4 lifecycle.
 * Status flow: pending → paid → in_progress → completed, with cancel until completion.
 * Orders arrive from EMR, labs/radiology move them forward, payment marks `paid`.
 * Only the payment flow (cashier/billing, ER and inpatient charging) sets `paid`; the status API
 * below never does, and it cannot cancel an order the patient paid for at the treasury.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

// 'paid' is not reachable from here: payment sets it (markPaid, billing routeAfterPayment, encounter charges).
const TRANSITIONS = {
  pending: ['cancelled'],
  paid: ['in_progress', 'cancelled'],
  in_progress: ['completed', 'cancelled'],
  completed: [],
  cancelled: []
};

const branchOf = (user) => user?.branchId || 1;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الطلبات الطبية تحتاج قاعدة بيانات', 503);
}

const rowToOrder = (r) => ({
  id: r.id, visitId: r.visit_id, patientId: r.patient_id, orderType: r.order_type,
  items: r.items || [], priority: r.priority, status: r.status, notes: r.notes,
  orderedBy: r.ordered_by, orderedAt: r.ordered_at,
  patientName: r.patient_name, mrn: r.mrn, visitNumber: r.visit_number
});

async function loadOrder(client, orderId, user, forUpdate = false) {
  const { rows } = await client.query(
    `SELECT * FROM clinical_orders WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [orderId]);
  const order = rows[0];
  if (!order || order.branch_id !== branchOf(user)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود', 404);
  }
  return order;
}

async function getOrder(orderId, user) {
  requireDb();
  const pool = getPool();
  const order = await loadOrder(pool, orderId, user);
  const { rows } = await pool.query(
    `SELECT p.full_name AS patient_name, p.mrn, v.visit_number
       FROM patients p JOIN visits v ON v.id = $2 WHERE p.id = $1`,
    [order.patient_id, order.visit_id]);
  await audit.recordAccess(user, [order.patient_id], 'order.view');
  return rowToOrder({ ...order, ...rows[0] });
}

/**
 * The invoice a paid order came from, when the patient's money for it is still held: the order is
 * linked to an invoice that is neither a draft (held for the service, nothing paid) nor voided, and
 * the treasury has not refunded every service of the order on it. Null when cancelling loses no money.
 */
async function collectedInvoiceOf(client, order) {
  const invoiceId = Number(order.invoice_id) || Number(/invoice:(\d+)/.exec(order.notes || '')?.[1]);
  if (!invoiceId) return null;
  const { rows: [inv] } = await client.query(
    "SELECT id, invoice_number FROM invoices WHERE id = $1 AND status NOT IN ('draft', 'voided')", [invoiceId]);
  if (!inv) return null;
  const serviceIds = (Array.isArray(order.items) ? order.items : []).map((i) => Number(i?.serviceId)).filter((n) => n > 0);
  if (serviceIds.length) {
    const { rows: [r] } = await client.query(
      `SELECT bool_and(EXISTS (SELECT 1 FROM invoice_items ii
                                WHERE ii.invoice_id = $1 AND ii.service_id = s AND ii.refunded_at IS NOT NULL)) AS refunded
         FROM unnest($2::int[]) AS s`, [invoiceId, serviceIds]);
    if (r.refunded) return null;
  }
  return inv;
}

/**
 * Move an order to a new status. The transition table is the single source of truth.
 */
async function updateOrderStatus(orderId, newStatus, user, note = null) {
  requireDb();
  if (newStatus === 'paid') {
    throw new AppError(ErrorCodes.CONFLICT, 'لا يُسجَّل سداد الطلب يدوياً، يتم السداد من الخزنة', 409, { use: 'cashier' });
  }
  const updated = await withTransaction(async (client) => {
    const order = await loadOrder(client, orderId, user, true);
    // A paid order goes through the treasury (cancel/refund request) so the patient's money follows it.
    if (newStatus === 'cancelled' && ['paid', 'in_progress'].includes(order.status)) {
      const inv = await collectedInvoiceOf(client, order);
      if (inv) {
        throw new AppError(ErrorCodes.CONFLICT,
          `الطلب مدفوع على الفاتورة ${inv.invoice_number}، يُلغى بطلب إلغاء واسترداد من الخزنة`, 409, {
            invoiceId: inv.id, invoiceNumber: inv.invoice_number, use: 'cancel-request'
          });
      }
    }
    const allowed = TRANSITIONS[order.status] || [];
    if (!allowed.includes(newStatus)) {
      throw new AppError(ErrorCodes.CONFLICT,
        `لا يمكن الانتقال من «${order.status}» إلى «${newStatus}»`, 409, {
          currentStatus: order.status, allowed
        });
    }
    const { rows } = await client.query(
      `UPDATE clinical_orders SET status = $2,
         notes = CASE WHEN $3::text IS NULL THEN notes ELSE COALESCE(notes || E'\n', '') || $3 END
       WHERE id = $1 RETURNING *`, [orderId, newStatus, note]);
    await audit.record(client, {
      user, action: `order.${newStatus}`, entity: 'clinical_order', entityId: orderId,
      before: { status: order.status }, after: { status: newStatus }
    });
    await outbox.enqueue(client, DomainEvents.ORDER_STATUS_CHANGED, {
      orderId, visitId: order.visit_id, patientId: order.patient_id,
      orderType: order.order_type, from: order.status, to: newStatus
    });
    return rowToOrder(rows[0]);
  }, user);
  outbox.notify();
  logger.info('Order status updated', { orderId, to: newStatus });
  return updated;
}

/**
 * Payment confirms an order. Called after the invoice that contains the order is paid.
 * Kept idempotent so a repeated webhook cannot move a completed order backwards.
 */
async function markPaid(orderId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `UPDATE clinical_orders SET status = 'paid'
      WHERE id = $1 AND status = 'pending' RETURNING *`, [orderId]);
  if (!rows[0]) return null;
  await outbox.enqueue(getPool(), DomainEvents.ORDER_STATUS_CHANGED, {
    orderId, visitId: rows[0].visit_id, patientId: rows[0].patient_id,
    orderType: rows[0].order_type, to: 'paid'
  });
  return rowToOrder(rows[0]);
}

module.exports = { updateOrderStatus, getOrder, markPaid, TRANSITIONS };
