/**
 * Lab Service
 * Phase 4 - Laboratory
 * Rules from plan:
 * - Receive sample after payment
 * - Results with LOINC-ready codes
 * - Event: lab.result_ready
 * - Linked to order + visit + patient
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');

const samples = new Map();
const results = new Map();

/**
 * Receive a sample for an order
 */
async function receiveSample(data, user) {
  const { orderId, patientId, visitId, sampleType = 'blood', barcode = null } = data;

  if (!orderId || !patientId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'رقم الطلب والمريض مطلوبان', 400);
  }

  const sample = {
    id: `smp_${Date.now()}`,
    orderId,
    patientId,
    visitId,
    sampleType,
    barcode: barcode || `LAB${Date.now().toString().slice(-8)}`,
    status: 'received', // received | processing | completed | rejected
    receivedAt: new Date().toISOString(),
    receivedBy: user?.id,
    branchId: user?.branchId || 1
  };

  samples.set(sample.id, sample);

  await eventBus.publish(DomainEvents.LAB_SAMPLE_RECEIVED, {
    sampleId: sample.id,
    orderId,
    patientId,
    barcode: sample.barcode
  });

  logger.info('Lab sample received', { sampleId: sample.id, barcode: sample.barcode });
  return sample;
}

/**
 * Enter lab result
 */
async function enterResult(data, user) {
  const {
    orderId,
    sampleId,
    patientId,
    visitId,
    tests = [] // [{ code, name, value, unit, referenceRange, flag }]
  } = data;

  if (!orderId || !tests.length) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات النتيجة غير مكتملة', 400);
  }

  const result = {
    id: `res_${Date.now()}`,
    orderId,
    sampleId,
    patientId,
    visitId,
    tests: tests.map(t => ({
      code: t.code || null,          // LOINC ready
      name: t.name,
      value: t.value,
      unit: t.unit || null,
      referenceRange: t.referenceRange || null,
      flag: t.flag || 'normal'       // normal | low | high | critical
    })),
    status: 'final',
    enteredBy: user?.id,
    enteredAt: new Date().toISOString(),
    verifiedBy: null,
    verifiedAt: null
  };

  results.set(result.id, result);

  await eventBus.publish(DomainEvents.LAB_RESULT_READY, {
    resultId: result.id,
    orderId,
    patientId,
    visitId,
    hasCritical: result.tests.some(t => t.flag === 'critical')
  });

  logger.info('Lab result entered', {
    resultId: result.id,
    orderId,
    testsCount: tests.length
  });

  return result;
}

/**
 * Get results for a patient
 */
async function getPatientResults(patientId, limit = 20) {
  return Array.from(results.values())
    .filter(r => r.patientId === patientId)
    .sort((a, b) => new Date(b.enteredAt) - new Date(a.enteredAt))
    .slice(0, limit);
}

/**
 * Get pending samples
 */
async function getPendingSamples(branchId) {
  return Array.from(samples.values())
    .filter(s => s.status === 'received' || s.status === 'processing')
    .filter(s => !branchId || s.branchId === branchId);
}

module.exports = {
  receiveSample,
  enterResult,
  getPatientResults,
  getPendingSamples
};
