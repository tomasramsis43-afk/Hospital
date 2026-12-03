/**
 * Inpatient Service
 * Phase 6 - Wards, Beds, Admission, Discharge
 * Rules from plan:
 * - Bed status: available | occupied | reserved | maintenance | cleaning
 * - Admission linked to patient + visit
 * - Nursing notes
 * - Discharge approval
 * - Events: admission.created, bed.status_changed, discharge.approved
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');

const beds = new Map();
const admissions = new Map();

// Seed some beds
function seedBeds() {
  const wards = [
    { name: 'الباطنة', prefix: 'M', count: 8 },
    { name: 'الجراحة', prefix: 'S', count: 6 },
    { name: 'العناية المركزة', prefix: 'ICU', count: 4 },
    { name: 'الأطفال', prefix: 'P', count: 6 }
  ];

  wards.forEach(ward => {
    for (let i = 1; i <= ward.count; i++) {
      const id = `bed_${ward.prefix}_${i}`;
      beds.set(id, {
        id,
        code: `${ward.prefix}-${String(i).padStart(2, '0')}`,
        ward: ward.name,
        status: 'available', // available | occupied | reserved | maintenance | cleaning
        currentAdmissionId: null,
        branchId: 1
      });
    }
  });
}
seedBeds();

/**
 * Get beds overview
 */
async function getBeds(ward = null) {
  let list = Array.from(beds.values());
  if (ward) list = list.filter(b => b.ward === ward);
  return list;
}

/**
 * Admit patient to a bed
 */
async function admitPatient(data, user) {
  const {
    patientId,
    visitId = null,
    bedId,
    diagnosis = '',
    attendingDoctorId = null,
    ward,
    branchId = user?.branchId || 1
  } = data;

  if (!patientId || !bedId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المريض والسرير مطلوبان', 400);
  }

  const bed = beds.get(bedId);
  if (!bed) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'السرير غير موجود', 404);
  }
  if (bed.status !== 'available' && bed.status !== 'reserved') {
    throw new AppError(ErrorCodes.CONFLICT, 'السرير غير متاح', 409);
  }

  const admission = {
    id: `adm_${Date.now()}`,
    patientId,
    visitId,
    bedId,
    bedCode: bed.code,
    ward: bed.ward,
    diagnosis,
    attendingDoctorId,
    status: 'active', // active | discharged
    admittedAt: new Date().toISOString(),
    admittedBy: user?.id,
    dischargedAt: null,
    dischargeApprovedBy: null,
    branchId
  };

  admissions.set(admission.id, admission);

  // Update bed
  bed.status = 'occupied';
  bed.currentAdmissionId = admission.id;

  await eventBus.publish(DomainEvents.ADMISSION_CREATED, {
    admissionId: admission.id,
    patientId,
    bedCode: bed.code,
    ward: bed.ward
  });

  await eventBus.publish(DomainEvents.BED_STATUS_CHANGED, {
    bedId: bed.id,
    status: 'occupied',
    admissionId: admission.id
  });

  logger.info('Patient admitted', {
    admissionId: admission.id,
    bed: bed.code,
    ward: bed.ward
  });

  return admission;
}

/**
 * Approve discharge
 */
async function approveDischarge(admissionId, user) {
  const admission = admissions.get(admissionId);
  if (!admission) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الإقامة غير موجودة', 404);
  }
  if (admission.status === 'discharged') {
    throw new AppError(ErrorCodes.CONFLICT, 'تم الخروج بالفعل', 409);
  }

  admission.status = 'discharged';
  admission.dischargedAt = new Date().toISOString();
  admission.dischargeApprovedBy = user?.id;

  // Free the bed
  const bed = beds.get(admission.bedId);
  if (bed) {
    bed.status = 'cleaning'; // needs cleaning before available
    bed.currentAdmissionId = null;

    await eventBus.publish(DomainEvents.BED_STATUS_CHANGED, {
      bedId: bed.id,
      status: 'cleaning'
    });
  }

  await eventBus.publish(DomainEvents.DISCHARGE_APPROVED, {
    admissionId: admission.id,
    patientId: admission.patientId
  });

  logger.info('Discharge approved', { admissionId: admission.id });
  return admission;
}

/**
 * Get active admissions
 */
async function getActiveAdmissions(ward = null) {
  let list = Array.from(admissions.values()).filter(a => a.status === 'active');
  if (ward) list = list.filter(a => a.ward === ward);
  return list;
}

module.exports = {
  getBeds,
  admitPatient,
  approveDischarge,
  getActiveAdmissions
};
