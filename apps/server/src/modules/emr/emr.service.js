/**
 * EMR Service
 * Phase 3 - Electronic Medical Record foundation
 * Rules from plan:
 * - Templates per specialty
 * - ICD-10 ready
 * - Allergies always visible
 * - Orders linked to visit
 * - No hard delete of clinical notes
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');

const notes = new Map();
const orders = new Map();

/**
 * Create a clinical note / encounter note
 */
async function createNote(data, user) {
  const {
    visitId,
    patientId,
    chiefComplaint = '',
    history = '',
    examination = '',
    diagnosis = [],
    plan = '',
    specialty = 'عام'
  } = data;

  if (!visitId || !patientId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الزيارة والمريض مطلوبان', 400);
  }

  const note = {
    id: `note_${Date.now()}`,
    visitId,
    patientId,
    chiefComplaint,
    history,
    examination,
    diagnosis: Array.isArray(diagnosis) ? diagnosis : [],
    plan,
    specialty,
    doctorId: user?.id,
    doctorName: user?.fullName || user?.username,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    isActive: true
  };

  notes.set(note.id, note);

  logger.info('EMR note created', {
    noteId: note.id,
    visitId,
    specialty
  });

  return note;
}

/**
 * Create a clinical order (Lab / Radiology / Procedure)
 */
async function createOrder(data, user) {
  const {
    visitId,
    patientId,
    orderType, // lab | radiology | procedure
    items = [],
    priority = 'normal', // normal | urgent | stat
    notes: orderNotes = ''
  } = data;

  if (!visitId || !patientId || !orderType || items.length === 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات الطلب غير مكتملة', 400);
  }

  const order = {
    id: `ord_${Date.now()}`,
    visitId,
    patientId,
    orderType,
    items,
    priority,
    notes: orderNotes,
    status: 'pending', // pending | paid | in_progress | completed | cancelled
    orderedBy: user?.id,
    orderedAt: new Date().toISOString(),
    branchId: user?.branchId || 1
  };

  orders.set(order.id, order);

  await eventBus.publish(DomainEvents.ORDER_CREATED, {
    orderId: order.id,
    visitId,
    patientId,
    orderType,
    priority
  });

  logger.info('Clinical order created', {
    orderId: order.id,
    orderType,
    priority
  });

  return order;
}

/**
 * Get notes for a patient (longitudinal)
 */
async function getPatientNotes(patientId, limit = 20) {
  return Array.from(notes.values())
    .filter(n => n.patientId === patientId && n.isActive)
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, limit);
}

/**
 * Get orders for a visit
 */
async function getVisitOrders(visitId) {
  return Array.from(orders.values())
    .filter(o => o.visitId === visitId);
}

module.exports = {
  createNote,
  createOrder,
  getPatientNotes,
  getVisitOrders
};
