/**
 * Blood Bank Service — Phase 8 (PostgreSQL)
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { hasPermission } = require('../../../../../packages/shared/roles');

const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];
const branchOf = (user) => user?.branchId || 1;
const can = (user, perm) => hasPermission(user?.roles || [], perm) || (user?.tempPermissions || []).includes(perm);

/** A recorded blood group in the canonical form ('O-', 'AB+'), or null when it is missing or unreadable. */
function normalizeGroup(value) {
  if (value == null) return null;
  const g = String(value).replace(/\s+/g, '').replace(/[\u2212\u2013]/g, '-').toUpperCase();
  return BLOOD_TYPES.includes(g) ? g : null;
}

// Red-cell compatibility: which unit ABO groups each patient ABO group may receive.
const ABO_RECEIVES = { O: ['O'], A: ['A', 'O'], B: ['B', 'O'], AB: ['AB', 'A', 'B', 'O'] };
const aboOf = (g) => g.slice(0, -1);
const rhNegative = (g) => g.endsWith('-');

/**
 * Red-cell compatibility of a unit for a patient (both canonical groups).
 * { abo: unit ABO may go to the patient, rh: an Rh-negative patient gets only Rh-negative units }.
 */
function compatibility(patientGroup, unitGroup) {
  return {
    abo: ABO_RECEIVES[aboOf(patientGroup)].includes(aboOf(unitGroup)),
    rh: !rhNegative(patientGroup) || rhNegative(unitGroup)
  };
}
function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'بنك الدم يحتاج قاعدة بيانات', 503);
}
const mapUnit = (r) => ({
  id: r.id, bloodType: r.blood_type, donorId: r.donor_id, collectedAt: r.collected_at,
  expiryDate: r.expiry_date, volumeMl: r.volume_ml, status: r.status, issuedTo: r.issued_to,
  issuedAt: r.issued_at, issuedBy: r.issued_by, branchId: r.branch_id, createdBy: r.created_by, createdAt: r.created_at,
  crossmatchId: r.crossmatch_id ?? null, emergencyRelease: r.emergency_release === true, overrideReason: r.override_reason ?? null
});
const mapCrossmatch = (r) => ({
  id: r.id, unitId: r.unit_id, patientId: r.patient_id, result: r.result, notes: r.notes,
  testedBy: r.tested_by, testedAt: r.tested_at, branchId: r.branch_id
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

/**
 * Record a cross-match result for a unit and a patient. The latest result for the pair is the one
 * issueUnit checks; a new test is a new row, nothing is overwritten.
 */
async function recordCrossmatch(data, user) {
  requireDb();
  const id = Number(data?.unitId); const pid = Number(data?.patientId);
  if (!id || !pid) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'معرّف الوحدة والمريض مطلوبان', 400);
  if (!['compatible', 'incompatible'].includes(data?.result)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نتيجة اختبار التوافق غير صحيحة', 400);
  }
  const notes = data.notes ? String(data.notes).trim().slice(0, 1000) || null : null;
  return withTransaction(async (client) => {
    const patient = await client.query(
      'SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true', [pid, branchOf(user)]);
    if (!patient.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    const { rows: units } = await client.query(
      'SELECT id, status FROM blood_units WHERE id = $1 AND branch_id = $2', [id, branchOf(user)]);
    if (!units[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'وحدة الدم غير موجودة', 404);
    if (!['available', 'reserved'].includes(units[0].status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'الوحدة غير متاحة لاختبار التوافق', 409);
    }
    const { rows } = await client.query(
      `INSERT INTO blood_crossmatches (unit_id, patient_id, result, notes, tested_by, branch_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, pid, data.result, notes, user?.id ?? null, branchOf(user)]);
    const cm = mapCrossmatch(rows[0]);
    await audit.record(client, { user, action: 'blood.crossmatch', entity: 'blood_unit', entityId: id,
      after: { patientId: pid, result: cm.result, crossmatchId: cm.id } });
    return cm;
  }, user);
}

async function listCrossmatches(query, user) {
  requireDb();
  const params = [branchOf(user)];
  const clauses = ['branch_id = $1'];
  if (query?.unitId) { params.push(Number(query.unitId) || 0); clauses.push(`unit_id = $${params.length}`); }
  if (query?.patientId) { params.push(Number(query.patientId) || 0); clauses.push(`patient_id = $${params.length}`); }
  const { rows } = await getPool().query(
    `SELECT * FROM blood_crossmatches WHERE ${clauses.join(' AND ')} ORDER BY tested_at DESC, id DESC LIMIT 200`, params);
  return rows.map(mapCrossmatch);
}

const refuse = (msg) => new AppError(ErrorCodes.CONFLICT, msg, 409);

/**
 * Issue a unit to a patient.
 * Normal issue: the patient's blood group is recorded, the unit is ABO and Rh compatible with it, and
 * the latest cross-match for this unit and patient is compatible.
 * Emergency release (options.emergencyRelease) needs blood:override and a reason: it skips the
 * cross-match and the Rh rule, and allows an O-negative unit to a patient whose group is unknown.
 * An ABO-incompatible unit, or a pair whose latest cross-match is incompatible, is never issued.
 */
async function issueUnit(unitId, patientId, user, options = {}) {
  requireDb();
  const id = Number(unitId); const pid = Number(patientId);
  if (!id || !pid) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'معرّف الوحدة والمريض مطلوبان', 400);
  const emergency = options.emergencyRelease === true;
  const reason = emergency ? String(options.reason || '').trim() : '';
  if (emergency) {
    if (!can(user, 'blood:override')) {
      throw new AppError(ErrorCodes.INSUFFICIENT_PERMISSION, 'الصرف الطارئ بدون توافق يحتاج صلاحية تجاوز بنك الدم', 403);
    }
    if (reason.length < 5) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اكتب سبب الصرف الطارئ', 400);
  }
  const result = await withTransaction(async (client) => {
    const patient = await client.query(
      'SELECT id, blood_type FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true',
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

    const patientGroup = normalizeGroup(patient.rows[0].blood_type);
    const unitGroup = normalizeGroup(row.blood_type);
    if (!unitGroup) throw refuse('فصيلة الوحدة غير صحيحة');
    const bypassed = [];
    if (!patientGroup) {
      if (!(emergency && unitGroup === 'O-')) {
        throw refuse('فصيلة دم المريض غير مسجلة. سجّل الفصيلة في ملف المريض قبل الصرف (الصرف الطارئ: وحدة O- فقط)');
      }
      bypassed.push('patient_group_unknown');
    } else {
      const fit = compatibility(patientGroup, unitGroup);
      if (!fit.abo) throw refuse(`فصيلة الوحدة ${unitGroup} لا تتوافق مع فصيلة المريض ${patientGroup}`);
      if (!fit.rh) {
        if (!emergency) throw refuse(`المريض ${patientGroup} سالب العامل الريزيسي ولا يُصرف له إلا وحدة سالبة (الوحدة ${unitGroup})`);
        bypassed.push('rh');
      }
    }

    const { rows: cms } = await client.query(
      `SELECT * FROM blood_crossmatches WHERE unit_id = $1 AND patient_id = $2 AND branch_id = $3
        ORDER BY tested_at DESC, id DESC LIMIT 1`, [id, pid, branchOf(user)]);
    const cm = cms[0] || null;
    if (cm && cm.result === 'incompatible') throw refuse('آخر اختبار توافق لهذه الوحدة مع المريض غير متوافق');
    if (!cm) {
      if (!emergency) throw refuse('لا يوجد اختبار توافق (Cross-match) متوافق لهذه الوحدة مع المريض');
      bypassed.push('crossmatch');
    }

    const { rows: updated } = await client.query(
      `UPDATE blood_units SET status = 'issued', issued_to = $1, issued_at = NOW(), issued_by = $2, updated_at = NOW(),
              crossmatch_id = $4, emergency_release = $5, override_reason = $6
        WHERE id = $3 RETURNING *`,
      [pid, user?.id ?? null, id, cm ? cm.id : null, emergency, emergency ? reason : null]);
    const unit = mapUnit(updated[0]);
    await audit.record(client, { user, action: 'blood.issue_unit', entity: 'blood_unit', entityId: unit.id,
      after: { patientId: pid, patientGroup, unitGroup, crossmatchId: cm ? cm.id : null } });
    if (emergency) {
      await audit.record(client, { user, action: 'blood.emergency_release', entity: 'blood_unit', entityId: unit.id,
        after: { patientId: pid, patientGroup, unitGroup, reason, bypassed } });
    }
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

module.exports = {
  addUnit, issueUnit, recordCrossmatch, listCrossmatches, getAvailableByType, getStockSummary, listUnits,
  compatibility, normalizeGroup, BLOOD_TYPES
};
