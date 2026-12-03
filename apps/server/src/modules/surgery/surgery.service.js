/**
 * Surgery Service
 * Phase 7 - Operating Rooms
 * Rules from plan:
 * - Schedule surgeries
 * - OR status
 * - Pre-op / Intra-op / Post-op notes
 * - Event: surgery.scheduled
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');

const operatingRooms = [
  { id: 'or_1', name: 'غرفة عمليات 1', status: 'available' },
  { id: 'or_2', name: 'غرفة عمليات 2', status: 'available' },
  { id: 'or_3', name: 'غرفة عمليات 3', status: 'maintenance' }
];

const surgeries = new Map();

/**
 * Schedule a surgery
 */
async function scheduleSurgery(data, user) {
  const {
    patientId,
    admissionId = null,
    procedureName,
    surgeonId,
    orId,
    scheduledAt,
    estimatedDurationMin = 60,
    anesthesiaType = 'general',
    notes = '',
    branchId = user?.branchId || 1
  } = data;

  if (!patientId || !procedureName || !orId || !scheduledAt) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات العملية غير مكتملة', 400);
  }

  const or = operatingRooms.find(r => r.id === orId);
  if (!or) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'غرفة العمليات غير موجودة', 404);
  }

  const surgery = {
    id: `sur_${Date.now()}`,
    patientId,
    admissionId,
    procedureName,
    surgeonId,
    orId,
    orName: or.name,
    scheduledAt,
    estimatedDurationMin,
    anesthesiaType,
    status: 'scheduled', // scheduled | in_progress | completed | cancelled
    notes,
    preOpNotes: '',
    intraOpNotes: '',
    postOpNotes: '',
    branchId,
    createdBy: user?.id,
    createdAt: new Date().toISOString()
  };

  surgeries.set(surgery.id, surgery);

  await eventBus.publish(DomainEvents.SURGERY_SCHEDULED, {
    surgeryId: surgery.id,
    patientId,
    procedureName,
    scheduledAt,
    orName: or.name
  });

  logger.info('Surgery scheduled', {
    surgeryId: surgery.id,
    procedure: procedureName,
    or: or.name
  });

  return surgery;
}

/**
 * Update surgery status
 */
async function updateSurgeryStatus(surgeryId, status, user) {
  const surgery = surgeries.get(surgeryId);
  if (!surgery) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'العملية غير موجودة', 404);
  }

  const valid = ['scheduled', 'in_progress', 'completed', 'cancelled'];
  if (!valid.includes(status)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حالة غير صحيحة', 400);
  }

  surgery.status = status;
  surgery.updatedAt = new Date().toISOString();
  surgery.updatedBy = user?.id;

  // Update OR status simply
  const or = operatingRooms.find(r => r.id === surgery.orId);
  if (or) {
    if (status === 'in_progress') or.status = 'occupied';
    if (status === 'completed' || status === 'cancelled') or.status = 'available';
  }

  logger.info('Surgery status updated', { surgeryId, status });
  return surgery;
}

/**
 * List surgeries
 */
async function listSurgeries({ status, date } = {}) {
  let list = Array.from(surgeries.values());
  if (status) list = list.filter(s => s.status === status);
  return list.sort((a, b) => new Date(a.scheduledAt) - new Date(b.scheduledAt));
}

/**
 * Get operating rooms
 */
function getOperatingRooms() {
  return operatingRooms;
}

module.exports = {
  scheduleSurgery,
  updateSurgeryStatus,
  listSurgeries,
  getOperatingRooms
};
