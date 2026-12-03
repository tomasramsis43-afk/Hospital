/**
 * Visits Service
 * Phase 1 - Opening visits from Reception
 * Rules from plan:
 * - Visit ID generated
 * - Linked to patient + doctor/specialty
 * - Triggers order.created / queue events
 * - branch_id required
 */

const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

/**
 * Next queue number for today (Cairo time), per branch and specialty.
 * The counter row is locked by the upsert, so two desks never get the same number.
 */
async function nextQueueNumber(client, branchId, specialty) {
  const { rows } = await client.query(
    `INSERT INTO queue_counters (branch_id, specialty, day, last_number)
     VALUES ($1, $2, (NOW() AT TIME ZONE 'Africa/Cairo')::date, 1)
     ON CONFLICT (branch_id, specialty, day) DO UPDATE SET last_number = queue_counters.last_number + 1
     RETURNING last_number`, [branchId, specialty]);
  return rows[0].last_number;
}

const visits = new Map();
let visitCounter = 5000;

function generateVisitId() {
  visitCounter += 1;
  return `VIS${String(visitCounter).padStart(8, '0')}`;
}

/**
 * Open a new visit for a patient
 */
async function openVisitMem(data, user) {
  const {
    patientId,
    specialty,
    doctorId = null,
    visitType = 'clinic', // clinic | emergency | followup
    notes = '',
    branchId = user?.branchId || 1
  } = data;

  if (!patientId) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب تحديد المريض', 400);
  }

  const visit = {
    id: `vis_${Date.now()}`,
    visitNumber: generateVisitId(),
    patientId,
    specialty: specialty || 'عام',
    doctorId,
    visitType,
    status: 'open',          // open | in_progress | completed | cancelled
    queueStatus: 'waiting',  // waiting | called | in_service | done
    notes,
    branchId,
    openedAt: new Date().toISOString(),
    openedBy: user?.id || null,
    closedAt: null
  };

  visits.set(visit.id, visit);

  // Domain events
  await eventBus.publish(DomainEvents.VISIT_OPENED, {
    visitId: visit.id,
    visitNumber: visit.visitNumber,
    patientId,
    specialty,
    branchId
  });

  logger.info('Visit opened', {
    visitNumber: visit.visitNumber,
    patientId,
    specialty
  });

  return {
    id: visit.id,
    visitNumber: visit.visitNumber,
    patientId,
    specialty,
    status: visit.status,
    queueStatus: visit.queueStatus,
    openedAt: visit.openedAt
  };
}

/**
 * Get visit by ID
 */
async function getVisitByIdMem(id) {
  const visit = visits.get(id);
  if (!visit) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  }
  return visit;
}

/**
 * List open visits (for queue display)
 */
async function listOpenVisitsMem({ branchId, specialty, limit = 50 }) {
  let results = Array.from(visits.values())
    .filter(v => v.status === 'open');

  if (branchId) results = results.filter(v => v.branchId === branchId);
  if (specialty) results = results.filter(v => v.specialty === specialty);

  return results
    .sort((a, b) => new Date(a.openedAt) - new Date(b.openedAt))
    .slice(0, limit);
}

/**
 * Call next patient in queue
 */
async function callNextMem(specialty, user) {
  const waiting = Array.from(visits.values())
    .filter(v => v.status === 'open' && v.queueStatus === 'waiting' && v.specialty === specialty)
    .sort((a, b) => new Date(a.openedAt) - new Date(b.openedAt));

  if (waiting.length === 0) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'لا يوجد مرضى في الانتظار', 404);
  }

  const next = waiting[0];
  next.queueStatus = 'called';
  next.calledAt = new Date().toISOString();

  await eventBus.publish(DomainEvents.QUEUE_CALLED, {
    visitId: next.id,
    visitNumber: next.visitNumber,
    specialty,
    patientId: next.patientId
  });

  logger.info('Patient called', { visitNumber: next.visitNumber, specialty });

  return next;
}

// ---------------- PostgreSQL implementation ----------------

function rowToVisit(r) {
  return {
    id: r.id, visitNumber: r.visit_number, patientId: r.patient_id, specialty: r.specialty,
    doctorId: r.doctor_id, visitType: r.visit_type, status: r.status, queueStatus: r.queue_status,
    notes: r.notes, branchId: r.branch_id, openedAt: r.opened_at, openedBy: r.opened_by,
    closedAt: r.closed_at, calledAt: r.called_at, queueNumber: r.queue_number,
    patientName: r.patient_name, patientMrn: r.patient_mrn
  };
}

async function openVisitDb(data, user) {
  const { patientId, specialty, doctorId = null, visitType = 'clinic', notes = '',
    branchId = user?.branchId || 1 } = data;
  const pid = parseInt(patientId, 10);
  if (!Number.isInteger(pid)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب تحديد المريض', 400);
  }
  if (!['clinic', 'emergency', 'followup'].includes(visitType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الزيارة غير صحيح', 400);
  }
  const pool = getPool();
  const pat = await pool.query('SELECT id FROM patients WHERE id = $1 AND is_active = true', [pid]);
  if (!pat.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);

  const v = await withTransaction(async (client) => {
    const spec = specialty || 'عام';
    const queueNumber = await nextQueueNumber(client, branchId, spec);
    const billingRequired = (user?.roles || []).some((role) => ['reception', 'reception_supervisor'].includes(role));
    const res = await client.query(
      `INSERT INTO visits
        (visit_number, patient_id, specialty, doctor_id, visit_type, notes, branch_id, opened_by,
         queue_number, queue_status, billing_required)
       VALUES ('VIS' || lpad(nextval('visit_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [pid, spec, doctorId, visitType, notes, branchId, Number.isInteger(user?.id) ? user.id : null,
        queueNumber, billingRequired ? 'awaiting_payment' : 'waiting', billingRequired]
    );
    const created = rowToVisit(res.rows[0]);
    await audit.record(client, { user, action: 'visit.open', entity: 'visit', entityId: created.id, after: { patientId: pid, specialty: created.specialty } });
    await outbox.enqueue(client, DomainEvents.VISIT_OPENED, {
      visitId: created.id, visitNumber: created.visitNumber, patientId: pid, specialty: created.specialty, branchId
    });
    return created;
  });
  outbox.notify();
  logger.info('Visit opened', { visitNumber: v.visitNumber, patientId: pid, specialty: v.specialty });
  return { id: v.id, visitNumber: v.visitNumber, patientId: pid, specialty: v.specialty,
    status: v.status, queueStatus: v.queueStatus, queueNumber: v.queueNumber, openedAt: v.openedAt };
}

async function getVisitByIdDb(id) {
  const n = parseInt(id, 10);
  if (!Number.isInteger(n) || String(n) !== String(id)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  }
  const res = await getPool().query('SELECT * FROM visits WHERE id = $1', [n]);
  if (!res.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  return rowToVisit(res.rows[0]);
}

async function listOpenVisitsDb({ branchId, specialty, limit = 50 }) {
  const where = ["v.status = 'open'"];
  const params = [];
  if (branchId) { params.push(branchId); where.push(`v.branch_id = $${params.length}`); }
  if (specialty) { params.push(specialty); where.push(`v.specialty = $${params.length}`); }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  const res = await getPool().query(
    `SELECT v.*, p.full_name AS patient_name, p.mrn AS patient_mrn
     FROM visits v JOIN patients p ON p.id = v.patient_id
     WHERE ${where.join(' AND ')} AND v.queue_status IN ('waiting','called','in_service') ORDER BY v.opened_at ASC LIMIT $${params.length}`, params);
  return res.rows.map(rowToVisit);
}

async function callNextDb(specialty, user) {
  const next = await withTransaction(async (client) => {
    const params = [specialty];
    let branchClause = '';
    if (user?.branchId) { params.push(user.branchId); branchClause = 'AND branch_id = $2'; }
    const res = await client.query(
      `UPDATE visits SET queue_status = 'called', called_at = NOW()
       WHERE id = (
         SELECT id FROM visits
         WHERE status = 'open' AND queue_status = 'waiting' AND specialty = $1 ${branchClause}
         ORDER BY opened_at ASC LIMIT 1 FOR UPDATE SKIP LOCKED
       ) RETURNING *`, params);
    const row = res.rows[0];
    if (row) {
      await audit.record(client, { user, action: 'queue.call', entity: 'visit', entityId: row.id, after: { specialty } });
      await outbox.enqueue(client, DomainEvents.QUEUE_CALLED, {
        visitId: row.id, visitNumber: row.visit_number, specialty, patientId: row.patient_id
      });
    }
    return row;
  });
  if (!next) throw new AppError(ErrorCodes.NOT_FOUND, 'لا يوجد مرضى في الانتظار', 404);
  outbox.notify();
  const v = rowToVisit(next);
  logger.info('Patient called', { visitNumber: v.visitNumber, specialty });
  return v;
}

// ---------------- Public API ----------------

const openVisit = (data, user) => isDatabaseMock() ? openVisitMem(data, user) : openVisitDb(data, user);
async function getVisitById(id, user) {
  if (isDatabaseMock()) return getVisitByIdMem(id);
  const visit = await getVisitByIdDb(id);
  await audit.recordAccess(user, [visit.patientId], 'visit.view');
  return visit;
}

async function listOpenVisits(query, user) {
  if (isDatabaseMock()) return listOpenVisitsMem(query);
  const visits = await listOpenVisitsDb(query);
  if (user) await audit.recordAccess(user, [...new Set(visits.map((v) => v.patientId))], 'queue.view');
  return visits;
}
const callNext = (specialty, user) => isDatabaseMock() ? callNextMem(specialty, user) : callNextDb(specialty, user);

module.exports = {
  nextQueueNumber,
  openVisit,
  getVisitById,
  listOpenVisits,
  callNext
};
