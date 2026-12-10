/**
 * Waiting receipt (إيصال الانتظار)
 * Printed by the treasury after an invoice is collected in full and handed to the patient.
 * Read-only on money: it changes nothing on the invoice. Every print is audited, and the
 * copy number shows when a receipt is printed again.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;

async function getWaitingReceipt(invoiceId, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إيصال الانتظار يحتاج قاعدة بيانات', 503);
  return withTransaction(async (client) => {
    // Locked so two simultaneous prints get different copy numbers
    // remaining: what the patient still owes, the same formula as the invoice and the cashier (patient share, not the total)
    const found = await client.query(
      'SELECT *, GREATEST(0, COALESCE(patient_share, total) - credited_amount - paid_amount) AS remaining FROM invoices WHERE id = $1 FOR UPDATE',
      [invoiceId]);
    const inv = found.rows[0];
    if (!inv || inv.branch_id !== branchOf(user)) throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
    if (inv.status !== 'paid') {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يُطبع إيصال الانتظار إلا بعد تحصيل الفاتورة بالكامل', 409);
    }
    const info = await client.query(
      `SELECT p.mrn, p.full_name, v.visit_number, v.specialty, v.queue_number, v.opened_at,
              COALESCE(du.full_name, de.full_name) AS doctor_name
       FROM patients p
       LEFT JOIN visits v ON v.id = $2
       LEFT JOIN users du ON du.id = v.doctor_id
       LEFT JOIN employees de ON de.id = v.doctor_employee_id
       WHERE p.id = $1`, [inv.patient_id, inv.visit_id]);
    const items = await client.query(
      `SELECT description, quantity, amount * quantity AS line_total FROM invoice_items WHERE invoice_id = $1 ORDER BY id`, [invoiceId]);
    const receipts = await client.query(
      `SELECT pay.receipt_number, pay.book_receipt_number, pay.method, pay.amount, pay.created_at, u.full_name AS collected_by
       FROM payments pay LEFT JOIN users u ON u.id = pay.created_by
       WHERE pay.invoice_id = $1 AND pay.kind = 'payment' ORDER BY pay.id`, [invoiceId]);
    const prior = await client.query(
      "SELECT count(*)::int AS n FROM audit_log WHERE action = 'invoice.waiting_receipt_print' AND entity = 'invoice' AND entity_id = $1",
      [String(invoiceId)]);
    const copy = prior.rows[0].n + 1;
    await audit.record(client, { user, action: 'invoice.waiting_receipt_print', entity: 'invoice', entityId: invoiceId,
      after: { copy } });
    const i = info.rows[0];
    return {
      invoiceNumber: inv.invoice_number,
      subtotal: inv.subtotal, vatTotal: inv.vat_total, discount: inv.discount, discountPercent: inv.discount_percent,
      total: inv.total, paidAmount: inv.paid_amount,
      companyShare: inv.company_share || 0, hospitalShare: inv.hospital_share || 0,
      patientShare: inv.patient_share ?? inv.total, remaining: inv.remaining,
      patient: { mrn: i.mrn, fullName: i.full_name },
      visit: { visitNumber: i.visit_number, specialty: i.specialty, queueNumber: i.queue_number,
        doctorName: i.doctor_name || null, openedAt: i.opened_at || null },
      items: items.rows.map((x) => ({ description: x.description, quantity: x.quantity, lineTotal: x.line_total })),
      receipts: receipts.rows.map((r) => ({ receiptNumber: r.receipt_number, bookReceiptNumber: r.book_receipt_number || null, method: r.method, amount: r.amount,
        createdAt: r.created_at, collectedBy: r.collected_by })),
      copy,
      printedAt: new Date().toISOString()
    };
  }, user);
}

module.exports = { getWaitingReceipt };
