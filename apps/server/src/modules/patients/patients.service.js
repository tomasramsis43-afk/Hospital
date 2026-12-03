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
async function registerPatient(data, user) {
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
async function findPatients({ q, mrn, phone, limit = 20 }) {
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
async function getPatientById(id) {
  const patient = patients.get(id);
  if (!patient || !patient.isActive) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  return patient;
}

module.exports = {
  registerPatient,
  findPatients,
  getPatientById
};
