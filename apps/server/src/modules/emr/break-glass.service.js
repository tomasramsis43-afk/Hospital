const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const CLINICAL_ROLES = new Set(['doctor', 'medical_director', 'nurse']);
const branchOf = (user) => Number(user?.branchId || user?.branch_id || 1);
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الوصول الاستثنائي يحتاج قاعدة بيانات', 503);
}
function requireClinician(user) {
  if (!user || !(user.roles || []).some((role) => CLINICAL_ROLES.has(role))) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'الوصول الاستثنائي متاح للممارسين الصحيين المخولين فقط', 403);
  }
}
function map(r) {
  return { id: r.id, userId: r.user_id, patientId: r.patient_id, reason: r.reason,
    dataScope: r.data_scope, startedAt: r.started_at, endedAt: r.ended_at,
    reviewedAt: r.reviewed_at, reviewedBy: r.reviewed_by, reviewNote: r.review_note };
}
async function open(patientId, { reason, dataScope = 'medical_record' } = {}, user) {
  requireDb(); requireClinician(user);
  if (!reason || String(reason).trim().length < 10) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب الوصول مطلوب ويجب أن يكون واضحاً', 400);
  return withTransaction(async (client) => {
    const patient = await client.query('SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true', [patientId, branchOf(user)]);
    if (!patient.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    const { rows } = await client.query(
      `INSERT INTO break_glass_events (user_id, patient_id, branch_id, reason, data_scope)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`, [user.id, patientId, branchOf(user), String(reason).trim(), String(dataScope).slice(0, 120)]);
    await client.query(
      `INSERT INTO access_log (user_id, patient_id, context, request_id) VALUES ($1,$2,$3,$4)`,
      [user.id, patientId, `break_glass:${String(dataScope).slice(0, 80)}`, user.requestId || null]);
    await audit.record(client, { user, action: 'medical.break_glass.open', entity: 'break_glass_event', entityId: rows[0].id,
      after: { patientId, dataScope } });
    return map(rows[0]);
  }, user);
}
async function list(user, { pendingOnly = false, limit = 100 } = {}) {
  requireDb();
  return withUserContext(user, async (client) => {
    const params = [branchOf(user), Math.min(Math.max(Number(limit) || 100, 1), 300)];
    const filter = pendingOnly ? 'AND b.reviewed_at IS NULL' : '';
    const { rows } = await client.query(
      `SELECT b.*, u.full_name AS user_name, p.mrn AS patient_mrn FROM break_glass_events b
         LEFT JOIN users u ON u.id = b.user_id LEFT JOIN patients p ON p.id = b.patient_id
        WHERE b.branch_id = $1 ${filter} ORDER BY b.id DESC LIMIT $2`, params);
    return rows.map((r) => ({ ...map(r), userName: r.user_name, patientMrn: r.patient_mrn }));
  });
}
async function review(id, { note } = {}, user) {
  requireDb();
  if (!(user.roles || []).some((role) => ['super_admin', 'general_manager', 'medical_director', 'quality'].includes(role))) {
    throw new AppError(ErrorCodes.FORBIDDEN, 'ليست لديك صلاحية مراجعة الوصول الاستثنائي', 403);
  }
  return withTransaction(async (client) => {
    const current = await client.query('SELECT * FROM break_glass_events WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
    if (!current.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'حدث الوصول غير موجود', 404);
    if (current.rows[0].reviewed_at) throw new AppError(ErrorCodes.CONFLICT, 'تمت مراجعة الحدث من قبل', 409);
    const { rows } = await client.query(
      `UPDATE break_glass_events SET reviewed_at = NOW(), reviewed_by = $2, review_note = $3 WHERE id = $1 RETURNING *`,
      [id, user.id, String(note || '').trim() || null]);
    await audit.record(client, { user, action: 'medical.break_glass.review', entity: 'break_glass_event', entityId: id,
      after: { reviewedBy: user.id, note: note || null } });
    return map(rows[0]);
  }, user);
}
module.exports = { open, list, review };
