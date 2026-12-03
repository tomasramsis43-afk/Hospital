/**
 * Billing Service
 * Phase 2 - Invoices & Payments
 * Rules from plan:
 * - No hard delete
 * - Idempotency-Key required for payments
 * - NUMERIC amounts
 * - Outbox + Ledger in same transaction (later)
 */

const { Money } = require('../../core/money/Money');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const ledgerService = require('../ledger/ledger.service');

const invoices = new Map();
let invoiceCounter = 10000;

function generateInvoiceNumber() {
  invoiceCounter += 1;
  return `INV${String(invoiceCounter).padStart(8, '0')}`;
}

/**
 * Create a draft invoice linked to a visit
 */
async function createInvoice(data, user) {
  const {
    visitId,
    patientId,
    items = [],
    branchId = user?.branchId || 1
  } = data;

  if (!visitId || !patientId || items.length === 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات الفاتورة غير مكتملة', 400);
  }

  let total = '0.00';
  const normalizedItems = items.map(item => {
    const amount = Money.normalize(item.amount);
    total = Money.add(total, amount);
    return {
      description: item.description,
      amount,
      quantity: item.quantity || 1
    };
  });

  const invoice = {
    id: `inv_${Date.now()}`,
    invoiceNumber: generateInvoiceNumber(),
    visitId,
    patientId,
    items: normalizedItems,
    total,
    paidAmount: '0.00',
    status: 'pending', // pending | partial | paid | voided
    branchId,
    createdAt: new Date().toISOString(),
    createdBy: user?.id || null,
    voidedAt: null,
    voidReason: null
  };

  invoices.set(invoice.id, invoice);

  logger.info('Invoice created', {
    invoiceNumber: invoice.invoiceNumber,
    total: invoice.total
  });

  return {
    id: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    total: invoice.total,
    status: invoice.status
  };
}

/**
 * Confirm payment (critical financial operation)
 * Must be called with Idempotency-Key
 */
async function confirmPayment(invoiceId, paymentData, user) {
  const invoice = invoices.get(invoiceId);
  if (!invoice) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
  }
  if (invoice.status === 'voided') {
    throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن سداد فاتورة ملغاة', 409);
  }
  if (invoice.status === 'paid') {
    throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة مسددة بالفعل', 409);
  }

  const amount = Money.normalize(paymentData.amount);
  if (Money.isZero(amount)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'مبلغ السداد غير صحيح', 400);
  }

  // Update invoice
  invoice.paidAmount = Money.add(invoice.paidAmount, amount);
  if (Money.equals(invoice.paidAmount, invoice.total)) {
    invoice.status = 'paid';
  } else {
    invoice.status = 'partial';
  }
  invoice.updatedAt = new Date().toISOString();

  // Post to Ledger
  await ledgerService.postEntry({
    referenceType: 'payment',
    referenceId: invoice.id,
    debitAccount: 'cash',
    creditAccount: 'revenue',
    amount,
    description: `سداد فاتورة ${invoice.invoiceNumber}`,
    branchId: invoice.branchId,
    createdBy: user?.id
  });

  // Domain event
  await eventBus.publish(DomainEvents.INVOICE_PAID, {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    amount,
    patientId: invoice.patientId,
    visitId: invoice.visitId,
    status: invoice.status
  });

  logger.info('Payment confirmed', {
    invoiceNumber: invoice.invoiceNumber,
    amount,
    status: invoice.status
  });

  return {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    paidAmount: invoice.paidAmount,
    total: invoice.total,
    status: invoice.status
  };
}

/**
 * Void an invoice (soft cancel)
 */
async function voidInvoice(invoiceId, reason, user) {
  const invoice = invoices.get(invoiceId);
  if (!invoice) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الفاتورة غير موجودة', 404);
  }
  if (invoice.status === 'voided') {
    throw new AppError(ErrorCodes.CONFLICT, 'الفاتورة ملغاة بالفعل', 409);
  }

  invoice.status = 'voided';
  invoice.voidedAt = new Date().toISOString();
  invoice.voidReason = reason || 'بدون سبب';
  invoice.voidedBy = user?.id;

  await eventBus.publish(DomainEvents.INVOICE_VOIDED, {
    invoiceId: invoice.id,
    invoiceNumber: invoice.invoiceNumber,
    reason: invoice.voidReason
  });

  logger.info('Invoice voided', { invoiceNumber: invoice.invoiceNumber });

  return invoice;
}

module.exports = {
  createInvoice,
  confirmPayment,
  voidInvoice
};
