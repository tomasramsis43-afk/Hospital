/** Atomic reception intake: create a doctor/department visit and its priced invoice together.
 * A billable visit stays out of the clinical queue until Treasury completes collection.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const { DomainEvents } = require('../../core/events/EventBus');
const visits = require('../visits/visits.service');

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'تسجيل الزيارة والتحصيل يحتاج قاعدة بيانات', 503);
}
const branchOf = (user) => user?.branchId || 1;
const userId = (user) => Number.isInteger(user?.id) ? user.id : null;

async function createIntake({ patientId, specialty, doctorId = null, serviceId, quantity = 1, discountPolicyId = null }, user) {
  requireDb();
  return withTransaction(async (client) => {
    const branchId = branchOf(user);
    const patientResult = await client.query(
      'SELECT id, branch_id FROM patients WHERE id=$1 AND is_active=true AND branch_id=$2',
      [patientId, branchId]);
    if (!patientResult.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود في هذا الفرع', 404);

    if (doctorId) {
      const doctor = await client.query(
        "SELECT id FROM users WHERE id=$1 AND branch_id=$2 AND is_active=true AND roles @> ARRAY['doctor']::text[]",
        [doctorId, branchId]);
      if (!doctor.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود أو غير مفعل', 404);
    }

    const serviceResult = await client.query(
      'SELECT id, name_ar, price FROM service_catalog WHERE id=$1 AND is_active=true AND (branch_id IS NULL OR branch_id=$2)',
      [serviceId, branchId]);
    const service = serviceResult.rows[0];
    if (!service) throw new AppError(ErrorCodes.NOT_FOUND, 'الخدمة غير موجودة أو غير مفعلة', 404);

    let policy = null;
    if (discountPolicyId) {
      const result = await client.query(
        `SELECT id FROM discount_policies WHERE id=$1 AND is_active=true
          AND (starts_at IS NULL OR starts_at<=NOW()) AND (ends_at IS NULL OR ends_at>NOW()) FOR SHARE`,
        [discountPolicyId]);
      policy = result.rows[0];
      if (!policy) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قاعدة الخصم غير متاحة حالياً', 400);
    }

    const queueNumber = await visits.nextQueueNumber(client, branchId, specialty);
    const { rows: [visit] } = await client.query(
      `INSERT INTO visits
        (visit_number, patient_id, specialty, doctor_id, visit_type, branch_id, opened_by, queue_number,
         queue_status, billing_required)
       VALUES ('VIS' || lpad(nextval('visit_seq')::text,8,'0'),$1,$2,$3,'clinic',$4,$5,$6,
         'awaiting_payment',true) RETURNING *`,
      [patientId, specialty, doctorId, branchId, userId(user), queueNumber]);

    const { rows: [invoice] } = await client.query(
      `INSERT INTO invoices (invoice_number, visit_id, patient_id, branch_id, created_by)
       VALUES ('INV' || lpad(nextval('invoice_seq')::text,8,'0'),$1,$2,$3,$4) RETURNING id`,
      [visit.id, patientId, branchId, userId(user)]);

    await client.query(
      `INSERT INTO invoice_items (invoice_id, description, amount, quantity, service_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [invoice.id, service.name_ar, service.price, quantity, service.id]);

    const { rows: [priced] } = await client.query(
      `UPDATE invoices i SET subtotal=totals.subtotal,
        discount_total=CASE
          WHEN dp.id IS NULL THEN 0
          WHEN dp.discount_type='percent' THEN LEAST(totals.subtotal,ROUND(totals.subtotal*dp.discount_value/100,2),COALESCE(dp.max_discount_amount,totals.subtotal))
          ELSE LEAST(totals.subtotal,dp.discount_value,COALESCE(dp.max_discount_amount,totals.subtotal))
        END,
        total=totals.subtotal-CASE
          WHEN dp.id IS NULL THEN 0
          WHEN dp.discount_type='percent' THEN LEAST(totals.subtotal,ROUND(totals.subtotal*dp.discount_value/100,2),COALESCE(dp.max_discount_amount,totals.subtotal))
          ELSE LEAST(totals.subtotal,dp.discount_value,COALESCE(dp.max_discount_amount,totals.subtotal))
        END,
        discount_policy_id=dp.id, discount_applied_by=CASE WHEN dp.id IS NULL THEN NULL ELSE $3 END
       FROM (SELECT COALESCE(SUM(amount*quantity),0)::numeric(14,2) AS subtotal
             FROM invoice_items WHERE invoice_id=$1) totals
       LEFT JOIN discount_policies dp ON dp.id=$2
       WHERE i.id=$1 RETURNING i.*, i.total-i.paid_amount AS remaining`,
      [invoice.id, discountPolicyId, userId(user)]);

    if (!(Number(priced.total) > 0)) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'صافي الفاتورة يجب أن يكون أكبر من صفر', 400);
    }

    await audit.record(client, { user, action: 'reception.intake.create', entity: 'visit', entityId: visit.id,
      after: { patientId, specialty, doctorId, queueNumber, invoiceId: invoice.id } });
    await audit.record(client, { user, action: 'invoice.request', entity: 'invoice', entityId: invoice.id,
      after: { invoiceNumber: priced.invoice_number, serviceId: service.id, subtotal: priced.subtotal,
        discountTotal: priced.discount_total, discountPolicyId, total: priced.total } });
    await outbox.enqueue(client, DomainEvents.VISIT_OPENED, {
      visitId: visit.id, visitNumber: visit.visit_number, patientId, specialty, branchId,
      billingRequired: true, queueStatus: 'awaiting_payment'
    });
    return {
      visit: { id: visit.id, visitNumber: visit.visit_number, specialty: visit.specialty,
        doctorId: visit.doctor_id, queueNumber: visit.queue_number, queueStatus: visit.queue_status },
      invoice: { id: priced.id, invoiceNumber: priced.invoice_number, subtotal: priced.subtotal,
        discountTotal: priced.discount_total, total: priced.total, paidAmount: priced.paid_amount,
        remaining: priced.remaining, status: priced.status, version: priced.version }
    };
  }).then((result) => { outbox.notify(); return result; });
}

module.exports = { createIntake };
