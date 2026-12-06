/**
 * Event Bus + Outbox Pattern
 * حسب الخطة: الحدث يتكتب في نفس معاملة البيانات
 * ثم Outbox Relay ينشره
 */

const { EventEmitter } = require('events');

class EventBus extends EventEmitter {
  constructor() {
    super();
    this.setMaxListeners(50);
  }

  /**
   * Publish domain event
   * In real implementation this will write to outbox table inside transaction
   */
  async publish(eventName, payload, options = {}) {
    const event = {
      id: options.id || `evt_${Date.now()}_${Math.random().toString(36).slice(2, 9)}`,
      name: eventName,
      payload,
      occurredAt: new Date().toISOString(),
      metadata: options.metadata || {}
    };

    // For now emit in-process. Later: write to outbox table
    this.emit(eventName, event);
    this.emit('*', event); // wildcard for logging/audit

    return event;
  }

  subscribe(eventName, handler) {
    this.on(eventName, handler);
  }
}

// Singleton
const eventBus = new EventBus();

// Domain Events Catalog (from the plan)
const DomainEvents = {
  PATIENT_REGISTERED: 'patient.registered',
  PATIENT_MERGED: 'patient.merged',
  PATIENT_UPDATED: 'patient.updated',
  VISIT_OPENED: 'visit.opened',
  APPOINTMENT_BOOKED: 'appointment.booked',
  APPOINTMENT_CANCELLED: 'appointment.cancelled',
  APPOINTMENT_CHECKED_IN: 'appointment.checked_in',
  APPOINTMENT_RESCHEDULED: 'appointment.rescheduled',
  CLINIC_ABSENCE_RECORDED: 'clinic.absence_recorded',
  CLINIC_COVER_ASSIGNED: 'clinic.cover_assigned',
  CLINIC_ABSENCE_RESTORED: 'clinic.absence_restored',
  EMR_NOTE_CREATED: 'emr.note_created',
  ORDER_CREATED: 'order.created',
  ORDER_STATUS_CHANGED: 'order.status_changed',
  INVOICE_SENT: 'invoice.sent',
  INVOICE_APPROVED: 'invoice.approved',
  INVOICE_RETURNED: 'invoice.returned',
  INVOICE_CANCEL_REQUESTED: 'invoice.cancel_requested',
  INVOICE_CANCEL_REJECTED: 'invoice.cancel_rejected',
  INVOICE_PAID: 'invoice.paid',
  INVOICE_VOIDED: 'invoice.voided',
  REFUND_ISSUED: 'refund.issued',
  SHIFT_OPENED: 'shift.opened',
  SHIFT_CLOSED: 'shift.closed',
  QUEUE_CALLED: 'queue.called',
  LAB_SAMPLE_RECEIVED: 'lab.sample_received',
  LAB_RESULT_READY: 'lab.result_ready',
  RADIOLOGY_REPORT_READY: 'radiology.report_ready',
  ER_TICKET_OPENED: 'er.ticket_opened',
  ADMISSION_CREATED: 'admission.created',
  BED_STATUS_CHANGED: 'bed.status_changed',
  DISCHARGE_APPROVED: 'discharge.approved',
  SURGERY_SCHEDULED: 'surgery.scheduled',
  PHARMACY_DISPENSED: 'pharmacy.dispensed',
  STOCK_LOW: 'stock.low',
  STOCK_EXPIRING: 'stock.expiring'
};

module.exports = { eventBus, DomainEvents, EventBus };
