/**
 * Equipment maintenance & calibration — Phase 8.
 * Rules from the plan:
 * - Each device has a service interval; the next due date moves forward every time work is logged
 * - Maintenance logs are append-only (cost, who, what)
 * - A retired device is final
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const DUE_SOON_DAYS = 30;

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الصيانة تحتاج قاعدة بيانات', 503);
}

const dateOnly = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d);
const addDays = (days, from = new Date()) => {
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

function dueState(nextDue) {
  if (!nextDue) return null;
  const today = new Date().toISOString().slice(0, 10);
  if (dateOnly(nextDue) < today) return 'overdue';
  return dateOnly(nextDue) <= addDays(DUE_SOON_DAYS) ? 'due_soon' : 'ok';
}

const rowToEquipment = (r) => ({
  id: r.id, code: r.code, name: r.name, location: r.location, model: r.model, serialNo: r.serial_no,
  status: r.status, serviceIntervalDays: r.service_interval_days, lastServicedAt: r.last_serviced_at,
  nextDueAt: dateOnly(r.next_due_at), dueState: r.status === 'retired' ? null : dueState(r.next_due_at),
  branchId: r.branch_id
});

const rowToLog = (r) => ({
  id: r.id, equipmentId: r.equipment_id, kind: r.kind, notes: r.notes, cost: r.cost,
  performedBy: r.performed_by, performedAt: r.performed_at, nextDueAt: dateOnly(r.next_due_at)
});

async function lockEquipment(client, id, user) {
  const { rows } = await client.query(
    'SELECT * FROM equipment WHERE id = $1 AND branch_id = $2 FOR UPDATE', [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الجهاز غير موجود', 404);
  return rows[0];
}

async function createEquipment(data, user) {
  requireDb();
  const { code, name, location = null, model = null, serialNo = null, serviceIntervalDays = null } = data;
  return withTransaction(async (client) => {
    const nextDue = serviceIntervalDays ? addDays(serviceIntervalDays) : null;
    try {
      const { rows: [row] } = await client.query(
        `INSERT INTO equipment (code, name, location, model, serial_no, service_interval_days, next_due_at, branch_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [code, name, location, model, serialNo, serviceIntervalDays, nextDue, branchOf(user)]);
      await audit.record(client, {
        user, action: 'equipment.create', entity: 'equipment', entityId: row.id, after: rowToEquipment(row)
      });
      return rowToEquipment(row);
    } catch (err) {
      if (err.code === '23505') throw new AppError(ErrorCodes.CONFLICT, 'كود الجهاز موجود مسبقاً', 409);
      throw err;
    }
  }, user);
}

async function listEquipment({ status, dueWithinDays } = {}, user) {
  requireDb();
  const within = dueWithinDays ? Math.min(Math.max(parseInt(dueWithinDays, 10) || 0, 0), 730) : null;
  const { rows } = await getPool().query(
    `SELECT * FROM equipment
      WHERE branch_id = $1 AND ($2::text IS NULL OR status = $2)
        AND ($3::int IS NULL OR (status <> 'retired' AND next_due_at IS NOT NULL AND next_due_at <= CURRENT_DATE + $3::int))
      ORDER BY next_due_at NULLS LAST, name`, [branchOf(user), status || null, within]);
  return rows.map(rowToEquipment);
}

async function getEquipment(id, user) {
  requireDb();
  const { rows } = await getPool().query('SELECT * FROM equipment WHERE id = $1 AND branch_id = $2', [id, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الجهاز غير موجود', 404);
  const { rows: logs } = await getPool().query(
    'SELECT * FROM maintenance_logs WHERE equipment_id = $1 ORDER BY id DESC LIMIT 100', [id]);
  return { ...rowToEquipment(rows[0]), history: logs.map(rowToLog) };
}

/** Log work done. The next due date comes from the request, else from the device's interval. */
async function logMaintenance(equipmentId, data, user) {
  requireDb();
  const { kind, notes = null, cost = '0', nextDueAt = null } = data;
  return withTransaction(async (client) => {
    const eq = await lockEquipment(client, equipmentId, user);
    if (eq.status === 'retired') throw new AppError(ErrorCodes.CONFLICT, 'الجهاز خارج الخدمة نهائياً', 409);
    const next = nextDueAt || (eq.service_interval_days ? addDays(eq.service_interval_days) : null);
    const { rows: [log] } = await client.query(
      `INSERT INTO maintenance_logs (equipment_id, kind, notes, cost, performed_by, next_due_at, branch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
      [eq.id, kind, notes, cost, userId(user), next, branchOf(user)]);
    const { rows: [updated] } = await client.query(
      'UPDATE equipment SET last_serviced_at = $2, next_due_at = $3 WHERE id = $1 RETURNING *',
      [eq.id, log.performed_at, next]);
    await audit.record(client, {
      user, action: 'equipment.maintenance', entity: 'equipment', entityId: eq.id,
      after: { kind, cost, nextDueAt: next }
    });
    return { log: rowToLog(log), equipment: rowToEquipment(updated) };
  }, user);
}

async function setStatus(equipmentId, status, reason, user) {
  requireDb();
  return withTransaction(async (client) => {
    const eq = await lockEquipment(client, equipmentId, user);
    if (eq.status === 'retired') throw new AppError(ErrorCodes.CONFLICT, 'الجهاز خارج الخدمة نهائياً', 409);
    if (eq.status === status) throw new AppError(ErrorCodes.CONFLICT, 'الجهاز في هذه الحالة بالفعل', 409);
    const { rows: [row] } = await client.query('UPDATE equipment SET status = $2 WHERE id = $1 RETURNING *', [eq.id, status]);
    await audit.record(client, {
      user, action: 'equipment.status', entity: 'equipment', entityId: eq.id,
      before: { status: eq.status }, after: { status, reason }
    });
    await outbox.enqueue(client, DomainEvents.EQUIPMENT_STATUS_CHANGED, {
      equipmentId: eq.id, code: eq.code, name: eq.name, status
    });
    return rowToEquipment(row);
  }, user);
}

module.exports = { createEquipment, listEquipment, getEquipment, logMaintenance, setStatus };
