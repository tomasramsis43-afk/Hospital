/**
 * Emergency Service
 * Phase 5 - ER / Emergency
 * Rules from plan:
 * - Ticket opens in seconds
 * - Services added on the ticket
 * - Can be completed later
 * - Discharge permission required
 * - Events: er.ticket_opened, er.ticket_closed
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { Money } = require('../../core/money/Money');

const tickets = new Map();
let ticketCounter = 100;

function generateTicketNumber() {
  ticketCounter += 1;
  return `ER${String(ticketCounter).padStart(5, '0')}`;
}

/**
 * Open ER ticket quickly
 */
async function openTicket(data, user) {
  const {
    patientId = null,          // can be unknown initially
    patientName = 'مجهول',
    age = null,
    gender = null,
    chiefComplaint = '',
    triageLevel = 3,           // 1=critical ... 5=non-urgent
    arrivalMode = 'walkin',    // walkin | ambulance | police
    branchId = user?.branchId || 1
  } = data;

  const ticket = {
    id: `ert_${Date.now()}`,
    ticketNumber: generateTicketNumber(),
    patientId,
    patientName,
    age,
    gender,
    chiefComplaint,
    triageLevel,
    arrivalMode,
    status: 'open',            // open | in_treatment | pending_discharge | closed
    services: [],              // services added later
    totalAmount: '0.00',
    branchId,
    openedAt: new Date().toISOString(),
    openedBy: user?.id,
    closedAt: null,
    dischargeApprovedBy: null
  };

  tickets.set(ticket.id, ticket);

  await eventBus.publish(DomainEvents.ER_TICKET_OPENED, {
    ticketId: ticket.id,
    ticketNumber: ticket.ticketNumber,
    triageLevel,
    patientName
  });

  logger.info('ER ticket opened', {
    ticketNumber: ticket.ticketNumber,
    triageLevel,
    arrivalMode
  });

  return ticket;
}

/**
 * Add service to ER ticket
 */
async function addService(ticketId, service, user) {
  const ticket = tickets.get(ticketId);
  if (!ticket) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'تذكرة الطوارئ غير موجودة', 404);
  }
  if (ticket.status === 'closed') {
    throw new AppError(ErrorCodes.CONFLICT, 'التذكرة مغلقة', 409);
  }

  const item = {
    id: `srv_${Date.now()}`,
    name: service.name,
    amount: Money.normalize(service.amount || 0),
    addedAt: new Date().toISOString(),
    addedBy: user?.id
  };

  ticket.services.push(item);
  ticket.totalAmount = Money.add(ticket.totalAmount, item.amount);
  ticket.updatedAt = new Date().toISOString();

  logger.info('Service added to ER ticket', {
    ticketNumber: ticket.ticketNumber,
    service: item.name
  });

  return ticket;
}

/**
 * Approve discharge (requires permission)
 */
async function approveDischarge(ticketId, user) {
  const ticket = tickets.get(ticketId);
  if (!ticket) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'التذكرة غير موجودة', 404);
  }

  ticket.status = 'pending_discharge';
  ticket.dischargeApprovedBy = user?.id;
  ticket.dischargeApprovedAt = new Date().toISOString();

  return ticket;
}

/**
 * Close ticket
 */
async function closeTicket(ticketId, user) {
  const ticket = tickets.get(ticketId);
  if (!ticket) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'التذكرة غير موجودة', 404);
  }

  ticket.status = 'closed';
  ticket.closedAt = new Date().toISOString();
  ticket.closedBy = user?.id;

  await eventBus.publish(DomainEvents.ER_TICKET_CLOSED, {
    ticketId: ticket.id,
    ticketNumber: ticket.ticketNumber
  });

  logger.info('ER ticket closed', { ticketNumber: ticket.ticketNumber });
  return ticket;
}

/**
 * List active tickets
 */
async function listActiveTickets(branchId) {
  return Array.from(tickets.values())
    .filter(t => t.status !== 'closed')
    .filter(t => !branchId || t.branchId === branchId)
    .sort((a, b) => a.triageLevel - b.triageLevel || new Date(a.openedAt) - new Date(b.openedAt));
}

module.exports = {
  openTicket,
  addService,
  approveDischarge,
  closeTicket,
  listActiveTickets
};
