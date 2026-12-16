/**
 * Radiology Service — Phase 4, persisted.
 * Rules from the plan:
 * - Reporting after payment
 * - Draft → final → verified, with event `radiology.report_ready`
 * - PACS/DICOM can attach later through `modality` and the order items
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const MODALITIES = ['XRAY', 'CT', 'MRI', 'US', 'MAMMO'];

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الأشعة تحتاج قاعدة بيانات', 503);
}

const rowToReport = (r) => ({
  id: r.id, orderId: r.order_id, patientId: r.patient_id, visitId: r.visit_id,
  modality: r.modality, bodyPart: r.body_part, findings: r.findings,
  impression: r.impression, recommendation: r.recommendation, status: r.status,
  reportedBy: r.reported_by, reportedByName: r.reported_by_name || null,
  reportedAt: r.reported_at, verifiedBy: r.verified_by, verifiedAt: r.verified_at,
  patientName: r.patient_name, mrn: r.mrn, visitNumber: r.visit_number
});

/**
 * Write (or append a new version of) a radiology report.
 */
async function createReport(data, user) {
  requireDb();
  const { orderId, modality, bodyPart = null, findings = '', impression = '',
    recommendation = '', finalize = true } = data;
  if (!orderId || !modality) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات تقرير الأشعة غير مكتملة', 400, {
      fields: ['orderId', 'modality']
    });
  }
  if (!MODALITIES.includes(modality)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الأشعة غير معروف', 400, { fields: ['modality'] });
  }
  if (finalize && !String(impression).trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الانطباع التشخيصي مطلوب لاعتماد التقرير', 400, {
      fields: ['impression']
    });
  }

  const report = await withTransaction(async (client) => {
    const { rows: orderRows } = await client.query(
      'SELECT * FROM clinical_orders WHERE id = $1 FOR UPDATE', [orderId]);
    const order = orderRows[0];
    if (!order || order.branch_id !== branchOf(user)) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود', 404);
    }
    if (order.order_type !== 'radiology') {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'هذا الطلب ليس طلب أشعة', 400);
    }
    if (!['paid', 'in_progress'].includes(order.status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'الطلب غير جاهز لكتابة التقرير', 409, {
        orderStatus: order.status
      });
    }
    const status = finalize ? 'final' : 'draft';
    // One working draft per order: saving again (or finalising) updates it instead of adding a row each time.
    const { rows: [draft] } = await client.query(
      "SELECT id FROM radiology_reports WHERE order_id = $1 AND status = 'draft' ORDER BY id DESC LIMIT 1 FOR UPDATE", [order.id]);
    const { rows } = draft
      ? await client.query(
        `UPDATE radiology_reports SET modality = $2, body_part = $3, findings = $4, impression = $5, recommendation = $6,
                status = $7, reported_by = $8, reported_at = NOW()
          WHERE id = $1 RETURNING *`,
        [draft.id, modality, bodyPart, findings, impression, recommendation, status, userId(user)])
      : await client.query(
        `INSERT INTO radiology_reports (order_id, patient_id, visit_id, modality, body_part,
           findings, impression, recommendation, status, reported_by, branch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [order.id, order.patient_id, order.visit_id, modality, bodyPart, findings, impression,
          recommendation, status, userId(user), order.branch_id]);
    if (finalize) {
      await client.query("UPDATE clinical_orders SET status = 'completed' WHERE id = $1", [order.id]);
      await outbox.enqueue(client, DomainEvents.RADIOLOGY_REPORT_READY, {
        reportId: rows[0].id, orderId, patientId: order.patient_id, visitId: order.visit_id, modality
      });
    }
    await audit.record(client, {
      user, action: 'radiology.report.create', entity: 'radiology_report', entityId: rows[0].id,
      after: { orderId, modality, status }
    });
    return rowToReport({ ...rows[0], reported_by_name: user?.fullName || user?.username });
  }, user);
  if (finalize) outbox.notify();
  logger.info('Radiology report created', { reportId: report.id, modality, orderId });
  return report;
}

async function verifyReport(reportId, user) {
  requireDb();
  // The one who wrote the report does not verify it (a second pair of eyes).
  const { rows } = await getPool().query(
    `UPDATE radiology_reports SET status = 'verified', verified_by = $2, verified_at = NOW()
      WHERE id = $1 AND branch_id = $3 AND status = 'final' AND reported_by IS DISTINCT FROM $2 RETURNING *`,
    [reportId, userId(user), branchOf(user)]);
  if (!rows[0]) {
    const { rows: [mine] } = await getPool().query(
      "SELECT 1 FROM radiology_reports WHERE id = $1 AND branch_id = $3 AND status = 'final' AND reported_by = $2",
      [reportId, userId(user), branchOf(user)]);
    if (mine) throw new AppError(ErrorCodes.FORBIDDEN, 'لا تعتمد تقريراً كتبته بنفسك؛ يعتمده زميل آخر', 403);
    throw new AppError(ErrorCodes.NOT_FOUND, 'التقرير غير موجود أو تم اعتماده', 404);
  }
  await audit.record(getPool(), {
    user, action: 'radiology.report.verify', entity: 'radiology_report', entityId: reportId,
    before: { status: 'final' }, after: { status: 'verified' }
  });
  return rowToReport(rows[0]);
}

async function getPatientReports(patientId, limit = 20, user) {
  requireDb();
  if (user) await require('../emr/emr.service').ensureResultAccess(getPool(), Number(patientId), user, 'radiology:report');
  const { rows } = await getPool().query(
    `SELECT r.*, u.full_name AS reported_by_name
       FROM radiology_reports r LEFT JOIN users u ON u.id = r.reported_by
      WHERE r.patient_id = $1 AND r.branch_id = $3
      ORDER BY r.reported_at DESC LIMIT $2`,
    [patientId, Math.min(Number(limit) || 20, 100), branchOf(user)]);
  if (user) await audit.recordAccess(user, [patientId], 'radiology.report.view');
  return rows.map(rowToReport);
}

async function getReport(reportId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT r.*, u.full_name AS reported_by_name, p.full_name AS patient_name, p.mrn, v.visit_number
       FROM radiology_reports r
       JOIN patients p ON p.id = r.patient_id
       JOIN visits v ON v.id = r.visit_id
       LEFT JOIN users u ON u.id = r.reported_by
      WHERE r.id = $1 AND r.branch_id = $2`, [reportId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'التقرير غير موجود', 404);
  await require('../emr/emr.service').ensureResultAccess(getPool(), rows[0].patient_id, user, 'radiology:report');
  await audit.recordAccess(user, [rows[0].patient_id], 'radiology.report.view');
  return rowToReport(rows[0]);
}

module.exports = { createReport, verifyReport, getPatientReports, getReport, MODALITIES };
