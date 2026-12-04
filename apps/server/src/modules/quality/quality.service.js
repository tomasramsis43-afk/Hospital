/**
 * Quality & Accreditation Service — Phase 10 (PostgreSQL)
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const branchOf = (user) => user?.branchId || 1;
function requireDb() { if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إدارة الجودة تحتاج قاعدة بيانات', 503); }
const mapIndicator = (r) => ({ id: r.id, code: r.code, name: r.name, value: Number(r.value), period: r.period, notes: r.notes || '', recordedBy: r.recorded_by, recordedAt: r.recorded_at, branchId: r.branch_id });
const mapIncident = (r) => ({ id: r.id, title: r.title, category: r.category, severity: r.severity, description: r.description || '', status: r.status, patientId: r.patient_id, reportedBy: r.reported_by, resolvedAt: r.resolved_at, resolutionNotes: r.resolution_notes || '', branchId: r.branch_id, createdAt: r.created_at, updatedAt: r.updated_at });

async function recordIndicator(data, user) {
  requireDb();
  const { code, name, value, period = 'monthly', notes = '' } = data;
  if (!code || !name) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكود والاسم مطلوبان', 400);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO quality_indicators (code,name,value,period,notes,recorded_by,branch_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [code, name, Number(value), period, notes, user?.id ?? null, branchOf(user)]);
    const record = mapIndicator(rows[0]);
    await audit.record(client, { user, action: 'quality.record_indicator', entity: 'quality_indicator', entityId: record.id, after: { code, value: record.value, period } });
    return record;
  }, user);
}
async function listIndicators(code = null, user) {
  requireDb();
  const params = [branchOf(user)]; let clause = '';
  if (code) { params.push(code); clause = 'AND code = $2'; }
  const { rows } = await getPool().query(`SELECT * FROM quality_indicators WHERE branch_id = $1 ${clause} ORDER BY recorded_at DESC`, params);
  return rows.map(mapIndicator);
}
async function getIndicatorSummary(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT code, COUNT(*)::int AS records, MAX(recorded_at) AS last_recorded, AVG(value)::numeric(14,4) AS avg_value
     FROM quality_indicators WHERE branch_id = $1 GROUP BY code ORDER BY code`, [branchOf(user)]);
  return rows;
}
async function reportIncident(data, user) {
  requireDb();
  const { title, category = 'other', severity = 'minor', description = '', patientId = null } = data;
  if (!title) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'عنوان الحادث مطلوب', 400);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO quality_incidents (title,category,severity,description,patient_id,reported_by,branch_id) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [title, category, severity, description, patientId, user?.id ?? null, branchOf(user)]);
    const incident = mapIncident(rows[0]);
    await audit.record(client, { user, action: 'quality.report_incident', entity: 'quality_incident', entityId: incident.id, after: { title, category, severity } });
    return incident;
  }, user);
}
async function listIncidents(query, user) {
  requireDb();
  const params = [branchOf(user)]; const clauses = ['branch_id = $1'];
  if (query?.status) { params.push(query.status); clauses.push(`status = $${params.length}`); }
  const { rows } = await getPool().query(`SELECT * FROM quality_incidents WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 200`, params);
  return rows.map(mapIncident);
}
async function resolveIncident(id, resolutionNotes, user) {
  requireDb();
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE quality_incidents SET status='resolved', resolution_notes=$1, resolved_at=NOW(), updated_at=NOW() WHERE id=$2 AND branch_id=$3 RETURNING *`,
      [resolutionNotes || '', Number(id), branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الحادث غير موجود', 404);
    const incident = mapIncident(rows[0]);
    await audit.record(client, { user, action: 'quality.resolve_incident', entity: 'quality_incident', entityId: incident.id, after: { status: 'resolved' } });
    return incident;
  }, user);
}
module.exports = { recordIndicator, listIndicators, getIndicatorSummary, reportIncident, listIncidents, resolveIncident };
