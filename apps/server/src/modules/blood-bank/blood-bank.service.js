/**
 * Blood Bank Service — Phase 8, persisted.
 * Rules:
 * - A unit moves available -> reserved -> issued, or to discarded; each step is an append-only event
 * - Expired units are never reserved or issued
 * - ABO/Rh compatibility is enforced here; an incompatible unit is always refused.
 *   The laboratory's own crossmatch remains the final authority, so when the recipient's type is not
 *   on file (or platelets are not ABO-identical) the caller must state that it was confirmed.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

const BLOOD_TYPES = ['A+', 'A-', 'B+', 'B-', 'AB+', 'AB-', 'O+', 'O-'];

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const dateOnly = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);
const todayStr = () => new Date().toISOString().slice(0, 10);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'بنك الدم يحتاج قاعدة بيانات', 503);
}

const rowToUnit = (r) => ({
  id: r.id, unitCode: r.unit_code, bloodType: r.blood_type, component: r.component, donorRef: r.donor_ref,
  collectedAt: r.collected_at, expiryDate: dateOnly(r.expiry_date), volumeMl: r.volume_ml,
  status: r.status, expired: dateOnly(r.expiry_date) < todayStr() && ['available', 'reserved'].includes(r.status),
  reservedFor: r.reserved_for, issuedTo: r.issued_to, issuedAt: r.issued_at, issuedBy: r.issued_by,
  discardReason: r.discard_reason, branchId: r.branch_id
});

const rowToEvent = (r) => ({
  id: r.id, unitId: r.unit_id, event: r.event, patientId: r.patient_id, actorId: r.actor_id,
  note: r.note, createdAt: r.created_at
});

const abo = (t) => t.slice(0, -1);
const rh = (t) => t.slice(-1);

const RBC_TO = { O: ['O', 'A', 'B', 'AB'], A: ['A', 'AB'], B: ['B', 'AB'], AB: ['AB'] };
const PLASMA_TO = { AB: ['AB', 'A', 'B', 'O'], A: ['A', 'O'], B: ['B', 'O'], O: ['O'] };

/**
 * ok: may be issued. needsConfirmation: may be issued only when the caller confirms the lab check.
 * Neither: incompatible, never issued.
 */
function checkCompatibility(unit, recipientType) {
  if (!recipientType) {
    return { ok: false, needsConfirmation: true, reason: 'فصيلة المريض غير مسجلة' };
  }
  const donor = unit.blood_type;
  if (unit.component === 'platelets') {
    return abo(donor) === abo(recipientType)
      ? { ok: true }
      : { ok: false, needsConfirmation: true, reason: 'الصفائح غير مطابقة لفصيلة ABO' };
  }
  if (unit.component === 'plasma') {
    return PLASMA_TO[abo(donor)].includes(abo(recipientType))
      ? { ok: true }
      : { ok: false, needsConfirmation: false, reason: 'البلازما غير متوافقة مع فصيلة المريض' };
  }
  // whole blood and red cells
  if (!RBC_TO[abo(donor)].includes(abo(recipientType))) {
    return { ok: false, needsConfirmation: false, reason: 'الفصيلة غير متوافقة (ABO)' };
  }
  if (rh(donor) === '+' && rh(recipientType) === '-') {
    return { ok: false, needsConfirmation: false, reason: 'وحدة Rh موجب لمريض Rh سالب' };
  }
  return { ok: true };
}

async function lockUnit(client, id, user) {
  const { rows } = await client.query(
    'SELECT * FROM blood_units WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'وحدة الدم غير موجودة', 404);
  return rows[0];
}

async function loadPatient(client, patientId, user) {
  const { rows } = await client.query(
    'SELECT id, blood_type, branch_id FROM patients WHERE id = $1 AND is_active = true', [patientId]);
  if (!rows[0] || rows[0].branch_id !== branchOf(user)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }
  return rows[0];
}

function assertUsable(unit) {
  if (dateOnly(unit.expiry_date) < todayStr()) {
    throw new AppError(ErrorCodes.CONFLICT, 'الوحدة منتهية الصلاحية', 409);
  }
}

function assertCompatible(unit, patient, confirmed) {
  const check = checkCompatibility(unit, patient.blood_type);
  if (check.ok) return null;
  if (check.needsConfirmation && confirmed) return check.reason;
  throw new AppError(ErrorCodes.CONFLICT, check.reason, 409, {
    needsConfirmation: Boolean(check.needsConfirmation)
  });
}

const logEvent = (client, unit, event, user, patientId = null, note = null) => client.query(
  `INSERT INTO blood_events (unit_id, event, patient_id, actor_id, note, branch_id) VALUES ($1,$2,$3,$4,$5,$6)`,
  [unit.id, event, patientId, userId(user), note, branchOf(user)]);

async function addUnit(data, user) {
  requireDb();
  const { unitCode, bloodType, component = 'prbc', donorRef = null, collectedAt = null, expiryDate, volumeMl = 450 } = data;
  if (!BLOOD_TYPES.includes(bloodType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'فصيلة دم غير صحيحة', 400, { fields: ['bloodType'] });
  }
  if (expiryDate < todayStr()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن استلام وحدة منتهية الصلاحية', 400, { fields: ['expiryDate'] });
  }
  return withTransaction(async (client) => {
    try {
      const { rows: [row] } = await client.query(
        `INSERT INTO blood_units (unit_code, blood_type, component, donor_ref, collected_at, expiry_date, volume_ml, created_by, branch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [unitCode, bloodType, component, donorRef, collectedAt, expiryDate, volumeMl, userId(user), branchOf(user)]);
      await logEvent(client, row, 'received', user);
      await audit.record(client, {
        user, action: 'bloodbank.receive', entity: 'blood_unit', entityId: row.id,
        after: { unitCode, bloodType, component, expiryDate }
      });
      return rowToUnit(row);
    } catch (err) {
      if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'كود الوحدة موجود مسبقاً', 409);
      throw err;
    }
  }, user);
}

async function listUnits({ status, bloodType, component } = {}, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT * FROM blood_units
      WHERE branch_id = $1 AND ($2::text IS NULL OR status = $2)
        AND ($3::text IS NULL OR blood_type = $3) AND ($4::text IS NULL OR component = $4)
      ORDER BY expiry_date, id LIMIT 500`,
    [branchOf(user), status || null, bloodType || null, component || null]);
  return rows.map(rowToUnit);
}

async function getUnit(id, user) {
  requireDb();
  const { rows } = await getPool().query('SELECT * FROM blood_units WHERE id = $1 AND branch_id = $2', [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'وحدة الدم غير موجودة', 404);
  const { rows: events } = await getPool().query('SELECT * FROM blood_events WHERE unit_id = $1 ORDER BY id', [id]);
  return { ...rowToUnit(rows[0]), events: events.map(rowToEvent) };
}

/** Usable stock per blood type and component: available, unexpired units only. */
async function getStockSummary(user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT blood_type, component,
            COUNT(*) FILTER (WHERE status = 'available' AND expiry_date >= CURRENT_DATE)::int AS available,
            COUNT(*) FILTER (WHERE status = 'reserved' AND expiry_date >= CURRENT_DATE)::int AS reserved,
            COUNT(*) FILTER (WHERE status IN ('available', 'reserved') AND expiry_date < CURRENT_DATE)::int AS expired
       FROM blood_units WHERE branch_id = $1 GROUP BY blood_type, component`, [branchOf(user)]);
  const summary = {};
  for (const t of BLOOD_TYPES) summary[t] = { available: 0, reserved: 0, expired: 0 };
  for (const r of rows) {
    summary[r.blood_type].available += r.available;
    summary[r.blood_type].reserved += r.reserved;
    summary[r.blood_type].expired += r.expired;
  }
  return summary;
}

async function reserveUnit(unitId, data, user) {
  requireDb();
  const { patientId, crossmatchConfirmed = false } = data;
  return withTransaction(async (client) => {
    const unit = await lockUnit(client, unitId, user);
    if (unit.status !== 'available') throw new AppError(ErrorCodes.CONFLICT, 'الوحدة غير متاحة', 409, { status: unit.status });
    assertUsable(unit);
    const patient = await loadPatient(client, patientId, user);
    const note = assertCompatible(unit, patient, crossmatchConfirmed);
    const { rows: [row] } = await client.query(
      "UPDATE blood_units SET status = 'reserved', reserved_for = $2 WHERE id = $1 RETURNING *", [unit.id, patientId]);
    await logEvent(client, row, 'reserved', user, patientId, note);
    await audit.record(client, {
      user, action: 'bloodbank.reserve', entity: 'blood_unit', entityId: unit.id, after: { patientId, note }
    });
    return rowToUnit(row);
  }, user);
}

async function releaseUnit(unitId, user) {
  requireDb();
  return withTransaction(async (client) => {
    const unit = await lockUnit(client, unitId, user);
    if (unit.status !== 'reserved') throw new AppError(ErrorCodes.CONFLICT, 'الوحدة غير محجوزة', 409);
    const { rows: [row] } = await client.query(
      "UPDATE blood_units SET status = 'available', reserved_for = NULL WHERE id = $1 RETURNING *", [unit.id]);
    await logEvent(client, row, 'released', user, unit.reserved_for);
    await audit.record(client, {
      user, action: 'bloodbank.release', entity: 'blood_unit', entityId: unit.id, before: { reservedFor: unit.reserved_for }
    });
    return rowToUnit(row);
  }, user);
}

async function issueUnit(unitId, data, user) {
  requireDb();
  const { patientId, crossmatchConfirmed = false } = data;
  return withTransaction(async (client) => {
    const unit = await lockUnit(client, unitId, user);
    const reservedForThisPatient = unit.status === 'reserved' && unit.reserved_for === patientId;
    if (unit.status !== 'available' && !reservedForThisPatient) {
      throw new AppError(ErrorCodes.CONFLICT, 'الوحدة غير متاحة', 409, { status: unit.status });
    }
    assertUsable(unit);
    const patient = await loadPatient(client, patientId, user);
    const note = assertCompatible(unit, patient, crossmatchConfirmed);
    const { rows: [row] } = await client.query(
      `UPDATE blood_units SET status = 'issued', issued_to = $2, issued_at = NOW(), issued_by = $3
        WHERE id = $1 RETURNING *`, [unit.id, patientId, userId(user)]);
    await logEvent(client, row, 'issued', user, patientId, note);
    await audit.record(client, {
      user, action: 'bloodbank.issue', entity: 'blood_unit', entityId: unit.id,
      after: { patientId, unitCode: unit.unit_code, bloodType: unit.blood_type, note }
    });
    await outbox.enqueue(client, DomainEvents.BLOOD_UNIT_ISSUED, {
      unitId: unit.id, unitCode: unit.unit_code, bloodType: unit.blood_type, patientId
    });
    return rowToUnit(row);
  }, user);
}

async function discardUnit(unitId, reason, user) {
  requireDb();
  return withTransaction(async (client) => {
    const unit = await lockUnit(client, unitId, user);
    if (!['available', 'reserved'].includes(unit.status)) {
      throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن إتلاف وحدة صُرفت أو أُتلفت', 409, { status: unit.status });
    }
    const { rows: [row] } = await client.query(
      "UPDATE blood_units SET status = 'discarded', discard_reason = $2, reserved_for = NULL WHERE id = $1 RETURNING *",
      [unit.id, reason]);
    await logEvent(client, row, 'discarded', user, unit.reserved_for, reason);
    await audit.record(client, {
      user, action: 'bloodbank.discard', entity: 'blood_unit', entityId: unit.id, after: { reason }
    });
    return rowToUnit(row);
  }, user);
}

module.exports = {
  addUnit, listUnits, getUnit, getStockSummary, reserveUnit, releaseUnit, issueUnit, discardUnit,
  checkCompatibility, BLOOD_TYPES
};
