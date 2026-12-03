/**
 * Radiology Service
 * Phase 4 - Radiology
 * Rules from plan:
 * - Report writing
 * - Event: radiology.report_ready
 * - Support for PACS/DICOM later
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');

const reports = new Map();

/**
 * Create / finalize a radiology report
 */
async function createReport(data, user) {
  const {
    orderId,
    patientId,
    visitId,
    modality, // XRAY | CT | MRI | US | MAMMO
    bodyPart,
    findings = '',
    impression = '',
    recommendation = ''
  } = data;

  if (!orderId || !patientId || !modality) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات تقرير الأشعة غير مكتملة', 400);
  }

  const report = {
    id: `rad_${Date.now()}`,
    orderId,
    patientId,
    visitId,
    modality,
    bodyPart: bodyPart || null,
    findings,
    impression,
    recommendation,
    status: 'final', // preliminary | final
    reportedBy: user?.id,
    reportedAt: new Date().toISOString(),
    branchId: user?.branchId || 1
  };

  reports.set(report.id, report);

  await eventBus.publish(DomainEvents.RADIOLOGY_REPORT_READY, {
    reportId: report.id,
    orderId,
    patientId,
    visitId,
    modality
  });

  logger.info('Radiology report created', {
    reportId: report.id,
    modality,
    orderId
  });

  return report;
}

/**
 * Get reports for a patient
 */
async function getPatientReports(patientId, limit = 20) {
  return Array.from(reports.values())
    .filter(r => r.patientId === patientId)
    .sort((a, b) => new Date(b.reportedAt) - new Date(a.reportedAt))
    .slice(0, limit);
}

module.exports = {
  createReport,
  getPatientReports
};
