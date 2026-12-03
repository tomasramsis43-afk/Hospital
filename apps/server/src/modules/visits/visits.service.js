/**
 * Visits Service
 * Phase 1 - Opening visits from Reception
 * Rules from plan:
 * - Visit ID generated
 * - Linked to patient + doctor/specialty
 * - Triggers order.created / queue events
 * - branch_id required
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');

const visits = new Map();
let visitCounter = 5000;

function generateVisitId() {
  visitCounter += 1;
  return `VIS${String(visitCounter).padStart(8, '0')}`;
}

/**
 * Open a new visit for a patient
 */
async function openVisit(data, user) {
  const {
    patientId,
    specialty,
    doctorId = null,
    visitType = 'clinic', // clinic | emergency | followup
    notes = '',
    branchId = user?.branchId || 1
  } = data;

  if (!patientId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب تحديد المريض', 400);
  }

  const visit = {
    id: `vis_${Date.now()}`,
    visitNumber: generateVisitId(),
    patientId,
    specialty: specialty || 'عام',
    doctorId,
    visitType,
    status: 'open',          // open | in_progress | completed | cancelled
    queueStatus: 'waiting',  // waiting | called | in_service | done
    notes,
    branchId,
    openedAt: new Date().toISOString(),
    openedBy: user?.id || null,
    closedAt: null
  };

  visits.set(visit.id, visit);

  // Domain events
  await eventBus.publish(DomainEvents.VISIT_OPENED, {
    visitId: visit.id,
    visitNumber: visit.visitNumber,
    patientId,
    specialty,
    branchId
  });

  logger.info('Visit opened', {
    visitNumber: visit.visitNumber,
    patientId,
    specialty
  });

  return {
    id: visit.id,
    visitNumber: visit.visitNumber,
    patientId,
    specialty,
    status: visit.status,
    queueStatus: visit.queueStatus,
    openedAt: visit.openedAt
  };
}

/**
 * Get visit by ID
 */
async function getVisitById(id) {
  const visit = visits.get(id);
  if (!visit) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  }
  return visit;
}

/**
 * List open visits (for queue display)
 */
async function listOpenVisits({ branchId, specialty, limit = 50 }) {
  let results = Array.from(visits.values())
    .filter(v => v.status === 'open');

  if (branchId) results = results.filter(v => v.branchId === branchId);
  if (specialty) results = results.filter(v => v.specialty === specialty);

  return results
    .sort((a, b) => new Date(a.openedAt) - new Date(b.openedAt))
    .slice(0, limit);
}

/**
 * Call next patient in queue
 */
async function callNext(specialty, user) {
  const waiting = Array.from(visits.values())
    .filter(v => v.status === 'open' && v.queueStatus === 'waiting' && v.specialty === specialty)
    .sort((a, b) => new Date(a.openedAt) - new Date(b.openedAt));

  if (waiting.length === 0) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'لا يوجد مرضى في الانتظار', 404);
  }

  const next = waiting[0];
  next.queueStatus = 'called';
  next.calledAt = new Date().toISOString();

  await eventBus.publish(DomainEvents.QUEUE_CALLED, {
    visitId: next.id,
    visitNumber: next.visitNumber,
    specialty,
    patientId: next.patientId
  });

  logger.info('Patient called', { visitNumber: next.visitNumber, specialty });

  return next;
}

module.exports = {
  openVisit,
  getVisitById,
  listOpenVisits,
  callNext
};
