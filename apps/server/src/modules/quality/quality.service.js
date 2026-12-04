/**
 * Quality & Accreditation Service — Phase 10 (PostgreSQL)
 * GAHAR / JCI readiness foundation: quality indicators with audit trail.
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const branchOf = (user) => user?.branchId || 1;
function requireDb() { if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'إدارة الجودة تحتاج قاعدة بيانات', 503); }

const mapIndicator = (r) => ({
  id: r.id, code: r.code, name: r.name, value: Number(r.value),
  period: r.period, notes: r.notes || '',
  recordedBy: r.recorded_by, recordedAt: r.recorded_at, branchId: r.branch_id
});

async function recordIndicator(data, user) {
  requireDb();
  const { code, name, value, period = 'monthly', notes = '' } = data;
  if (!code || !name) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الكود والاسم مطلوبان', 400);
  }
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO quality_indicators (code,name,value,period,notes,recorded_by,branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING *`,
      [code, name, Number(value), period, notes, user?.id ?? null]);
    const record = mapIndicator(rows[0]);
    await audit.record(client, { user, action: 'quality.record_indicator', entity: 'quality_indicator', entityId: record.id, after: { code, value: record.value, period } });
    logger.info('Quality indicator recorded', { code, value: record.value });
    return record;
  }, user);
}

async function listIndicators(code = null, user) {
  requireDb();
  const params = [branchOf(user)];
  let clause = '';
  if (code) { params.push(code); clause = 'AND code = $2'; }
  const { rows } = await getPool().query(
    `SELECT * FROM quality_indicators WHERE branch_id = $1 ${clause} ORDER BY recorded_at DESC`, params);
  return rows.map(mapIndicator);
}

async function getIndicatorSummary(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT code, COUNT(*)::int AS records, MAX(recorded_at) AS last_recorded,
            AVG(value)::numeric(14,4) AS avg_value
       FROM quality_indicators
      WHERE branch_id = $1
      GROUP BY code
      ORDER BY code`, [branchOf(user)]);
  return rows;
}

module.exports = { recordIndicator, listIndicators, getIndicatorSummary };
