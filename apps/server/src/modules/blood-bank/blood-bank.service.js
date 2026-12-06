/**
 * Blood Bank Service — Phase 8 (PostgreSQL)
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const branchOf = (user) => user?.branchId || 1;
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'بنك الدم يحتاج قاعدة بيانات', 503);
}
const mapUnit = (r) => ({
  id: r.id, bloodType: r.blood_type, donorId: r.donor_id, collectedAt: r.collected_at,
  expiryDate: r.expiry_date, volumeMl: r.volume_ml, status: r.status, issuedTo: r.issued_to,
  issuedAt: r.issued_at, issuedBy: r.issued_by, branchId: r.branch_id, createdBy: r.created_by, createdAt: r.created_at
});

async function addUnit(data, user) {
  requireDb();
  const { bloodType, donorId = null, collectedAt = null, expiryDate, volumeMl = 450 } = data;
  if (!BLOOD_TYPES.includes(bloodType)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'فصيلة دم غير صحيحة', 400);
  if (!expiryDate) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'تاريخ الصلاحية مطلوب', 400);
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `INSERT INTO blood_units (blood_type, donor_id, collected_at, expiry_date, volume_ml, status, branch_id, created_by)
       VALUES ($1, $2, COALESCE($3::timestamptz, NOW()), $4::date, $5, 'available', $6, $7) RETURNING *`,
      [bloodType, donorId, collectedAt, expiryDate, Number(volumeMl), branchOf(user), user?.id ?? null]);
    const unit = mapUnit(rows[0]);
    await audit.record(client, { user, action: 'blood.add_unit', entity: 'blood_unit', entityId: unit.id, after: { bloodType, expiryDate } });
    logger.info('Blood unit added', { id: unit.id, bloodType });
    return unit;
  }, user);
}

async function issueUnit(unitId, patientId, user) {
  requireDb();
  const id = Number(unitId); const pid = Number(patientId);
  if (!id || !pid) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'معرّف الوحدة والمريض مطلوبان', 400);
  const result = await withTransaction(async (client) => {
    const patient = await client.query(
      'SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true',
      [pid, branchOf(user)]);
    if (!patient.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    const { rows } = await client.query(`SELECT * FROM blood_units WHERE id = $1 AND branch_id = $2 FOR UPDATE`, [id, branchOf(user)]);
    const row = rows[0];
    if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'وحدة الدم غير موجودة', 404);
    if (row.status !== 'available') throw new AppError(ErrorCodes.CONFLICT, 'الوحدة غير متاحة', 409);
    if (row.expiry_date && new Date(row.expiry_date) < new Date(new Date().toDateString())) {
      await client.query(`UPDATE blood_units SET status = 'expired', updated_at = NOW() WHERE id = $1`, [id]);
      return { expired: true };
    }
    const { rows: updated } = await client.query(
      `UPDATE blood_units SET status = 'issued', issued_to = $1, issued_at = NOW(), issued_by = $2, updated_at = NOW() WHERE id = $3 RETURNING *`,
      [pid, user?.id ?? null, id]);
    const unit = mapUnit(updated[0]);
    await audit.record(client, { user, action: 'blood.issue_unit', entity: 'blood_unit', entityId: unit.id, after: { patientId: pid } });
    return unit;
  }, user);
  // Thrown after commit so the 'expired' mark is saved instead of rolled back.
  if (result.expired) throw new AppError(ErrorCodes.CONFLICT, 'الوحدة منتهية الصلاحية', 409);
  return result;
}

async function getAvailableByType(bloodType, user) {
  requireDb();
  if (bloodType && !BLOOD_TYPES.includes(bloodType)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'فصيلة دم غير صحيحة', 400);
  const params = [branchOf(user)];
  let clause = '';
  if (bloodType) { params.push(bloodType); clause = 'AND blood_type = $2'; }
  const { rows } = await getPool().query(
    `SELECT * FROM blood_units WHERE branch_id = $1 AND status = 'available' AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE) ${clause}
     ORDER BY expiry_date ASC NULLS LAST, id ASC`, params);
  return rows.map(mapUnit);
}

async function getStockSummary(user) {
  requireDb();
  const summary = {}; BLOOD_TYPES.forEach((t) => { summary[t] = 0; });
  const { rows } = await getPool().query(
    `SELECT blood_type, COUNT(*)::int AS cnt FROM blood_units
      WHERE branch_id = $1 AND status = 'available' AND (expiry_date IS NULL OR expiry_date >= CURRENT_DATE)
      GROUP BY blood_type`, [branchOf(user)]);
  for (const r of rows) summary[r.blood_type] = r.cnt;
  return summary;
}

async function listUnits(query, user) {
  requireDb();
  const params = [branchOf(user)];
  const clauses = ['branch_id = $1'];
  if (query?.status) { params.push(query.status); clauses.push(`status = $${params.length}`); }
  if (query?.bloodType) { params.push(query.bloodType); clauses.push(`blood_type = $${params.length}`); }
  const { rows } = await getPool().query(
    `SELECT * FROM blood_units WHERE ${clauses.join(' AND ')} ORDER BY created_at DESC LIMIT 200`, params);
  return rows.map(mapUnit);
}

module.exports = { addUnit, issueUnit, getAvailableByType, getStockSummary, listUnits, BLOOD_TYPES };
