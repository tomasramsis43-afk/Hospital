/**
 * Lab add-ons after payment and the "awaiting payment" view.
 * An added test never edits the paid invoice: it becomes a new invoice for the same visit,
 * which goes to the treasury like any other and creates its own lab order once paid.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const billing = require('../billing/billing.service');

const branchOf = (user) => user?.branchId || 1;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المعمل يحتاج قاعدة بيانات', 503);
}

// The lab adds tests and radiology adds X-rays the same way: a new invoice that goes to the treasury.
const DEPT = { lab: { order: 'طلب المعمل غير موجود', only: 'يمكن إضافة خدمات المعمل فقط' },
  radiology: { order: 'طلب الأشعة غير موجود', only: 'يمكن إضافة خدمات الأشعة فقط' } };

async function addTests(orderId, items, user, type = 'lab') {
  requireDb();
  const dept = DEPT[type];
  const { rows: [order] } = await getPool().query(
    'SELECT id, visit_id, patient_id, notes, status, branch_id, invoice_id FROM clinical_orders WHERE id = $1 AND order_type = $2', [orderId, type]);
  if (!order || order.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, dept.order, 404);
  if (order.status === 'cancelled') throw new AppError(ErrorCodes.CONFLICT, 'الطلب ملغي', 409);

  const ids = [...new Set(items.map((i) => i.serviceId))];
  const { rows: services } = await getPool().query(
    'SELECT id, category, price_mode FROM services WHERE id = ANY($1) AND branch_id = $2 AND is_active = true', [ids, branchOf(user)]);
  if (services.length !== ids.length || services.some((s) => s.category !== type)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, dept.only, 400, { fields: ['items'] });
  }
  if (services.some((s) => s.price_mode === 'open')) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الخدمات مفتوحة السعر تُضاف من الاستقبال', 400, { fields: ['items'] });
  }

  const invoice = await billing.createInvoice({
    visitId: order.visit_id,
    items: items.map((i) => ({ serviceId: i.serviceId, quantity: i.quantity || 1 }))
  }, user);

  const parent = order.invoice_id || /invoice:(\d+)/.exec(order.notes || '')?.[1];
  if (parent) {
    await getPool().query('UPDATE invoices SET parent_invoice_id = $2 WHERE id = $1', [invoice.id, Number(parent)]);
  }
  await audit.record(getPool(), {
    user, action: `${type}.order.addon_invoice`, entity: 'clinical_order', entityId: order.id,
    after: { invoiceId: invoice.id, invoiceNumber: invoice.invoiceNumber, parentInvoiceId: parent ? Number(parent) : null, items }
  });
  return { orderId: order.id, invoice, parentInvoiceId: parent ? Number(parent) : null };
}

// Removing a paid lab order is a request: the treasury approves it and refunds; nothing is deleted.
async function requestOrderCancellation(orderId, reason, user) {
  requireDb();
  const { rows: [order] } = await getPool().query(
    "SELECT notes, status, branch_id, invoice_id FROM clinical_orders WHERE id = $1 AND order_type = 'lab'", [orderId]);
  if (!order || order.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'طلب المعمل غير موجود', 404);
  if (order.status !== 'paid') throw new AppError(ErrorCodes.CONFLICT, 'لا يُلغى الطلب بعد استلام العينة', 409);
  const invoiceId = Number(order.invoice_id) || Number(/invoice:(\d+)/.exec(order.notes || '')?.[1]);
  if (!invoiceId) throw new AppError(ErrorCodes.CONFLICT, 'هذا الطلب ليس له فاتورة مستقلة، يُلغى من حساب المريض', 409);
  const { rows: [other] } = await getPool().query(
    `SELECT 1 FROM invoice_items ii LEFT JOIN services s ON s.id = ii.service_id
      WHERE ii.invoice_id = $1 AND s.category IS DISTINCT FROM 'lab' LIMIT 1`, [invoiceId]);
  if (other) throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة بها خدمات غير المعمل، يُطلب إلغاؤها من الاستقبال', 409);
  return billing.requestCancellation(invoiceId, reason, user);
}

// Invoices with lab items that the treasury has not collected in full yet.
async function listAwaitingPayment(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT i.id, i.invoice_number, i.status, i.total, i.paid_amount, i.parent_invoice_id, i.created_at,
            p.full_name AS patient_name, p.mrn,
            (SELECT string_agg(COALESCE(s.name_ar, ii.description), '، ')
               FROM invoice_items ii JOIN services s ON s.id = ii.service_id
              WHERE ii.invoice_id = i.id AND s.category = 'lab') AS tests
       FROM invoices i
       JOIN patients p ON p.id = i.patient_id
      WHERE i.branch_id = $1 AND i.status IN ('sent','approved','partial')
        AND EXISTS (SELECT 1 FROM invoice_items ii JOIN services s ON s.id = ii.service_id
                     WHERE ii.invoice_id = i.id AND s.category = 'lab')
      ORDER BY i.created_at DESC LIMIT 100`, [branchOf(user)]);
  return rows.map((r) => ({
    invoiceId: r.id, invoiceNumber: r.invoice_number, status: r.status,
    total: r.total, paidAmount: r.paid_amount, parentInvoiceId: r.parent_invoice_id,
    patientName: r.patient_name, mrn: r.mrn, tests: r.tests, createdAt: r.created_at
  }));
}

module.exports = { addTests, requestOrderCancellation, listAwaitingPayment };
