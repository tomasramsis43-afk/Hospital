/**
 * Lab Service — Phase 4, persisted.
 * Rules from the plan:
 * - No sample before the order is paid
 * - Results are LOINC-ready, critical flags are surfaced
 * - Entering a final result completes the order
 * - Results are never deleted; corrections create a new version
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المعمل يحتاج قاعدة بيانات', 503);
}

const rowToSample = (r) => ({
  id: r.id, orderId: r.order_id, patientId: r.patient_id, visitId: r.visit_id,
  sampleType: r.sample_type, barcode: r.barcode, status: r.status,
  receivedBy: r.received_by, receivedAt: r.received_at,
  patientName: r.patient_name, mrn: r.mrn, visitNumber: r.visit_number,
  orderStatus: r.order_status, priority: r.priority, items: r.items
});

const rowToResult = (r) => ({
  id: r.id, orderId: r.order_id, sampleId: r.sample_id, patientId: r.patient_id,
  visitId: r.visit_id, version: r.version, tests: r.tests || [], critical: r.critical,
  status: r.status, enteredBy: r.entered_by, enteredByName: r.entered_by_name || null,
  enteredAt: r.entered_at, verifiedBy: r.verified_by, verifiedByName: r.verified_by_name || null, verifiedAt: r.verified_at,
  barcode: r.barcode || null, correctionReason: r.correction_reason || null,
  patientName: r.patient_name, mrn: r.mrn
});

const catalog = require('./catalog.service');
const ops = require('./ops.service');

async function loadOrder(client, orderId, user, forUpdate = false) {
  const { rows } = await client.query(
    `SELECT * FROM clinical_orders WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [orderId]);
  const order = rows[0];
  if (!order || order.branch_id !== branchOf(user)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود', 404);
  }
  if (order.order_type !== 'lab') {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'هذا الطلب ليس طلب معمل', 400);
  }
  return order;
}

/**
 * Receive a sample. Payment must have happened first.
 */
async function receiveSample(data, user) {
  requireDb();
  const { orderId, sampleType = 'blood', barcode = null } = data;
  if (!orderId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'رقم الطلب مطلوب', 400);

  const sample = await withTransaction(async (client) => {
    const order = await loadOrder(client, orderId, user, true);
    if (!['paid', 'in_progress'].includes(order.status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن استلام عينة قبل سداد الطلب', 409, {
        orderStatus: order.status
      });
    }
    const existing = await client.query(
      "SELECT id FROM lab_samples WHERE order_id = $1 AND status <> 'rejected'", [orderId]);
    if (existing.rows[0]) {
      throw new AppError(ErrorCodes.CONFLICT, 'تم استلام عينة لهذا الطلب بالفعل', 409, {
        sampleId: existing.rows[0].id
      });
    }
    const code = barcode || `LAB${Date.now().toString().slice(-9)}${Math.floor(Math.random() * 90 + 10)}`;
    const { rows } = await client.query(
      `INSERT INTO lab_samples (order_id, patient_id, visit_id, sample_type, barcode, received_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [order.id, order.patient_id, order.visit_id, sampleType, code, userId(user), order.branch_id]);
    if (order.status === 'paid') {
      await client.query("UPDATE clinical_orders SET status = 'in_progress' WHERE id = $1", [order.id]);
    }
    await audit.record(client, {
      user, action: 'lab.sample.receive', entity: 'lab_sample', entityId: rows[0].id,
      after: { orderId, barcode: code, sampleType }
    });
    await outbox.enqueue(client, DomainEvents.LAB_SAMPLE_RECEIVED, {
      sampleId: rows[0].id, orderId, patientId: order.patient_id, barcode: code
    });
    return rowToSample(rows[0]);
  }, user);
  outbox.notify();
  logger.info('Lab sample received', { sampleId: sample.id, barcode: sample.barcode });
  return sample;
}

const cleanTests = (tests) => tests.map((t) => ({
  code: t.code || null,
  name: t.name,
  value: t.value,
  unit: t.unit || null,
  referenceRange: t.referenceRange || null,
  flag: ['normal', 'low', 'high', 'abnormal', 'critical'].includes(t.flag) ? t.flag : 'normal'
}));

// Flags and reference ranges for values not saved yet, so the screen colours them while typing.
async function previewFlags(data, user) {
  requireDb();
  const order = await loadOrder(getPool(), data.orderId, user);
  return catalog.applyCatalog(getPool(), cleanTests(data.tests), order.patient_id);
}

/**
 * A correction never overwrites: it adds a version that needs verifying again.
 */
async function correctResult(resultId, data, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const { rows: [old] } = await client.query(
      'SELECT * FROM lab_results WHERE id = $1 AND branch_id = $2', [resultId, branchOf(user)]);
    if (!old) throw new AppError(ErrorCodes.NOT_FOUND, 'النتيجة غير موجودة', 404);
    await loadOrder(client, old.order_id, user, true);
    const { rows: [latest] } = await client.query(
      'SELECT id FROM lab_results WHERE order_id = $1 ORDER BY version DESC LIMIT 1', [old.order_id]);
    if (latest.id !== old.id) throw new AppError(ErrorCodes.CONFLICT, 'توجد نسخة أحدث من هذه النتيجة', 409);
    const tests = await catalog.applyCatalog(client, cleanTests(data.tests), old.patient_id);
    const critical = tests.some((t) => t.flag === 'critical');
    const { rows: [row] } = await client.query(
      `INSERT INTO lab_results (order_id, sample_id, patient_id, visit_id, version, tests, critical,
         status, entered_by, branch_id, correction_reason)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,'final',$8,$9,$10) RETURNING *`,
      [old.order_id, old.sample_id, old.patient_id, old.visit_id, old.version + 1,
        JSON.stringify(tests), critical, userId(user), old.branch_id, data.reason]);
    await client.query("UPDATE lab_results SET status = 'corrected' WHERE id = $1", [old.id]);
    await audit.record(client, {
      user, action: 'lab.result.correct', entity: 'lab_result', entityId: row.id,
      before: { resultId: old.id, version: old.version, tests: old.tests },
      after: { version: row.version, reason: data.reason, tests }
    });
    await outbox.enqueue(client, DomainEvents.LAB_RESULT_READY, {
      resultId: row.id, orderId: old.order_id, patientId: old.patient_id, visitId: old.visit_id, hasCritical: critical
    });
    return rowToResult(row);
  }, user);
  outbox.notify();
  return result;
}

/**
 * Enter a final result. Requires a received sample, and completes the order.
 */
async function enterResult(data, user) {
  requireDb();
  const { orderId, tests = [] } = data;
  if (!orderId || !Array.isArray(tests) || tests.length === 0) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بيانات النتيجة غير مكتملة', 400, {
      fields: ['orderId', 'tests']
    });
  }
  let clean = cleanTests(tests);

  const result = await withTransaction(async (client) => {
    const order = await loadOrder(client, orderId, user, true);
    if (!['in_progress', 'paid'].includes(order.status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إدخال نتيجة لطلب غير جارٍ', 409, {
        orderStatus: order.status
      });
    }
    const sample = await client.query(
      `SELECT id FROM lab_samples WHERE order_id = $1 AND status IN ('received','processing')`,
      [orderId]);
    if (!sample.rows[0]) {
      throw new AppError(ErrorCodes.CONFLICT, 'استلم العينة أولاً قبل إدخال النتيجة', 409);
    }
    clean = await catalog.applyCatalog(client, clean, order.patient_id);
    const critical = clean.some((t) => t.flag === 'critical');
    const version = await client.query(
      'SELECT COALESCE(MAX(version), 0) + 1 AS next FROM lab_results WHERE order_id = $1', [orderId]);
    const { rows } = await client.query(
      `INSERT INTO lab_results (order_id, sample_id, patient_id, visit_id, version, tests, critical,
         status, entered_by, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,'final',$8,$9) RETURNING *`,
      [orderId, sample.rows[0].id, order.patient_id, order.visit_id, version.rows[0].next,
        JSON.stringify(clean), critical, userId(user), order.branch_id]);
    await client.query("UPDATE clinical_orders SET status = 'completed' WHERE id = $1", [order.id]);
    await client.query("UPDATE lab_samples SET status = 'completed' WHERE id = $1", [sample.rows[0].id]);
    await audit.record(client, {
      user, action: 'lab.result.enter', entity: 'lab_result', entityId: rows[0].id,
      after: { orderId, version: version.rows[0].next, critical, tests: clean }
    });
    await outbox.enqueue(client, DomainEvents.LAB_RESULT_READY, {
      resultId: rows[0].id, orderId, patientId: order.patient_id, visitId: order.visit_id, hasCritical: critical
    });
    const used = await ops.consumeForResult(client, {
      resultId: rows[0].id, version: version.rows[0].next, tests: clean, branchId: order.branch_id, user
    });
    return { ...rowToResult({ ...rows[0], entered_by_name: user?.fullName || user?.username }), consumableShortages: used.shortages, _low: used.low };
  }, user);
  ops.publishLow(result._low);
  delete result._low;
  outbox.notify();
  logger.info('Lab result entered', { resultId: result.id, orderId, critical: result.critical });
  return result;
}

/**
 * Senior lab staff verify a final result. The one who entered it does not verify it (a second pair of eyes).
 */
async function verifyResult(resultId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `UPDATE lab_results SET status = 'verified', verified_by = $2, verified_at = NOW()
      WHERE id = $1 AND branch_id = $3 AND status = 'final' AND entered_by IS DISTINCT FROM $2 RETURNING *`,
    [resultId, userId(user), branchOf(user)]);
  if (!rows[0]) {
    const { rows: [mine] } = await getPool().query(
      "SELECT 1 FROM lab_results WHERE id = $1 AND branch_id = $3 AND status = 'final' AND entered_by = $2",
      [resultId, userId(user), branchOf(user)]);
    if (mine) throw new AppError(ErrorCodes.FORBIDDEN, 'لا تعتمد نتيجة أدخلتها بنفسك؛ يعتمدها زميل آخر', 403);
    throw new AppError(ErrorCodes.NOT_FOUND, 'النتيجة غير موجودة أو تم اعتمادها', 404);
  }
  await audit.record(getPool(), {
    user, action: 'lab.result.verify', entity: 'lab_result', entityId: resultId,
    before: { status: 'final' }, after: { status: 'verified' }
  });
  return rowToResult(rows[0]);
}

async function getPatientResults(patientId, limit = 20, user) {
  requireDb();
  if (user) await require('../emr/emr.service').ensureResultAccess(getPool(), Number(patientId), user, 'lab:result');
  const { rows } = await getPool().query(
    `SELECT r.*, u.full_name AS entered_by_name, uv.full_name AS verified_by_name, s.barcode
       FROM lab_results r
       LEFT JOIN users u ON u.id = r.entered_by
       LEFT JOIN users uv ON uv.id = r.verified_by
       LEFT JOIN lab_samples s ON s.id = r.sample_id
      WHERE r.patient_id = $1 AND r.branch_id = $3
      ORDER BY r.entered_at DESC LIMIT $2`,
    [patientId, Math.min(Number(limit) || 20, 100), branchOf(user)]);
  if (user) await audit.recordAccess(user, [patientId], 'lab.result.view');
  return rows.map(rowToResult);
}

async function getPendingSamples(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT s.*, p.full_name AS patient_name, p.mrn, v.visit_number, o.status AS order_status,
            o.priority, o.items
       FROM lab_samples s
       JOIN patients p ON p.id = s.patient_id
       JOIN visits v ON v.id = s.visit_id
       JOIN clinical_orders o ON o.id = s.order_id
      WHERE s.branch_id = $1 AND s.status IN ('received','processing')
      ORDER BY s.received_at`, [branchOf(user)]);
  return rows.map(rowToSample);
}

async function getResult(resultId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT r.*, u.full_name AS entered_by_name, p.full_name AS patient_name, p.mrn
       FROM lab_results r
       JOIN patients p ON p.id = r.patient_id
       LEFT JOIN users u ON u.id = r.entered_by
      WHERE r.id = $1 AND r.branch_id = $2`, [resultId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'النتيجة غير موجودة', 404);
  await require('../emr/emr.service').ensureResultAccess(getPool(), rows[0].patient_id, user, 'lab:result');
  await audit.recordAccess(user, [rows[0].patient_id], 'lab.result.view');
  return rowToResult(rows[0]);
}

module.exports = {
  receiveSample,
  enterResult,
  previewFlags,
  correctResult,
  verifyResult,
  getPatientResults,
  getPendingSamples,
  getResult
};
