/**
 * Inpatient Service — Phase 5, persisted.
 * Rules from the plan:
 * - Bed states: available | occupied | reserved | maintenance | cleaning
 * - An admission links a patient and (optionally) a visit to one bed
 * - Discharge is approved by an authorised user; the bed then needs cleaning
 * - Nursing notes are appended with vitals, never edited in place
 * - Events: admission.created, bed.status_changed, discharge.approved
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const charges = require('../charges/charges.service');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const BED_STATUSES = ['available', 'occupied', 'reserved', 'maintenance', 'cleaning'];

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'القسم الداخلي يحتاج قاعدة بيانات', 503);
}

const rowToBed = (r) => ({
  id: r.id, code: r.code, ward: r.ward, status: r.status,
  building: r.building_name, floor: r.floor_name, room: r.room_name, unitType: r.unit_type,
  currentAdmissionId: r.current_admission_id, branchId: r.branch_id,
  patientName: r.patient_name || null, patientId: r.patient_id || null, mrn: r.mrn || null
});

const rowToAdmission = (r) => ({
  id: r.id, patientId: r.patient_id, visitId: r.visit_id, bedId: r.bed_id,
  ward: r.ward, diagnosis: r.diagnosis, status: r.status,
  attendingDoctorId: r.attending_doctor_id, doctorEmployeeId: r.doctor_employee_id, admittedAt: r.admitted_at,
  admittedBy: r.admitted_by, dischargedAt: r.discharged_at,
  roomServiceId: r.room_service_id, nursingServiceId: r.nursing_service_id,
  admissionSource: r.admission_source, dischargeType: r.discharge_type, finalInvoiceId: r.final_invoice_id,
  dischargeApprovedBy: r.discharge_approved_by, dischargeReason: r.discharge_reason,
  branchId: r.branch_id,
  patientName: r.patient_name, mrn: r.mrn, bedCode: r.bed_code, doctorName: r.doctor_name
});

const rowToNote = (r) => ({
  id: r.id, admissionId: r.admission_id, patientId: r.patient_id, note: r.note,
  vitals: r.vitals || {}, nurseId: r.nurse_id, nurseName: r.nurse_name || null,
  createdAt: r.created_at
});

async function getBeds(ward, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT b.*, a.patient_id, p.full_name AS patient_name, p.mrn
         FROM beds b
         LEFT JOIN admissions a ON a.id = b.current_admission_id AND a.status = 'active'
         LEFT JOIN patients p ON p.id = a.patient_id
        WHERE b.branch_id = $1 AND ($2::text IS NULL OR b.ward = $2)
        ORDER BY b.building_name, b.floor_name, b.room_name, b.ward, b.code`, [branchOf(user), ward || null]);
    return rows.map(rowToBed);
  });
}

/**
 * Manual bed state changes (cleaning done, maintenance started/ended).
 * Occupied beds are only freed by a discharge.
 */
async function setBedStatus(bedId, status, user) {
  requireDb();
  if (!BED_STATUSES.includes(status)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حالة السرير غير معروفة', 400, { fields: ['status'] });
  }
  const pool = getPool();
  const { rows } = await pool.query('SELECT * FROM beds WHERE id = $1 AND branch_id = $2', [bedId, branchOf(user)]);
  const bed = rows[0];
  if (!bed) throw new AppError(ErrorCodes.NOT_FOUND, 'السرير غير موجود', 404);
  if (bed.status === 'occupied' && status !== 'occupied') {
    throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن تغيير حالة سرير مشغول قبل تسجيل الخروج', 409);
  }
  if (status === 'occupied' && bed.status !== 'occupied') {
    throw new AppError(ErrorCodes.CONFLICT, 'السرير يُشغل من خلال تسجيل إدخال مريض', 409);
  }
  // Only from the state just read: an admission that took the bed meanwhile is not overwritten.
  const updated = await pool.query(
    `UPDATE beds SET status = $2, updated_at = NOW()
      WHERE id = $1 AND branch_id = $3 AND status = $4 AND status <> 'occupied' RETURNING *`,
    [bedId, status, branchOf(user), bed.status]);
  if (!updated.rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'تغيرت حالة السرير الآن؛ حدّث الشاشة وحاول مرة أخرى', 409);
  await audit.record(pool, {
    user, action: 'bed.status', entity: 'bed', entityId: bedId,
    before: { status: bed.status }, after: { status }
  });
  await outbox.enqueue(pool, DomainEvents.BED_STATUS_CHANGED, { bedId, status });
  outbox.notify();
  return rowToBed(updated.rows[0]);
}

const BED_FIELDS = { code: 'code', ward: 'ward', building: 'building_name', floor: 'floor_name', room: 'room_name', unitType: 'unit_type' };

const bedConflict = (err) => (err.code === '23505'
  ? new AppError(ErrorCodes.CONFLICT, 'كود السرير مستخدم من قبل', 409, { fields: ['code'] })
  : err);

/** Add a bed to the hospital's layout. It starts available. */
async function createBed(data, user) {
  requireDb();
  try {
    const bed = await withTransaction(async (client) => {
      const { rows } = await client.query(
        `INSERT INTO beds (code, ward, status, branch_id, building_name, floor_name, room_name, unit_type)
         VALUES ($1, $2, 'available', $3, COALESCE($4, 'المبنى الرئيسي'), COALESCE($5, 'غير محدد'), COALESCE($6, 'غير محددة'), $7)
         RETURNING *`,
        [data.code, data.ward, branchOf(user), data.building ?? null, data.floor ?? null, data.room ?? null, data.unitType || 'inpatient']);
      await audit.record(client, { user, action: 'bed.create', entity: 'bed', entityId: rows[0].id, after: rowToBed(rows[0]) });
      await outbox.enqueue(client, DomainEvents.BED_STATUS_CHANGED, { bedId: rows[0].id, status: rows[0].status });
      return rows[0];
    }, user);
    outbox.notify();
    return rowToBed(bed);
  } catch (err) {
    throw bedConflict(err);
  }
}

/** Change a bed's code, ward or location. An occupied bed keeps its details until the patient leaves. */
async function updateBed(bedId, data, user) {
  requireDb();
  try {
    const bed = await withTransaction(async (client) => {
      const { rows } = await client.query(
        'SELECT * FROM beds WHERE id = $1 AND branch_id = $2 FOR UPDATE', [bedId, branchOf(user)]);
      const before = rows[0];
      if (!before) throw new AppError(ErrorCodes.NOT_FOUND, 'السرير غير موجود', 404);
      if (before.status === 'occupied') {
        throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن تعديل سرير مشغول قبل خروج المريض', 409);
      }
      const sets = [];
      const values = [bedId, branchOf(user)];
      for (const [key, column] of Object.entries(BED_FIELDS)) {
        if (data[key] === undefined) continue;
        values.push(data[key]);
        sets.push(`${column} = $${values.length}`);
      }
      const { rows: updated } = await client.query(
        `UPDATE beds SET ${sets.join(', ')}, updated_at = NOW() WHERE id = $1 AND branch_id = $2 RETURNING *`, values);
      await audit.record(client, {
        user, action: 'bed.update', entity: 'bed', entityId: bedId, before: rowToBed(before), after: rowToBed(updated[0])
      });
      await outbox.enqueue(client, DomainEvents.BED_STATUS_CHANGED, { bedId: updated[0].id, status: updated[0].status });
      return updated[0];
    }, user);
    outbox.notify();
    return rowToBed(bed);
  } catch (err) {
    throw bedConflict(err);
  }
}

/**
 * Remove a bed added by mistake. A bed that ever held a patient stays, because admissions point
 * to it; it is taken out of use by putting it under maintenance instead.
 */
async function deleteBed(bedId, user) {
  requireDb();
  await withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM beds WHERE id = $1 AND branch_id = $2 FOR UPDATE', [bedId, branchOf(user)]);
    const bed = rows[0];
    if (!bed) throw new AppError(ErrorCodes.NOT_FOUND, 'السرير غير موجود', 404);
    const used = await client.query('SELECT 1 FROM admissions WHERE bed_id = $1 LIMIT 1', [bedId]);
    if (bed.status === 'occupied' || used.rows[0]) {
      throw new AppError(ErrorCodes.CONFLICT, 'السرير عليه إقامات مسجلة فلا يُحذف. حوّل حالته إلى صيانة لإيقافه.', 409);
    }
    await client.query('DELETE FROM beds WHERE id = $1 AND branch_id = $2', [bedId, branchOf(user)]);
    await audit.record(client, { user, action: 'bed.delete', entity: 'bed', entityId: bedId, before: rowToBed(bed) });
    await outbox.enqueue(client, DomainEvents.BED_STATUS_CHANGED, { bedId: bed.id, status: 'removed' });
  }, user);
  outbox.notify();
  return { id: Number(bedId), deleted: true };
}

async function admitPatient(data, user) {
  requireDb();
  const { patientId, bedId, diagnosis = '', roomServiceId = null,
    nursingServiceId = null, admissionSource = null } = data;
  let { attendingDoctorId = null, doctorEmployeeId = null } = data;
  let { visitId = null } = data;
  if (!patientId || !bedId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المريض والسرير مطلوبان', 400, {
      fields: ['patientId', 'bedId']
    });
  }

  const admission = await withTransaction(async (client) => {
    const patient = await client.query(
      'SELECT id, branch_id FROM patients WHERE id = $1 AND is_active = true', [patientId]);
    if (!patient.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    if (patient.rows[0].branch_id !== branchOf(user)) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    }
    if (visitId) {
      const visit = await client.query(
        'SELECT id FROM visits WHERE id = $1 AND patient_id = $2 AND branch_id = $3',
        [visitId, patientId, branchOf(user)]);
      if (!visit.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    }
    // The attending doctor is an HR physician; a login account is optional. Older clients send the
    // doctor's user id instead, which is mapped to the physician linked to that account.
    if (doctorEmployeeId) {
      const doctor = await client.query(
        'SELECT id, user_id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true',
        [doctorEmployeeId, branchOf(user)]);
      if (!doctor.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404, { fields: ['doctorEmployeeId'] });
      attendingDoctorId = doctor.rows[0].user_id || null;
    } else if (attendingDoctorId) {
      const doctor = await client.query(
        'SELECT id FROM users WHERE id = $1 AND branch_id = $2', [attendingDoctorId, branchOf(user)]);
      if (!doctor.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404);
      const linked = await client.query(
        'SELECT id FROM employees WHERE user_id = $1 AND is_doctor = true AND is_active = true ORDER BY id LIMIT 1', [attendingDoctorId]);
      doctorEmployeeId = linked.rows[0]?.id || null;
    }
    const active = await client.query(
      "SELECT id FROM admissions WHERE patient_id = $1 AND branch_id = $2 AND status = 'active'", [patientId, branchOf(user)]);
    if (active.rows[0]) {
      throw new AppError(ErrorCodes.CONFLICT, 'المريض مقيم بالفعل', 409, { admissionId: active.rows[0].id });
    }
    const { rows: bedRows } = await client.query(
      'SELECT * FROM beds WHERE id = $1 AND branch_id = $2 FOR UPDATE', [bedId, branchOf(user)]);
    const bed = bedRows[0];
    if (!bed) throw new AppError(ErrorCodes.NOT_FOUND, 'السرير غير موجود', 404);
    if (!['available', 'reserved'].includes(bed.status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'السرير غير متاح', 409, { bedStatus: bed.status });
    }
    if (roomServiceId) {
      const room = await client.query(
        "SELECT id FROM services WHERE id = $1 AND branch_id = $2 AND is_active = true AND category = 'room'",
        [roomServiceId, branchOf(user)]);
      if (!room.rows[0]) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'خدمة الإقامة غير صحيحة', 400, { fields: ['roomServiceId'] });
      }
    }
    if (nursingServiceId) {
      const nursing = await client.query(
        "SELECT id FROM services WHERE id = $1 AND branch_id = $2 AND is_active = true AND category = 'nursing'",
        [nursingServiceId, branchOf(user)]);
      if (!nursing.rows[0]) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'خدمة التمريض اليومية غير صحيحة', 400, { fields: ['nursingServiceId'] });
      }
    }
    if (!visitId) {
      const v = await client.query(
        `INSERT INTO visits (visit_number, patient_id, specialty, visit_type, queue_status, branch_id, opened_by)
         VALUES ('VIS' || lpad(nextval('visit_seq')::text, 8, '0'), $1, 'تنويم', 'inpatient', 'in_service', $2, $3)
         RETURNING id`, [patientId, branchOf(user), userId(user)]);
      visitId = v.rows[0].id;
    }
    const { rows } = await client.query(
      `INSERT INTO admissions (patient_id, visit_id, bed_id, ward, diagnosis, attending_doctor_id,
         admitted_by, branch_id, room_service_id, nursing_service_id, admission_source, doctor_employee_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
      [patientId, visitId, bedId, bed.ward, diagnosis, attendingDoctorId, userId(user), branchOf(user),
        roomServiceId, nursingServiceId, admissionSource, doctorEmployeeId]);
    await client.query(
      "UPDATE beds SET status = 'occupied', current_admission_id = $2, updated_at = NOW() WHERE id = $1 AND branch_id = $3",
      [bedId, rows[0].id, branchOf(user)]);
    await audit.record(client, {
      user, action: 'admission.create', entity: 'admission', entityId: rows[0].id,
      after: { patientId, bedId, ward: bed.ward, diagnosis, doctorEmployeeId }
    });
    await outbox.enqueue(client, DomainEvents.ADMISSION_CREATED, {
      admissionId: rows[0].id, patientId, bedCode: bed.code, ward: bed.ward
    });
    await outbox.enqueue(client, DomainEvents.BED_STATUS_CHANGED, {
      bedId, status: 'occupied', admissionId: rows[0].id
    });
    return rowToAdmission({ ...rows[0], bed_code: bed.code });
  }, user);
  outbox.notify();
  logger.info('Patient admitted', { admissionId: admission.id, bed: admission.bedCode, ward: admission.ward });
  return admission;
}

async function listAdmissions(user, status = 'active') {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT a.*, p.full_name AS patient_name, p.mrn, b.code AS bed_code, COALESCE(de.full_name, u.full_name) AS doctor_name
         FROM admissions a
         JOIN patients p ON p.id = a.patient_id
         LEFT JOIN beds b ON b.id = a.bed_id
         LEFT JOIN users u ON u.id = a.attending_doctor_id
         LEFT JOIN employees de ON de.id = a.doctor_employee_id
        WHERE a.branch_id = $1 AND ($2::text IS NULL OR a.status = $2)
        ORDER BY a.admitted_at DESC`, [branchOf(user), status || null]);
    return rows.map(rowToAdmission);
  });
}

async function getAdmission(admissionId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT a.*, p.full_name AS patient_name, p.mrn, p.allergies, b.code AS bed_code,
            COALESCE(de.full_name, u.full_name) AS doctor_name
       FROM admissions a
       JOIN patients p ON p.id = a.patient_id
       LEFT JOIN beds b ON b.id = a.bed_id
       LEFT JOIN users u ON u.id = a.attending_doctor_id
       LEFT JOIN employees de ON de.id = a.doctor_employee_id
      WHERE a.id = $1 AND a.branch_id = $2`, [admissionId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الإقامة غير موجودة', 404);
  await audit.recordAccess(user, [rows[0].patient_id], 'admission.view');
  return { ...rowToAdmission(rows[0]), allergies: rows[0].allergies || [] };
}

async function approveDischarge(admissionId, user, reason = null, type = 'discharge') {
  requireDb();
  const admission = await withTransaction(async (client) => {
    const { rows } = await client.query(
      'SELECT * FROM admissions WHERE id = $1 AND branch_id = $2 FOR UPDATE',
      [admissionId, branchOf(user)]);
    const row = rows[0];
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'الإقامة غير موجودة', 404);
    if (row.status !== 'active') throw new AppError(ErrorCodes.CONFLICT, 'تم تسجيل الخروج بالفعل', 409);
    const updated = await client.query(
      `UPDATE admissions SET status = 'discharged', discharged_at = NOW(),
         discharge_approved_by = $2, discharge_reason = $3, discharge_type = $4
       WHERE id = $1 AND branch_id = $5 RETURNING *`, [admissionId, userId(user), reason, type, branchOf(user)]);
    await client.query(
      "UPDATE beds SET status = 'cleaning', current_admission_id = NULL, updated_at = NOW() WHERE id = $1 AND branch_id = $2",
      [row.bed_id, branchOf(user)]);
    await audit.record(client, {
      user, action: 'admission.discharge', entity: 'admission', entityId: admissionId,
      before: { status: 'active' }, after: { status: 'discharged', reason }
    });
    await outbox.enqueue(client, DomainEvents.DISCHARGE_APPROVED, {
      admissionId, patientId: row.patient_id, bedId: row.bed_id
    });
    await outbox.enqueue(client, DomainEvents.BED_STATUS_CHANGED, {
      bedId: row.bed_id, status: 'cleaning'
    });
    return rowToAdmission(updated.rows[0]);
  }, user);
  outbox.notify();
  logger.info('Discharge approved', { admissionId });
  // Discharge decision closes the account: accrue room days and send the payment request to the cashier.
  // The discharge itself must never fail because of billing, so a billing problem is reported instead.
  let finalInvoice = null;
  let billingWarning = null;
  try {
    finalInvoice = await charges.requestPayment({ admissionId }, user);
  } catch (err) {
    billingWarning = err.message;
    logger.warn('Final invoice not created at discharge', { admissionId, message: err.message });
  }
  return { ...admission, finalInvoice, billingWarning };
}

async function addNursingNote(admissionId, data, user) {
  requireDb();
  const { note, vitals = {} } = data;
  if (!note || !String(note).trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نص الملاحظة مطلوب', 400, { fields: ['note'] });
  }
  const pool = getPool();
  const { rows: admissionRows } = await pool.query(
    "SELECT * FROM admissions WHERE id = $1 AND branch_id = $2 AND status = 'active'",
    [admissionId, branchOf(user)]);
  const admission = admissionRows[0];
  if (!admission) throw new AppError(ErrorCodes.NOT_FOUND, 'إقامة نشطة غير موجودة', 404);
  const { rows } = await pool.query(
    `INSERT INTO nursing_notes (admission_id, patient_id, note, vitals, nurse_id, branch_id)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6) RETURNING *`,
    [admissionId, admission.patient_id, String(note).trim(), JSON.stringify(vitals), userId(user), branchOf(user)]);
  await audit.record(pool, {
    user, action: 'nursing.note.create', entity: 'nursing_note', entityId: rows[0].id,
    after: { admissionId, vitals }
  });
  return rowToNote({ ...rows[0], nurse_name: user?.fullName || user?.username });
}

async function getNursingNotes(admissionId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT n.*, u.full_name AS nurse_name
       FROM nursing_notes n LEFT JOIN users u ON u.id = n.nurse_id
      WHERE n.admission_id = $1 AND n.branch_id = $2
      ORDER BY n.created_at DESC`, [admissionId, branchOf(user)]);
  if (!rows.length) {
    const check = await getPool().query('SELECT patient_id FROM admissions WHERE id = $1 AND branch_id = $2',
      [admissionId, branchOf(user)]);
    if (!check.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الإقامة غير موجودة', 404);
  }
  return rows.map(rowToNote);
}

module.exports = {
  getBeds,
  setBedStatus,
  createBed,
  updateBed,
  deleteBed,
  admitPatient,
  listAdmissions,
  getAdmission,
  approveDischarge,
  addNursingNote,
  getNursingNotes,
  BED_STATUSES
};
