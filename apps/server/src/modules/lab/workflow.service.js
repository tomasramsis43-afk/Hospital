/**
 * Lab workflow extras: panels, sample rejection, critical-result acknowledgement,
 * result history search, trend, and printable (verified-only) reports.
 * Results stay append-only; nothing here deletes or edits an entered result.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'المعمل يحتاج قاعدة بيانات', 503);
}

// ---------- Panels ----------
const rowToPanel = (r) => ({ id: r.id, name: r.name, testIds: r.test_ids, active: r.active });

async function listPanels() {
  requireDb();
  const { rows } = await getPool().query('SELECT * FROM lab_panels WHERE active ORDER BY name');
  const { rows: tests } = await getPool().query('SELECT id, name, sample_type, items, service_id FROM lab_tests WHERE active');
  return rows.map((p) => ({
    ...rowToPanel(p),
    tests: p.test_ids.map((id) => tests.find((t) => t.id === id)).filter(Boolean)
      .map((t) => ({ id: t.id, code: `T${t.id}`, name: t.name, sampleType: t.sample_type, items: t.items, serviceId: t.service_id }))
  }));
}

async function savePanel(data, user) {
  requireDb();
  const testIds = [...new Set(data.testIds)];
  return withTransaction(async (client) => {
    const { rows: found } = await client.query('SELECT id FROM lab_tests WHERE id = ANY($1) AND active', [testIds]);
    if (found.length !== testIds.length) {
      throw new AppError(ErrorCodes.VALIDATION_ERROR, 'بعض التحاليل غير موجودة في الدليل', 400, { fields: ['testIds'] });
    }
    const { rows: [r] } = await client.query(
      `INSERT INTO lab_panels (name, test_ids, active, updated_by) VALUES ($1,$2::jsonb,$3,$4)
       ON CONFLICT (name) DO UPDATE SET test_ids = $2::jsonb, active = $3, updated_by = $4, updated_at = NOW()
       RETURNING *`,
      [data.name, JSON.stringify(testIds), data.active !== false, userId(user)]);
    await audit.record(client, { user, action: 'lab.panel_save', entity: 'lab_panel', entityId: r.id, after: rowToPanel(r) });
    return rowToPanel(r);
  }, user);
}

// ---------- Sample rejection ----------
// The rejected sample stays on record; the order remains in progress so a new
// sample can be drawn and received against the same (already paid) order, with no new charge.
async function rejectSample(sampleId, reason, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [s] } = await client.query(
      'SELECT * FROM lab_samples WHERE id = $1 AND branch_id = $2 FOR UPDATE', [sampleId, branchOf(user)]);
    if (!s) throw new AppError(ErrorCodes.NOT_FOUND, 'العينة غير موجودة', 404);
    if (!['received', 'processing'].includes(s.status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن رفض عينة بعد إدخال نتيجتها أو رفضها', 409, { status: s.status });
    }
    const { rows: [r] } = await client.query(
      `UPDATE lab_samples SET status = 'rejected', reject_reason = $2, rejected_by = $3, rejected_at = NOW()
        WHERE id = $1 RETURNING *`, [sampleId, reason, userId(user)]);
    await client.query("UPDATE clinical_orders SET status = 'in_progress' WHERE id = $1 AND status = 'completed'", [s.order_id]);
    await audit.record(client, {
      user, action: 'lab.sample.reject', entity: 'lab_sample', entityId: sampleId,
      before: { status: s.status }, after: { status: 'rejected', reason }
    });
    return { id: r.id, orderId: r.order_id, barcode: r.barcode, status: r.status, rejectReason: r.reject_reason, rejectedAt: r.rejected_at, needsRedraw: true };
  }, user);
}

// ---------- Critical results ----------
const criticalItems = (tests) => (tests || []).filter((t) => t.flag === 'critical');

async function listCriticalPending(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT r.id, r.order_id, r.patient_id, r.visit_id, r.version, r.tests, r.entered_at,
            p.full_name AS patient_name, p.mrn
       FROM lab_results r
       JOIN patients p ON p.id = r.patient_id
       LEFT JOIN lab_critical_acks a ON a.result_id = r.id
      WHERE r.critical AND r.status <> 'corrected' AND r.branch_id = $1 AND a.id IS NULL
      ORDER BY r.entered_at`, [branchOf(user)]);
  return rows.map((r) => ({
    resultId: r.id, orderId: r.order_id, patientId: r.patient_id, visitId: r.visit_id, version: r.version,
    patientName: r.patient_name, mrn: r.mrn, enteredAt: r.entered_at, items: criticalItems(r.tests)
  }));
}

async function ackCritical(resultId, data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows: [res] } = await client.query(
      'SELECT id, patient_id, critical FROM lab_results WHERE id = $1 AND branch_id = $2', [resultId, branchOf(user)]);
    if (!res) throw new AppError(ErrorCodes.NOT_FOUND, 'النتيجة غير موجودة', 404);
    if (!res.critical) throw new AppError(ErrorCodes.CONFLICT, 'هذه النتيجة ليست حرجة', 409);
    const { rows } = await client.query(
      `INSERT INTO lab_critical_acks (result_id, notified_name, note, acked_by, branch_id)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT (result_id) DO NOTHING RETURNING *`,
      [resultId, data.notifiedName, data.note || null, userId(user), branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.CONFLICT, 'تم تسجيل استلام البلاغ مسبقاً', 409);
    await audit.record(client, {
      user, action: 'lab.critical.ack', entity: 'lab_result', entityId: resultId,
      after: { notifiedName: data.notifiedName, note: data.note || null }
    });
    return { resultId, notifiedName: rows[0].notified_name, note: rows[0].note, ackedAt: rows[0].acked_at };
  }, user);
}

// ---------- History search ----------
async function searchResults(q, user) {
  requireDb();
  const where = ['r.branch_id = $1'];
  const args = [branchOf(user)];
  const add = (sql, v) => { args.push(v); where.push(sql.replace('?', `$${args.length}`)); };
  if (q.patient) add('(p.full_name ILIKE ? OR p.mrn ILIKE ?)', `%${q.patient}%`);
  if (q.from) add('r.entered_at >= ?::date', q.from);
  if (q.to) add("r.entered_at < (?::date + INTERVAL '1 day')", q.to);
  if (q.barcode) add('s.barcode = ?', q.barcode);
  if (q.status) add('r.status = ?', q.status);
  const { rows } = await getPool().query(
    `SELECT r.id, r.order_id, r.patient_id, r.version, r.status, r.critical, r.entered_at, r.verified_at, r.visit_id, r.tests, r.correction_reason,
            p.full_name AS patient_name, p.mrn, s.barcode, s.received_at,
            ur.full_name AS received_by_name, ue.full_name AS entered_by_name, uv.full_name AS verified_by_name
       FROM lab_results r
       JOIN patients p ON p.id = r.patient_id
       LEFT JOIN lab_samples s ON s.id = r.sample_id
       LEFT JOIN users ur ON ur.id = s.received_by
       LEFT JOIN users ue ON ue.id = r.entered_by
       LEFT JOIN users uv ON uv.id = r.verified_by
      WHERE ${where.join(' AND ')}
      ORDER BY r.entered_at DESC LIMIT ${Math.min(Number(q.limit) || 50, 200)}`, args);
  await audit.recordAccess(user, [...new Set(rows.map((r) => r.patient_id).filter(Boolean))], 'lab.result.search');
  return rows.map((r) => ({
    id: r.id, orderId: r.order_id, patientId: r.patient_id, visitId: r.visit_id, version: r.version,
    status: r.status, critical: r.critical, tests: r.tests, correctionReason: r.correction_reason,
    patientName: r.patient_name, mrn: r.mrn, barcode: r.barcode,
    receivedBy: r.received_by_name, receivedAt: r.received_at,
    enteredBy: r.entered_by_name, enteredAt: r.entered_at,
    verifiedBy: r.verified_by_name, verifiedAt: r.verified_at
  }));
}

// ---------- Trend of one test for one patient ----------
async function trend(patientId, testName, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT r.id AS result_id, r.entered_at, t->>'value' AS value, t->>'unit' AS unit,
            t->>'referenceRange' AS reference_range, t->>'flag' AS flag
       FROM lab_results r, jsonb_array_elements(r.tests) t
      WHERE r.patient_id = $1 AND r.branch_id = $2 AND t->>'name' = $3 AND r.status <> 'corrected'
      ORDER BY r.entered_at`, [patientId, branchOf(user), testName]);
  await audit.recordAccess(user, [patientId], 'lab.result.trend');
  return rows.map((r) => ({
    resultId: r.result_id, at: r.entered_at, value: r.value,
    numeric: /^-?\d+(\.\d+)?$/.test(String(r.value).trim()) ? Number(r.value) : null,
    unit: r.unit, referenceRange: r.reference_range, flag: r.flag
  }));
}

// ---------- Printable reports: verified results only ----------
async function loadReports(where, args, user) {
  const { rows } = await getPool().query(
    `SELECT DISTINCT ON (r.order_id) r.*, p.full_name AS patient_name, p.mrn, p.gender, p.date_of_birth,
            uv.full_name AS verified_by_name, ue.full_name AS entered_by_name,
            s.barcode, s.sample_type, s.received_at
       FROM lab_results r
       JOIN patients p ON p.id = r.patient_id
       LEFT JOIN lab_samples s ON s.id = r.sample_id
       LEFT JOIN users uv ON uv.id = r.verified_by
       LEFT JOIN users ue ON ue.id = r.entered_by
      WHERE r.branch_id = $1 AND ${where}
      ORDER BY r.order_id, r.version DESC`, [branchOf(user), ...args]);
  return rows;
}

// Printing is part of the result's history, so it goes to the audit trail as well as the access log.
async function recordPrint(rows, user) {
  for (const r of rows) {
    await audit.record(getPool(), { user, action: 'lab.result.print', entity: 'lab_result', entityId: r.id, after: { version: r.version } });
  }
  await audit.recordAccess(user, [rows[0].patient_id], 'lab.result.print');
}

const toReport = (r) => ({
  resultId: r.id, orderId: r.order_id, version: r.version, barcode: r.barcode, tests: r.tests,
  verifiedBy: r.verified_by_name, verifiedAt: r.verified_at, enteredAt: r.entered_at,
  enteredBy: r.entered_by_name, sampleType: r.sample_type, receivedAt: r.received_at
});

// Latest version of one result's order; refuses anything not verified.
async function printableResult(resultId, user) {
  requireDb();
  const [seed] = await loadReports('r.id = $2', [resultId], user);
  if (!seed) throw new AppError(ErrorCodes.NOT_FOUND, 'النتيجة غير موجودة', 404);
  const [latest] = await loadReports('r.order_id = $2', [seed.order_id], user);
  if (latest.status !== 'verified') {
    throw new AppError(ErrorCodes.CONFLICT, 'النتيجة غير معتمدة ولا يمكن طباعتها كنتيجة نهائية', 409, { status: latest.status });
  }
  await recordPrint([latest], user);
  return {
    patient: { name: latest.patient_name, mrn: latest.mrn, gender: latest.gender, dateOfBirth: latest.date_of_birth },
    reports: [toReport(latest)]
  };
}

// All verified orders of a visit on one sheet; pending ones are listed, never printed as final.
async function printableVisit(visitId, user) {
  requireDb();
  const rows = await loadReports('r.visit_id = $2', [visitId], user);
  if (!rows.length) throw new AppError(ErrorCodes.NOT_FOUND, 'لا توجد نتائج لهذه الزيارة', 404);
  const verified = rows.filter((r) => r.status === 'verified');
  if (!verified.length) {
    throw new AppError(ErrorCodes.CONFLICT, 'لا توجد نتائج معتمدة لهذه الزيارة بعد', 409);
  }
  await recordPrint(verified, user);
  return {
    patient: { name: rows[0].patient_name, mrn: rows[0].mrn, gender: rows[0].gender, dateOfBirth: rows[0].date_of_birth },
    reports: verified.map(toReport),
    pendingOrderIds: rows.filter((r) => r.status !== 'verified').map((r) => r.order_id)
  };
}

// ---------- Who did what on one order ----------
async function timeline(resultId, user) {
  requireDb();
  const { rows: [seed] } = await getPool().query(
    'SELECT order_id, patient_id FROM lab_results WHERE id = $1 AND branch_id = $2', [resultId, branchOf(user)]);
  if (!seed) throw new AppError(ErrorCodes.NOT_FOUND, 'النتيجة غير موجودة', 404);
  const { rows } = await getPool().query(
    `SELECT a.action, a.created_at, a.after_data->>'reason' AS reason, u.full_name
       FROM audit_log a LEFT JOIN users u ON u.id = a.actor_id
      WHERE (a.entity = 'lab_result' AND a.entity_id IN (SELECT id::text FROM lab_results WHERE order_id = $1))
         OR (a.entity = 'lab_sample' AND a.entity_id IN (SELECT id::text FROM lab_samples WHERE order_id = $1))
      ORDER BY a.id`, [seed.order_id]);
  await audit.recordAccess(user, [seed.patient_id], 'lab.result.timeline');
  return rows.map((r) => ({ action: r.action, at: r.created_at, by: r.full_name, reason: r.reason }));
}

module.exports = {
  listPanels, savePanel, rejectSample, listCriticalPending, ackCritical,
  searchResults, trend, printableResult, printableVisit, timeline
};
