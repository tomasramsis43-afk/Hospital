/**
 * Patients Service
 * Phase 1 - Patient File & Reception foundation
 * Rules from plan:
 * - Unique MRN
 * - Arabic-friendly search later (pg_trgm)
 * - No hard delete
 * - Merge support with audit
 * - branch_id from day one
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

// Temporary store for foundation stage
const patients = new Map();
let mrnCounter = 1000;

function generateMRN() {
  mrnCounter += 1;
  return `MRN${String(mrnCounter).padStart(8, '0')}`;
}

/**
 * Register a new patient
 */
async function registerPatientMem(data, user) {
  const {
    fullName,
    phone,
    nationalId,
    dateOfBirth,
    gender,
    address,
    bloodType,
    allergies = [],
    branchId = user?.branchId || 1
  } = data;

  if (!fullName || !phone) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاسم ورقم الهاتف مطلوبان', 400);
  }

  // Simple duplicate check by phone (later: better matching)
  for (const p of patients.values()) {
    if (p.phone === phone && p.isActive) {
      throw new AppError(
        ErrorCodes.CONFLICT,
        'يوجد مريض مسجل بنفس رقم الهاتف. هل تريد الدمج؟',
        409,
        { existingId: p.id, existingMRN: p.mrn }
      );
    }
  }

  const patient = {
    id: `pat_${Date.now()}`,
    mrn: generateMRN(),
    fullName: fullName.trim(),
    phone,
    nationalId: nationalId || null,
    dateOfBirth: dateOfBirth || null,
    gender: gender || null,
    address: address || null,
    bloodType: bloodType || null,
    allergies: Array.isArray(allergies) ? allergies : [],
    branchId,
    isActive: true,
    createdAt: new Date().toISOString(),
    createdBy: user?.id || null,
    updatedAt: new Date().toISOString()
  };

  patients.set(patient.id, patient);

  await eventBus.publish(DomainEvents.PATIENT_REGISTERED, {
    patientId: patient.id,
    mrn: patient.mrn,
    fullName: patient.fullName,
    branchId
  });

  logger.info('Patient registered', { mrn: patient.mrn, patientId: patient.id });

  return {
    id: patient.id,
    mrn: patient.mrn,
    fullName: patient.fullName,
    phone: patient.phone,
    allergies: patient.allergies
  };
}

/**
 * Find patient by MRN or phone or name (basic)
 */
async function findPatientsMem({ q, mrn, phone, limit = 20 }) {
  let results = Array.from(patients.values()).filter(p => p.isActive);

  if (mrn) {
    results = results.filter(p => p.mrn === mrn);
  } else if (phone) {
    results = results.filter(p => p.phone === phone);
  } else if (q) {
    const term = q.toLowerCase();
    results = results.filter(p =>
      p.fullName.toLowerCase().includes(term) ||
      p.phone.includes(term) ||
      p.mrn.toLowerCase().includes(term)
    );
  }

  return results.slice(0, limit).map(p => ({
    id: p.id,
    mrn: p.mrn,
    fullName: p.fullName,
    phone: p.phone,
    gender: p.gender,
    allergies: p.allergies,
    bloodType: p.bloodType
  }));
}

/**
 * Get single patient
 */
async function getPatientByIdMem(id) {
  const patient = patients.get(id);
  if (!patient || !patient.isActive) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  return patient;
}

// ---------------- PostgreSQL implementation ----------------

function rowToPatient(r) {
  return {
    id: r.id, mrn: r.mrn, fullName: r.full_name, phone: r.phone,
    nationalId: r.national_id, dateOfBirth: r.date_of_birth, gender: r.gender,
    address: r.address, bloodType: r.blood_type, allergies: r.allergies || [],
    branchId: r.branch_id, isActive: r.is_active, createdAt: r.created_at, updatedAt: r.updated_at
  };
}

async function registerPatientDb(data, user) {
  const { fullName, phone, nationalId, dateOfBirth, gender, address, bloodType,
    allergies = [], branchId = user?.branchId || 1 } = data;

  if (!fullName || !phone) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاسم ورقم الهاتف مطلوبان', 400);
  }
  const pool = getPool();
  const dup = await pool.query('SELECT id, mrn FROM patients WHERE phone = $1 AND is_active = true LIMIT 1', [phone]);
  if (dup.rows[0]) {
    throw new AppError(ErrorCodes.CONFLICT, 'يوجد مريض مسجل بنفس رقم الهاتف. هل تريد الدمج؟', 409,
      { existingId: dup.rows[0].id, existingMRN: dup.rows[0].mrn });
  }
  const patient = await withTransaction(async (client) => {
    const res = await client.query(
      `INSERT INTO patients (mrn, full_name, phone, national_id, date_of_birth, gender, address, blood_type, allergies, branch_id, created_by)
       VALUES ('MRN' || lpad(nextval('mrn_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [fullName.trim(), phone, nationalId || null, dateOfBirth || null, gender || null, address || null,
        bloodType || null, Array.isArray(allergies) ? allergies : [], branchId, Number.isInteger(user?.id) ? user.id : null]
    );
    const created = rowToPatient(res.rows[0]);
    await audit.record(client, { user, action: 'patient.create', entity: 'patient', entityId: created.id, after: { mrn: created.mrn } });
    await outbox.enqueue(client, DomainEvents.PATIENT_REGISTERED, {
      patientId: created.id, mrn: created.mrn, fullName: created.fullName, branchId
    });
    return created;
  });
  outbox.notify();
  logger.info('Patient registered', { mrn: patient.mrn, patientId: patient.id });
  return { id: patient.id, mrn: patient.mrn, fullName: patient.fullName, phone: patient.phone, allergies: patient.allergies };
}

async function findPatientsDb({ q, mrn, phone, limit = 20 }) {
  const lim = Math.min(Math.max(parseInt(limit, 10) || 20, 1), 100);
  const where = ['is_active = true'];
  const params = [];
  if (mrn) { params.push(mrn); where.push(`mrn = $${params.length}`); }
  else if (phone) { params.push(phone); where.push(`phone = $${params.length}`); }
  else if (q) {
    params.push(`%${String(q).replace(/[\\%_]/g, '\\$&')}%`);
    where.push(`(full_name ILIKE $${params.length} OR phone LIKE $${params.length} OR mrn ILIKE $${params.length})`);
  }
  params.push(lim);
  const res = await getPool().query(
    `SELECT * FROM patients WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT $${params.length}`, params);
  return res.rows.map(r => {
    const p = rowToPatient(r);
    return { id: p.id, mrn: p.mrn, fullName: p.fullName, phone: p.phone, gender: p.gender, allergies: p.allergies, bloodType: p.bloodType };
  });
}

async function getPatientByIdDb(id) {
  const n = parseInt(id, 10);
  if (!Number.isInteger(n) || String(n) !== String(id)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  const res = await getPool().query('SELECT * FROM patients WHERE id = $1 AND is_active = true', [n]);
  if (!res.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  return rowToPatient(res.rows[0]);
}

// ---------------- Public API (DB when connected, in-memory fallback otherwise) ----------------

const registerPatient = (data, user) => isDatabaseMock() ? registerPatientMem(data, user) : registerPatientDb(data, user);
async function findPatients(query, user) {
  if (isDatabaseMock()) return findPatientsMem(query);
  const results = await findPatientsDb(query);
  await audit.recordAccess(user, results.map((p) => p.id), 'patient.search');
  return results;
}

async function getPatientById(id, user) {
  if (isDatabaseMock()) return getPatientByIdMem(id);
  const patient = await getPatientByIdDb(id);
  await audit.recordAccess(user, [patient.id], 'patient.view');
  return patient;
}

module.exports = {
  registerPatient,
  findPatients,
  getPatientById
};
