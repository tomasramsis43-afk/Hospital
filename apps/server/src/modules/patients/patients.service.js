/**
 * Patients Service — PostgreSQL-backed (Phase 1)
 * Rules: unique MRN (DB sequence), no hard delete, branch_id on every row,
 * duplicate warning by phone, access log on every file open.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const VALID_GENDERS = ['male', 'female'];
const VALID_BLOOD = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

const toApi = (r) => ({
  id: r.id, mrn: r.mrn, fullName: r.full_name, phone: r.phone,
  nationalId: r.national_id, dateOfBirth: r.date_of_birth, gender: r.gender,
  address: r.address, bloodType: r.blood_type, allergies: r.allergies,
  branchId: r.branch_id, createdAt: r.created_at, updatedAt: r.updated_at
});
const toBrief = (r) => ({
  id: r.id, mrn: r.mrn, fullName: r.full_name, phone: r.phone,
  gender: r.gender, allergies: r.allergies, bloodType: r.blood_type
});

async function registerPatient(data, user, ctx = {}) {
  const { fullName, phone, nationalId, dateOfBirth, gender, address, bloodType,
    allergies = [], force = false } = data || {};
  const branchId = data?.branchId || user?.branchId || 1;

  if (!fullName || !String(fullName).trim() || !phone) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاسم ورقم الهاتف مطلوبان', 400);
  }
  if (gender && !VALID_GENDERS.includes(gender)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قيمة النوع غير صحيحة', 400);
  }
  if (bloodType && !VALID_BLOOD.includes(bloodType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'فصيلة الدم غير صحيحة', 400);
  }
  if (!Array.isArray(allergies)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الحساسية يجب أن تكون قائمة', 400);
  }

  if (!force) {
    const dup = await getPool().query(
      'SELECT id, mrn FROM patients WHERE phone = $1 AND is_active LIMIT 1', [phone]);
    if (dup.rows[0]) {
      throw new AppError(ErrorCodes.CONFLICT,
        'يوجد مريض مسجل بنفس رقم الهاتف. هل تريد الدمج؟', 409,
        { existingId: dup.rows[0].id, existingMRN: dup.rows[0].mrn });
    }
  }

  const patient = await withTransaction(async (db) => {
    const { rows } = await db.query(
      `INSERT INTO patients(mrn, full_name, phone, national_id, date_of_birth, gender,
                            address, blood_type, allergies, branch_id, created_by)
       VALUES ('MRN' || LPAD(nextval('mrn_seq')::text, 8, '0'),
               $1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [String(fullName).trim(), phone, nationalId || null, dateOfBirth || null,
        gender || null, address || null, bloodType || null, allergies, branchId,
        user?.id || null]);
    await audit.record({ userId: user?.id, action: 'patient.create', resourceType: 'patient',
      resourceId: rows[0].id, requestId: ctx.requestId, branchId }, db);
    return rows[0];
  });

  await eventBus.publish(DomainEvents.PATIENT_REGISTERED, {
    patientId: patient.id, mrn: patient.mrn, fullName: patient.full_name, branchId
  });
  logger.info('Patient registered', { mrn: patient.mrn, patientId: patient.id });
  return toBrief(patient);
}

async function findPatients({ q, mrn, phone, limit = 20 } = {}, user = null) {
  const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const where = ['is_active']; const params = [];
  if (user?.branchId) { params.push(user.branchId); where.push(`branch_id = $${params.length}`); }
  if (mrn) { params.push(mrn); where.push(`mrn = $${params.length}`); }
  else if (phone) { params.push(phone); where.push(`phone = $${params.length}`); }
  else if (q) {
    const term = `%${String(q).replace(/[\\%_]/g, '\\$&')}%`;
    params.push(term);
    where.push(`(full_name ILIKE $${params.length} OR phone LIKE $${params.length}
                 OR mrn ILIKE $${params.length})`);
  }
  params.push(lim);
  const { rows } = await getPool().query(
    `SELECT * FROM patients WHERE ${where.join(' AND ')}
     ORDER BY created_at DESC, id DESC LIMIT $${params.length}`, params);
  return rows.map(toBrief);
}

async function getPatientById(id, user = null, ctx = {}) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  const { rows } = await getPool().query(
    'SELECT * FROM patients WHERE id = $1 AND is_active', [n]);
  const p = rows[0];
  if (!p || (user?.branchId && p.branch_id !== user.branchId)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  await audit.record({ userId: user?.id, action: 'patient.read', resourceType: 'patient',
    resourceId: p.id, requestId: ctx.requestId, branchId: p.branch_id });
  return toApi(p);
}

module.exports = { registerPatient, findPatients, getPatientById };
