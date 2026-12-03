/** Receipt cancellation workflow.
 * The original receipt/payment is immutable. Approval posts a linked refund movement.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { getPool, isDatabaseMock, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const ledger = require('../ledger/ledger.service');
const { DomainEvents } = require('../../core/events/EventBus');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'طلبات إلغاء الإيصالات تحتاج قاعدة بيانات', 503);
}
const branchOf = (user) => user?.branchId || 1;

function mapRequest(r) {
  return {
    id: r.id, paymentId: r.payment_id, invoiceId: r.invoice_id,
    receiptNumber: r.receipt_number, patientId: r.patient_id,
    amount: r.amount, method: r.method, requestReason: r.request_reason,
    status: r.status, requestedBy: r.requested_by, requestedAt: r.requested_at,
    decidedBy: r.decided_by, decidedAt: r.decided_at,
    decisionReason: r.decision_reason, refundPaymentId: r.refund_payment_id
  };
}

async function requestCancellation(paymentId, reason, user) {
  requireDb();
  try {
    const request = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `SELECT p.id, p.invoice_id, p.receipt_number, p.amount, p.method,
                p.kind, p.branch_id, i.patient_id
         FROM payments p JOIN invoices i ON i.id = p.invoice_id
         WHERE p.id = $1 AND p.branch_id = $2 FOR UPDATE OF p`,
        [paymentId, branchOf(user)]);
      const payment = rows[0];
      if (!payment || payment.kind !== 'payment') {
        throw new AppError(ErrorCodes.NOT_FOUND, 'الإيصال غير موجود أو غير قابل للإلغاء', 404);
      }
      const { rows: [created] } = await client.query(
        `INSERT INTO receipt_cancellation_requests
          (payment_id, invoice_id, requested_by, request_reason)
         VALUES ($1,$2,$3,$4)
         RETURNING *`,
        [payment.id, payment.invoice_id, user.id, reason]);
      await audit.record(client, { user, action: 'receipt.cancel.request',
        entity: 'payment', entityId: payment.id,
        after: { requestId: created.id, receiptNumber: payment.receipt_number, reason } });
      return { ...created, receipt_number: payment.receipt_number, patient_id: payment.patient_id,
        amount: payment.amount, method: payment.method, payment_id: payment.id, invoice_id: payment.invoice_id };
    });
    return mapRequest(request);
  } catch (err) {
    if (err.code === '23505') {
      throw new AppError(ErrorCodes.CONFLICT, 'يوجد بالفعل طلب إلغاء لهذا الإيصال', 409);
    }
    throw err;
  }
}

async function listCancellationRequests({ status = 'pending', limit = 100 } = {}, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT r.*, p.receipt_number, p.amount, p.method, i.patient_id
     FROM receipt_cancellation_requests r
     JOIN payments p ON p.id = r.payment_id
     JOIN invoices i ON i.id = r.invoice_id
     WHERE i.branch_id = $1 AND ($2::text IS NULL OR r.status = $2)
     ORDER BY r.requested_at DESC LIMIT $3`,
    [branchOf(user), status || null, Math.min(Math.max(parseInt(limit, 10) || 100, 1), 300)]);
  return rows.map(mapRequest);
}

async function decideCancellation(requestId, decision, reason, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const { rows: [request] } = await client.query(
      `SELECT r.*, p.receipt_number, p.amount, p.method, p.kind, p.branch_id,
              i.patient_id, i.paid_amount, i.total, i.status AS invoice_status
       FROM receipt_cancellation_requests r
       JOIN payments p ON p.id = r.payment_id
       JOIN invoices i ON i.id = r.invoice_id
       WHERE r.id = $1 AND i.branch_id = $2
       FOR UPDATE OF r, i`,
      [requestId, branchOf(user)]);
    if (!request) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب الإلغاء غير موجود', 404);
    if (request.status !== 'pending') {
      throw new AppError(ErrorCodes.CONFLICT, 'تم اتخاذ قرار في هذا الطلب بالفعل', 409,
        { status: request.status });
    }

    let refundPaymentId = null;
    if (decision === 'approve') {
      if (request.kind !== 'payment' || request.invoice_status === 'voided') {
        throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إلغاء هذا الإيصال', 409);
      }
      const alreadyRefunded = await client.query(
        'SELECT id FROM payments WHERE refund_of_payment_id = $1', [request.payment_id]);
      if (alreadyRefunded.rows[0]) {
        throw new AppError(ErrorCodes.CONFLICT, 'تم عكس هذا الإيصال مالياً بالفعل', 409);
      }
      const legacyRefund = await client.query(
        `SELECT id FROM payments WHERE invoice_id = $1 AND kind = 'refund'
          AND refund_of_payment_id IS NULL LIMIT 1`, [request.invoice_id]);
      if (legacyRefund.rows[0]) {
        throw new AppError(ErrorCodes.CONFLICT,
          'توجد عمليات استرداد قديمة غير مرتبطة بإيصال محدد؛ يلزم إجراء مطابقة مالية قبل الإلغاء', 409);
      }
      const enoughPaid = await client.query(
        'SELECT $1::numeric <= $2::numeric AS allowed', [request.amount, request.paid_amount]);
      if (!enoughPaid.rows[0].allowed) {
        throw new AppError(ErrorCodes.CONFLICT,
          'لا يمكن رد قيمة الإيصال كاملة بعد وجود استردادات سابقة على الفاتورة', 409);
      }
      const shift = await client.query(
        "SELECT id FROM shifts WHERE user_id = $1 AND status = 'open' AND branch_id = $2",
        [user.id, branchOf(user)]);
      if (request.method === 'cash' && !shift.rows[0]) {
        throw new AppError(ErrorCodes.FINANCIAL_LOCK, 'افتح وردية الخزينة قبل اعتماد رد النقدية', 409);
      }

      const { rows: [refund] } = await client.query(
        `INSERT INTO payments
          (receipt_number, invoice_id, shift_id, kind, method, amount, reason,
           created_by, branch_id, refund_of_payment_id)
         VALUES ('RCT' || lpad(nextval('receipt_seq')::text, 8, '0'),
           $1,$2,'refund',$3,$4,$5,$6,$7,$8)
         RETURNING *`,
        [request.invoice_id, shift.rows[0]?.id ?? null, request.method, request.amount,
          `إلغاء الإيصال ${request.receipt_number}: ${reason}`, user.id, branchOf(user), request.payment_id]);
      refundPaymentId = refund.id;
      const account = ledger.accountForMethod(request.method);
      await ledger.postEntry(client, {
        referenceType: 'payment', referenceId: refund.id,
        debitAccount: ledger.Accounts.REVENUE, creditAccount: account,
        amount: request.amount, branchId: branchOf(user), createdBy: user.id,
        description: `عكس الإيصال ${request.receipt_number} - ${refund.receipt_number}`
      });
      await client.query(
        `UPDATE invoices SET paid_amount = paid_amount - $2::numeric,
          status = CASE WHEN paid_amount - $2::numeric = 0 THEN 'pending' ELSE 'partial' END,
          version = version + 1 WHERE id = $1`,
        [request.invoice_id, request.amount]);
      await client.query(
        `UPDATE visits SET queue_status = 'awaiting_payment'
         WHERE id = (SELECT visit_id FROM invoices WHERE id = $1)
           AND billing_required = true AND queue_status = 'waiting'`,
        [request.invoice_id]);
      await outbox.enqueue(client, DomainEvents.REFUND_ISSUED, {
        invoiceId: request.invoice_id, originalReceipt: request.receipt_number,
        refundReceipt: refund.receipt_number, amount: request.amount, reason
      });
    }

    const status = decision === 'approve' ? 'approved' : 'rejected';
    const { rows: [updated] } = await client.query(
      `UPDATE receipt_cancellation_requests
       SET status=$2, decided_by=$3, decision_reason=$4, refund_payment_id=$5, decided_at=NOW()
       WHERE id=$1 RETURNING *`,
      [requestId, status, user.id, reason, refundPaymentId]);
    await audit.record(client, { user, action: `receipt.cancel.${decision}`,
      entity: 'payment', entityId: request.payment_id,
      before: { requestStatus: request.status },
      after: { requestStatus: status, reason, refundPaymentId } });
    return {
      ...updated, receipt_number: request.receipt_number, patient_id: request.patient_id,
      amount: request.amount, method: request.method, payment_id: request.payment_id,
      invoice_id: request.invoice_id
    };
  });
  outbox.notify();
  return mapRequest(result);
}

module.exports = { requestCancellation, listCancellationRequests, decideCancellation };
