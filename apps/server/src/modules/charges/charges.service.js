/**
 * Encounter Charges — cumulative charges for an ER ticket or an inpatient admission.
 * Rules:
 * - A charge names a catalog service and a quantity; the price is read from the
 *   catalog (and contract) when the invoice is built, never from the client
 * - Charges are append-only; once invoiced they are locked to that invoice
 * - An ER account never closes: charges may be added after payment, and each
 *   "send to cashier" invoices only the charges not yet invoiced (one batch each)
 * - Room and nursing charges accrue once per calendar day, idempotently
 * - Inpatients settle at discharge, so their lab/radiology charges reach the department at once
 * - The invoice is created in 'sent' status = the payment request the cashier sees
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const billing = require('../billing/billing.service');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const TYPES = ['service', 'room', 'nursing', 'doctor_visit', 'medication', 'supply', 'lab', 'radiology', 'surgery'];

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الرسوم تحتاج قاعدة بيانات', 503);
}

const rowToCharge = (r) => ({
  id: r.id, serviceId: r.service_id, serviceName: r.name_ar, category: r.category,
  chargeType: r.charge_type, quantity: r.quantity, unitPrice: r.price, lineTotal: r.line_total,
  chargeDate: r.charge_date, note: r.note, invoiceId: r.invoice_id, createdAt: r.created_at
});

const toItem = (serviceId, quantity, unitPrice, doctorWaived, doctorEmployeeId) => ({
  serviceId, quantity, doctorWaived: Boolean(doctorWaived),
  ...(unitPrice ? { unitPrice: String(unitPrice) } : {}), ...(doctorEmployeeId ? { doctorEmployeeId } : {})
});

// scope = { erTicketId } | { admissionId }
const scopeColumn = (scope) => (scope.erTicketId ? 'er_ticket_id' : 'admission_id');
const scopeId = (scope) => scope.erTicketId || scope.admissionId;

async function loadScope(client, scope, user, forUpdate = false) {
  const lock = forUpdate ? ' FOR UPDATE' : '';
  if (scope.erTicketId) {
    const { rows } = await client.query(
      `SELECT id, patient_id, visit_id, status, invoice_id, branch_id FROM er_tickets WHERE id = $1 AND branch_id = $2${lock}`,
      [scope.erTicketId, branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'تذكرة الطوارئ غير موجودة', 404);
    return { ...rows[0], kind: 'er', invoiceId: rows[0].invoice_id };
  }
  const { rows } = await client.query(
    `SELECT id, patient_id, visit_id, status, final_invoice_id, room_service_id, nursing_service_id, admitted_at, discharged_at, branch_id
       FROM admissions WHERE id = $1 AND branch_id = $2${lock}`, [scope.admissionId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الإقامة غير موجودة', 404);
  return { ...rows[0], kind: 'adm', invoiceId: rows[0].final_invoice_id };
}

async function addCharge(scope, { serviceId, quantity = 1, chargeType = 'service', note = null, unitPrice = null, doctorWaived = false }, user) {
  requireDb();
  if (!TYPES.includes(chargeType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الرسم غير معروف', 400, { fields: ['chargeType'] });
  }
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 1) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكمية غير صحيحة', 400, { fields: ['quantity'] });
  }
  const charge = await withTransaction(async (client) => {
    const target = await loadScope(client, scope, user, true);
    // Inpatients settle once at discharge; an ER account stays open for new batches
    if (target.kind === 'adm' && target.invoiceId) {
      throw new AppError(ErrorCodes.CONFLICT, 'تم إرسال طلب السداد، لا يمكن إضافة رسوم', 409);
    }
    const svc = await client.query(
      'SELECT id, code, name_ar, category, price_mode FROM services WHERE id = $1 AND branch_id = $2 AND is_active = true', [serviceId, branchOf(user)]);
    if (!svc.rows[0]) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الخدمة غير متاحة لهذا الفرع', 400, { fields: ['serviceId'] });
    if (unitPrice && svc.rows[0].price_mode !== 'variable') {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, `الخدمة "${svc.rows[0].name_ar}" بسعر ثابت`, 400, { fields: ['unitPrice'] });
    }
    const { rows } = await client.query(
      `INSERT INTO encounter_charges (branch_id, patient_id, er_ticket_id, admission_id, service_id, quantity,
         charge_type, note, created_by, unit_price, doctor_waived)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [branchOf(user), target.patient_id, scope.erTicketId || null, scope.admissionId || null,
        serviceId, qty, chargeType, note, userId(user), unitPrice || null, Boolean(doctorWaived)]);
    const { category, code, name_ar: name } = svc.rows[0];
    if (scope.admissionId && ['lab', 'radiology'].includes(category)) {
      await client.query(
        `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, priority, notes, ordered_by, branch_id, status)
         VALUES ($1,$2,$3,$4::jsonb,'normal',$5,$6,$7,'paid')`,
        [target.visit_id, target.patient_id, category, JSON.stringify([{ code, name, serviceId, quantity: qty }]),
          `inpatient charge:${rows[0].id}`, userId(user), branchOf(user)]);
    }
    await audit.record(client, {
      user, action: 'charge.add', entity: scope.erTicketId ? 'er_ticket' : 'admission', entityId: scopeId(scope),
      after: { serviceId, quantity: qty, chargeType, addedAfterInvoice: Boolean(target.invoiceId) }
    });
    return rows[0];
  }, user);
  return { id: charge.id, ...(await listCharges(scope, user)) };
}

async function listCharges(scope, user) {
  requireDb();
  const pool = getPool();
  await loadScope(pool, scope, user);
  const { rows } = await pool.query(
    `SELECT c.*, s.name_ar, s.category, COALESCE(c.unit_price, s.price) AS price, (COALESCE(c.unit_price, s.price) * c.quantity) AS line_total
       FROM encounter_charges c JOIN services s ON s.id = c.service_id
      WHERE c.${scopeColumn(scope)} = $1 AND c.branch_id = $2
      ORDER BY c.charge_date, c.id`, [scopeId(scope), branchOf(user)]);
  const total = rows.reduce((sum, r) => sum + Math.round(Number(r.line_total) * 100), 0) / 100;
  return { charges: rows.map(rowToCharge), runningTotal: total.toFixed(2) };
}

/** One room and one nursing charge for every calendar day from admission up to today (or discharge). */
async function accrueDaily(admissionId, user) {
  requireDb();
  return withTransaction(async (client) => {
    const adm = await loadScope(client, { admissionId }, user, true);
    if (adm.invoiceId) return { accrued: 0, skipped: 'invoiced' };
    let accrued = 0;
    for (const [serviceId, type, note] of [
      [adm.room_service_id, 'room', 'إقامة يومية'], [adm.nursing_service_id, 'nursing', 'تمريض يومي']]) {
      if (!serviceId) continue;
      const { rowCount } = await client.query(
        `INSERT INTO encounter_charges (branch_id, patient_id, admission_id, service_id, quantity, charge_type,
           charge_date, note, created_by)
         SELECT $1, $2, $3, $4, 1, $8, d::date, $9, $5
           FROM generate_series($6::timestamptz::date, LEAST(COALESCE($7::timestamptz, NOW()), NOW())::date, '1 day') AS d
         ON CONFLICT DO NOTHING`,
        [adm.branch_id, adm.patient_id, admissionId, serviceId, userId(user), adm.admitted_at, adm.discharged_at, type, note]);
      accrued += rowCount;
    }
    return { accrued };
  }, user);
}

/** Build the invoice (payment request to the cashier) from all uninvoiced charges. */
async function requestPayment(scope, user, { doctorEmployeeId = null } = {}) {
  requireDb();
  const pool = getPool();
  const col = scope.erTicketId ? 'er_tickets' : 'admissions';
  const flag = scope.erTicketId ? 'payment_requested_at' : 'final_invoice_requested_at';
  const link = scope.erTicketId ? 'invoice_id' : 'final_invoice_id';
  if (scope.admissionId) await accrueDaily(scope.admissionId, user);
  if (scope.erTicketId) return requestErBatch(scope.erTicketId, user, doctorEmployeeId);

  // claim: only one request can pass
  const claim = await pool.query(
    `UPDATE ${col} SET ${flag} = NOW() WHERE id = $1 AND branch_id = $2 AND ${flag} IS NULL RETURNING patient_id, visit_id`,
    [scopeId(scope), branchOf(user)]);
  if (!claim.rows[0]) {
    await loadScope(pool, scope, user);
    throw new AppError(ErrorCodes.CONFLICT, 'تم إرسال طلب السداد من قبل', 409);
  }
  try {
    const lines = await pool.query(
      `SELECT service_id, unit_price, doctor_waived, SUM(quantity)::int AS qty FROM encounter_charges
        WHERE ${scopeColumn(scope)} = $1 AND invoice_id IS NULL AND branch_id = $2 GROUP BY service_id, unit_price, doctor_waived`,
      [scopeId(scope), branchOf(user)]);
    if (!lines.rows.length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا توجد رسوم لإرسالها للخزنة', 400, { fields: ['charges'] });
    }
    const invoice = await billing.createInvoice({
      visitId: claim.rows[0].visit_id || null,
      patientId: claim.rows[0].visit_id ? null : claim.rows[0].patient_id,
      items: lines.rows.map((l) => toItem(l.service_id, l.qty, l.unit_price, l.doctor_waived))
    }, user);
    await withTransaction(async (client) => {
      await client.query(`UPDATE ${col} SET ${link} = $2 WHERE id = $1`, [scopeId(scope), invoice.id]);
      await client.query(
        `UPDATE encounter_charges SET invoice_id = $2 WHERE ${scopeColumn(scope)} = $1 AND invoice_id IS NULL`,
        [scopeId(scope), invoice.id]);
      await audit.record(client, {
        user, action: 'charge.payment_request', entity: scope.erTicketId ? 'er_ticket' : 'admission',
        entityId: scopeId(scope), after: { invoiceId: invoice.id, total: invoice.total }
      });
    }, user);
    return invoice;
  } catch (err) {
    await pool.query(`UPDATE ${col} SET ${flag} = NULL WHERE id = $1 AND ${link} IS NULL`, [scopeId(scope)]);
    throw err;
  }
}

/** ER: invoice only the charges not yet invoiced. Repeatable; the cashier sees just the new batch. */
async function requestErBatch(erTicketId, user, doctorEmployeeId) {
  const pool = getPool();
  const claim = await pool.query(
    `UPDATE er_tickets SET request_lock = true WHERE id = $1 AND branch_id = $2 AND request_lock = false
     RETURNING patient_id, visit_id`, [erTicketId, branchOf(user)]);
  if (!claim.rows[0]) {
    await loadScope(pool, { erTicketId }, user);
    throw new AppError(ErrorCodes.CONFLICT, 'جاري إرسال طلب سداد لهذه الحالة، حاول بعد لحظات', 409);
  }
  try {
    // snapshot the exact charge ids in this batch so a charge added meanwhile is never marked invoiced unbilled
    const pending = await pool.query(
      `SELECT id, service_id, quantity, unit_price, doctor_waived FROM encounter_charges
        WHERE er_ticket_id = $1 AND invoice_id IS NULL AND branch_id = $2 ORDER BY id`,
      [erTicketId, branchOf(user)]);
    if (!pending.rows.length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا توجد رسوم جديدة لإرسالها للخزنة', 400, { fields: ['charges'] });
    }
    const byLine = new Map();
    for (const c of pending.rows) {
      const key = `${c.service_id}:${c.unit_price ?? ''}:${c.doctor_waived}`;
      const line = byLine.get(key) || toItem(c.service_id, 0, c.unit_price, c.doctor_waived, doctorEmployeeId);
      line.quantity += c.quantity;
      byLine.set(key, line);
    }
    const invoice = await billing.createInvoice({
      visitId: claim.rows[0].visit_id || null,
      patientId: claim.rows[0].visit_id ? null : claim.rows[0].patient_id,
      items: [...byLine.values()]
    }, user);
    await withTransaction(async (client) => {
      await client.query(
        `UPDATE encounter_charges SET invoice_id = $2 WHERE er_ticket_id = $1 AND invoice_id IS NULL AND id = ANY($3::int[])`,
        [erTicketId, invoice.id, pending.rows.map((c) => c.id)]);
      await client.query(
        'UPDATE er_tickets SET invoice_id = $2, payment_requested_at = NOW() WHERE id = $1', [erTicketId, invoice.id]);
      await audit.record(client, {
        user, action: 'charge.payment_request', entity: 'er_ticket', entityId: erTicketId,
        after: { invoiceId: invoice.id, total: invoice.total, batch: true }
      });
    }, user);
    return invoice;
  } finally {
    await pool.query('UPDATE er_tickets SET request_lock = false WHERE id = $1', [erTicketId]);
  }
}

module.exports = { addCharge, listCharges, accrueDaily, requestPayment };
