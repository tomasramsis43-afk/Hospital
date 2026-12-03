/**
 * Ledger Service
 * حسب الخطة:
 * - Append-only (لا حذف نهائي)
 * - مدين / دائن
 * - كل حركة مالية تترك أثر هنا
 */

const { Money } = require('../../core/money/Money');
const { logger } = require('../../core/logger/logger');
const { AppError, ErrorCodes } = require('../../core/errors/AppError');

const entries = []; // In-memory for foundation. Later: real table

/**
 * Create a double-entry style ledger record
 * @param {Object} data
 * @param {string} data.referenceType - invoice | payment | refund | shift
 * @param {string} data.referenceId
 * @param {string} data.debitAccount
 * @param {string} data.creditAccount
 * @param {string|number} data.amount
 * @param {string} data.description
 * @param {string} data.branchId
 * @param {string} data.createdBy
 */
async function postEntry(data) {
  const amount = Money.normalize(data.amount);
  if (Money.isZero(amount)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المبلغ يجب أن يكون أكبر من صفر', 400);
  }

  const entry = {
    id: `led_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    referenceType: data.referenceType,
    referenceId: data.referenceId,
    debitAccount: data.debitAccount,
    creditAccount: data.creditAccount,
    amount,
    description: data.description || '',
    branchId: data.branchId,
    createdBy: data.createdBy,
    createdAt: new Date().toISOString()
  };

  entries.push(entry);
  logger.info('Ledger entry posted', {
    id: entry.id,
    amount: entry.amount,
    reference: `${entry.referenceType}:${entry.referenceId}`
  });

  return entry;
}

/**
 * Get entries for a reference (invoice, payment...)
 */
async function getEntriesByReference(referenceType, referenceId) {
  return entries.filter(
    e => e.referenceType === referenceType && e.referenceId === referenceId
  );
}

module.exports = {
  postEntry,
  getEntriesByReference
};
