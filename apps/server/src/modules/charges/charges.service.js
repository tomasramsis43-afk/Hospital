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
const outbox = require('../../jobs/outbox-relay');
const { canSeePrices } = require('../../../../../packages/shared/roles');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const TYPES = ['service', 'room', 'nursing', 'doctor_visit', 'medication', 'supply', 'lab', 'radiology', 'surgery'];

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الرسوم تحتاج قاعدة بيانات', 503);
}

const rowToCharge = (r) => ({
  id: r.id, serviceId: r.service_id, serviceName: r.name_ar, category: r.category,
  chargeType: r.charge_type, quantity: r.quantity, unitPrice: r.price, lineTotal: r.line_total,
  chargeDate: r.charge_date, note: r.note, invoiceId: r.invoice_id, createdAt: r.created_at,
  doctorId: r.doctor_user_id || null, doctorEmployeeId: r.doctor_employee_id || null,
  doctorName: r.doctor_name || null, revenueTo: r.revenue_to || 'doctor'
});

// One invoice line. The charge's own doctor wins over the one sent with the payment request.
const toItem = (serviceId, quantity, unitPrice, doctorWaived, doctorEmployeeId, extra = {}) => ({
  serviceId, quantity, doctorWaived: Boolean(doctorWaived),
  ...(unitPrice ? { unitPrice: String(unitPrice) } : {}),
  ...(extra.doctorId ? { doctorId: extra.doctorId } : extra.doctorEmployeeId ? { doctorEmployeeId: extra.doctorEmployeeId }
    : doctorEmployeeId ? { doctorEmployeeId } : {}),
  ...(extra.revenueTo === 'hospital' ? { revenueTo: 'hospital' } : {})
});

/** A doctor named on a charge: on an ER ticket one of its team, on an admission any active doctor of the branch. */
async function checkChargeDoctor(client, scope, { doctorId, doctorEmployeeId }, user) {
  if (!doctorId && !doctorEmployeeId) return;
  if (scope.erTicketId) {
    await require('../emergency/emergency.service').assertTicketDoctor(client, scope.erTicketId, { doctorId, doctorEmployeeId });
    return;
  }
  const { rows } = doctorId
    ? await client.query("SELECT id FROM users WHERE id = $1 AND branch_id = $2 AND is_active AND 'doctor' = ANY(roles)", [doctorId, branchOf(user)])
    : await client.query('SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active AND is_doctor', [doctorEmployeeId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الطبيب غير موجود', 400, { fields: ['doctor'] });
}

// scope = { erTicketId } | { admissionId }
const scopeColumn = (scope) => (scope.erTicketId ? 'er_ticket_id' : 'admission_id');
const scopeId = (scope) => scope.erTicketId || scope.admissionId;
// Marks the department request that gathers a case's lab (or radiology) charges.
const orderTag = (scope) => `${scope.erTicketId ? 'er' : 'inpatient'} ticket:${scopeId(scope)}`;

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

async function addCharge(scope, { serviceId, quantity = 1, chargeType = 'service', note = null, unitPrice = null, doctorWaived = false,
  doctorId = null, doctorEmployeeId = null, revenueTo = 'doctor' }, user) {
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
    // An open-price service is priced by a doctor's decision with a note at the treasury invoice; a case
    // account charge has neither, so it would make the ER batch or discharge payment request fail every time.
    if (svc.rows[0].price_mode === 'open') {
      throw new AppError(ErrorCodes.VALIDATION_ERROR,
        `الخدمة "${svc.rows[0].name_ar}" بسعر مفتوح يحدده الطبيب، ولا تُضاف كرسم على حساب الطوارئ أو الإقامة؛ اطلبها بفاتورة من الاستقبال`,
        400, { fields: ['serviceId'] });
    }
    if (unitPrice && svc.rows[0].price_mode !== 'variable') {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, `الخدمة "${svc.rows[0].name_ar}" بسعر ثابت`, 400, { fields: ['unitPrice'] });
    }
    await checkChargeDoctor(client, scope, { doctorId, doctorEmployeeId }, user);
    const { rows } = await client.query(
      `INSERT INTO encounter_charges (branch_id, patient_id, er_ticket_id, admission_id, service_id, quantity,
         charge_type, note, created_by, unit_price, doctor_waived, doctor_user_id, doctor_employee_id, revenue_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [branchOf(user), target.patient_id, scope.erTicketId || null, scope.admissionId || null,
        serviceId, qty, chargeType, note, userId(user), unitPrice || null, Boolean(doctorWaived),
        doctorId || null, doctorEmployeeId || null, revenueTo === 'hospital' ? 'hospital' : 'doctor']);
    const { category, code, name_ar: name } = svc.rows[0];
    // Lab and radiology see an ER or inpatient request at once, before anything is paid: the account
    // is settled later (ER batches, inpatient discharge), so the order is opened ready to work.
    // All the tests of one case go in ONE request (one row in the department's list) for as long as the
    // department has not started on it; once a sample is taken a later test opens a new request.
    if (['lab', 'radiology'].includes(category) && target.visit_id) {
      const item = { code, name, serviceId, quantity: qty, chargeId: rows[0].id };
      const tag = orderTag(scope);
      const open = await client.query(
        `SELECT id FROM clinical_orders WHERE visit_id = $1 AND order_type = $2 AND status = 'paid' AND notes = $3
          ORDER BY id LIMIT 1 FOR UPDATE`, [target.visit_id, category, tag]);
      if (open.rows[0]) {
        await client.query('UPDATE clinical_orders SET items = items || $2::jsonb WHERE id = $1', [open.rows[0].id, JSON.stringify([item])]);
      } else {
        await client.query(
          `INSERT INTO clinical_orders (visit_id, patient_id, order_type, items, priority, notes, ordered_by, branch_id, status)
           VALUES ($1,$2,$3,$4::jsonb,'normal',$5,$6,$7,'paid')`,
          [target.visit_id, target.patient_id, category, JSON.stringify([item]), tag, userId(user), branchOf(user)]);
      }
    }
    await audit.record(client, {
      user, action: 'charge.add', entity: scope.erTicketId ? 'er_ticket' : 'admission', entityId: scopeId(scope),
      after: { serviceId, quantity: qty, chargeType, addedAfterInvoice: Boolean(target.invoiceId), doctorId, doctorEmployeeId, revenueTo }
    });
    return rows[0];
  }, user);
  return { id: charge.id, ...(await listCharges(scope, user)) };
}

/**
 * Loads one charge of this ER ticket / admission and refuses what can no longer change: a charge that
 * was sent to the cashier is locked to its invoice, and a lab or radiology request that work has begun on
 * (sample taken, result entered) cannot be pulled back from the department.
 */
async function lockEditableCharge(client, scope, chargeId, user) {
  const target = await loadScope(client, scope, user, true);
  const { rows } = await client.query(
    `SELECT c.*, s.name_ar, s.category FROM encounter_charges c JOIN services s ON s.id = c.service_id
      WHERE c.id = $1 AND c.${scopeColumn(scope)} = $2 AND c.branch_id = $3 FOR UPDATE OF c`,
    [chargeId, scopeId(scope), branchOf(user)]);
  const charge = rows[0];
  if (!charge) throw new AppError(ErrorCodes.NOT_FOUND, 'الخدمة غير موجودة', 404);
  if (charge.invoice_id) {
    throw new AppError(ErrorCodes.CONFLICT, 'الخدمة أُرسلت للخزنة ولا يمكن تعديلها أو إلغاؤها', 409);
  }
  let order = null;
  if (['lab', 'radiology'].includes(charge.category)) {
    // The request holding this charge: a grouped one (item carries chargeId) or an older one-per-charge request.
    const o = await client.query(
      `SELECT id, status, items, notes FROM clinical_orders
        WHERE visit_id = $1 AND order_type = $2
          AND (notes = $3 OR (notes = $4 AND items @> $5::jsonb)) FOR UPDATE`,
      [target.visit_id, charge.category, `${scope.erTicketId ? 'er' : 'inpatient'} charge:${charge.id}`,
        orderTag(scope), JSON.stringify([{ chargeId: charge.id }])]);
    order = o.rows[0] || null;
    if (order && order.status !== 'paid') {
      throw new AppError(ErrorCodes.CONFLICT, `بدأ العمل على طلب "${charge.name_ar}" في المعمل أو الأشعة، تواصل معهم لإلغائه`, 409);
    }
  }
  return { charge, order };
}

const chargeSnapshot = (c) => ({ serviceId: c.service_id, quantity: c.quantity, doctorId: c.doctor_user_id,
  doctorEmployeeId: c.doctor_employee_id, revenueTo: c.revenue_to });

/** Takes back a charge added by mistake; its untouched lab/radiology request is cancelled with it. */
async function removeCharge(scope, chargeId, user) {
  requireDb();
  await withTransaction(async (client) => {
    const { charge, order } = await lockEditableCharge(client, scope, chargeId, user);
    if (order) {
      const rest = (order.items || []).filter((i) => i.chargeId !== charge.id);
      // The last test leaves nothing to work on, so the whole request is cancelled; otherwise only its line goes.
      if (!rest.length || rest.length === (order.items || []).length) {
        await client.query("UPDATE clinical_orders SET status = 'cancelled' WHERE id = $1", [order.id]);
      } else {
        await client.query('UPDATE clinical_orders SET items = $2::jsonb WHERE id = $1', [order.id, JSON.stringify(rest)]);
      }
    }
    await client.query('DELETE FROM encounter_charges WHERE id = $1', [charge.id]);
    await audit.record(client, {
      user, action: 'charge.remove', entity: scope.erTicketId ? 'er_ticket' : 'admission', entityId: scopeId(scope),
      before: { chargeId: charge.id, ...chargeSnapshot(charge), service: charge.name_ar }
    });
  }, user);
  return listCharges(scope, user);
}

/** Corrects the quantity or the doctor of a charge that has not been invoiced yet. */
async function updateCharge(scope, chargeId, { quantity, doctorId = null, doctorEmployeeId = null, revenueTo }, user) {
  requireDb();
  if (quantity === undefined && !doctorId && !doctorEmployeeId && !revenueTo) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يوجد تعديل', 400);
  }
  await withTransaction(async (client) => {
    const { charge } = await lockEditableCharge(client, scope, chargeId, user);
    const sets = [];
    const vals = [charge.id];
    const set = (col, v) => { vals.push(v); sets.push(`${col} = $${vals.length}`); };
    if (quantity !== undefined && Number(quantity) !== charge.quantity) {
      if (['lab', 'radiology'].includes(charge.category)) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'كمية التحليل أو الأشعة لا تتغير؛ ألغِ الطلب وأضفه من جديد', 400, { fields: ['quantity'] });
      }
      set('quantity', Number(quantity));
    }
    if (revenueTo === 'hospital') {
      set('revenue_to', 'hospital'); set('doctor_user_id', null); set('doctor_employee_id', null);
    } else if (doctorId || doctorEmployeeId) {
      await checkChargeDoctor(client, scope, { doctorId, doctorEmployeeId }, user);
      set('revenue_to', 'doctor'); set('doctor_user_id', doctorId || null); set('doctor_employee_id', doctorEmployeeId || null);
    }
    if (!sets.length) return;
    const { rows } = await client.query(`UPDATE encounter_charges SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, vals);
    await audit.record(client, {
      user, action: 'charge.update', entity: scope.erTicketId ? 'er_ticket' : 'admission', entityId: scopeId(scope),
      before: { chargeId: charge.id, ...chargeSnapshot(charge) }, after: { chargeId: charge.id, ...chargeSnapshot(rows[0]) }
    });
  }, user);
  return listCharges(scope, user);
}

async function listCharges(scope, user) {
  requireDb();
  const pool = getPool();
  await loadScope(pool, scope, user);
  const { rows } = await pool.query(
    `SELECT c.*, s.name_ar, s.category, COALESCE(c.unit_price, s.price) AS price, (COALESCE(c.unit_price, s.price) * c.quantity) AS line_total,
            COALESCE(du.full_name, de.full_name) AS doctor_name
       FROM encounter_charges c JOIN services s ON s.id = c.service_id
       LEFT JOIN users du ON du.id = c.doctor_user_id
       LEFT JOIN employees de ON de.id = c.doctor_employee_id
      WHERE c.${scopeColumn(scope)} = $1 AND c.branch_id = $2
      ORDER BY c.charge_date, c.id`, [scopeId(scope), branchOf(user)]);
  const total = rows.reduce((sum, r) => sum + Math.round(Number(r.line_total) * 100), 0) / 100;
  const charges = rows.map(rowToCharge);
  // Nurses and doctors record services without seeing what they cost.
  if (!canSeePrices(user?.roles)) {
    return { charges: charges.map(({ unitPrice, lineTotal, ...rest }) => rest), runningTotal: null };
  }
  return { charges, runningTotal: total.toFixed(2) };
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
  const col = scope.erTicketId ? 'er_tickets' : 'admissions';
  const flag = scope.erTicketId ? 'payment_requested_at' : 'final_invoice_requested_at';
  const link = scope.erTicketId ? 'invoice_id' : 'final_invoice_id';
  if (scope.admissionId) await accrueDaily(scope.admissionId, user);
  if (scope.erTicketId) return requestErBatch(scope.erTicketId, user, doctorEmployeeId);

  // One transaction: the claim, the invoice and the link to exactly the charges read into it commit
  // together. The claim row lock makes a concurrent addCharge/accrueDaily wait and then see the invoice,
  // and a crash part way leaves nothing behind (no orphan invoice to be billed again on retry).
  const invoice = await withTransaction(async (client) => {
    const claim = await client.query(
      `UPDATE ${col} SET ${flag} = NOW() WHERE id = $1 AND branch_id = $2 AND ${flag} IS NULL RETURNING patient_id, visit_id`,
      [scopeId(scope), branchOf(user)]);
    if (!claim.rows[0]) {
      await loadScope(client, scope, user);
      throw new AppError(ErrorCodes.CONFLICT, 'تم إرسال طلب السداد من قبل', 409);
    }
    const pending = await client.query(
      `SELECT id, service_id, quantity, unit_price, doctor_waived, doctor_user_id, doctor_employee_id, revenue_to
         FROM encounter_charges
        WHERE ${scopeColumn(scope)} = $1 AND invoice_id IS NULL AND branch_id = $2 ORDER BY id`,
      [scopeId(scope), branchOf(user)]);
    if (!pending.rows.length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا توجد رسوم لإرسالها للخزنة', 400, { fields: ['charges'] });
    }
    const created = await billing.createInvoice({
      visitId: claim.rows[0].visit_id || null,
      patientId: claim.rows[0].visit_id ? null : claim.rows[0].patient_id,
      items: groupLines(pending.rows, null)
    }, user, { client });
    await client.query(`UPDATE ${col} SET ${link} = $2 WHERE id = $1`, [scopeId(scope), created.id]);
    // only the charges read into this invoice: one added meanwhile must stay uninvoiced, never lost
    await client.query(
      `UPDATE encounter_charges SET invoice_id = $2 WHERE ${scopeColumn(scope)} = $1 AND invoice_id IS NULL AND id = ANY($3::int[])`,
      [scopeId(scope), created.id, pending.rows.map((c) => c.id)]);
    await audit.record(client, {
      user, action: 'charge.payment_request', entity: scope.erTicketId ? 'er_ticket' : 'admission',
      entityId: scopeId(scope), after: { invoiceId: created.id, total: created.total }
    });
    return created;
  }, user);
  outbox.notify();
  return invoice;
}

/** Group charges into invoice lines: one line per service, price, waiver, doctor and revenue owner. */
function groupLines(charges, doctorEmployeeId) {
  const byLine = new Map();
  for (const c of charges) {
    const key = `${c.service_id}:${c.unit_price ?? ''}:${c.doctor_waived}:${c.doctor_user_id ?? ''}:${c.doctor_employee_id ?? ''}:${c.revenue_to}`;
    const line = byLine.get(key) || toItem(c.service_id, 0, c.unit_price, c.doctor_waived, doctorEmployeeId,
      { doctorId: c.doctor_user_id, doctorEmployeeId: c.doctor_employee_id, revenueTo: c.revenue_to });
    line.quantity += c.quantity;
    byLine.set(key, line);
  }
  return [...byLine.values()];
}

/** ER: invoice only the charges not yet invoiced. Repeatable; the cashier sees just the new batch. */
async function requestErBatch(erTicketId, user, doctorEmployeeId) {
  // One transaction, like the inpatient request: request_lock is taken and dropped inside it, so a
  // second request waits on the row and a crash part way can neither leave an orphan invoice nor a stuck lock.
  const invoice = await withTransaction(async (client) => {
    const claim = await client.query(
      `UPDATE er_tickets SET request_lock = true WHERE id = $1 AND branch_id = $2 AND request_lock = false
       RETURNING patient_id, visit_id`, [erTicketId, branchOf(user)]);
    if (!claim.rows[0]) {
      await loadScope(client, { erTicketId }, user);
      throw new AppError(ErrorCodes.CONFLICT, 'جاري إرسال طلب سداد لهذه الحالة، حاول بعد لحظات', 409);
    }
    // snapshot the exact charge ids in this batch so a charge added meanwhile is never marked invoiced unbilled
    const pending = await client.query(
      `SELECT id, service_id, quantity, unit_price, doctor_waived, doctor_user_id, doctor_employee_id, revenue_to FROM encounter_charges
        WHERE er_ticket_id = $1 AND invoice_id IS NULL AND branch_id = $2 ORDER BY id`,
      [erTicketId, branchOf(user)]);
    if (!pending.rows.length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا توجد رسوم جديدة لإرسالها للخزنة', 400, { fields: ['charges'] });
    }
    const created = await billing.createInvoice({
      visitId: claim.rows[0].visit_id || null,
      patientId: claim.rows[0].visit_id ? null : claim.rows[0].patient_id,
      items: groupLines(pending.rows, doctorEmployeeId)
    }, user, { client });
    await client.query(
      `UPDATE encounter_charges SET invoice_id = $2 WHERE er_ticket_id = $1 AND invoice_id IS NULL AND id = ANY($3::int[])`,
      [erTicketId, created.id, pending.rows.map((c) => c.id)]);
    await client.query(
      'UPDATE er_tickets SET invoice_id = $2, payment_requested_at = NOW(), request_lock = false WHERE id = $1', [erTicketId, created.id]);
    await audit.record(client, {
      user, action: 'charge.payment_request', entity: 'er_ticket', entityId: erTicketId,
      after: { invoiceId: created.id, total: created.total, batch: true }
    });
    return created;
  }, user);
  outbox.notify();
  return invoice;
}

module.exports = { addCharge, updateCharge, removeCharge, listCharges, accrueDaily, requestPayment };
