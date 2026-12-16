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
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const { BUSINESS_TIME_ZONE } = require('../../core/time/businessDay');

// The queue is today's (business time zone): a visit counts from the day it joined the queue, which for an
// invoice paid later is the payment day (queued_at), otherwise the day it was opened. ER and inpatient stays
// are not queue entries and can last several days, so they stay listed while open.
const QUEUED_TODAY = (v) => `((COALESCE(${v}queued_at, ${v}opened_at) AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date
  = (NOW() AT TIME ZONE '${BUSINESS_TIME_ZONE}')::date)`;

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
    doctorId: r.doctor_id, doctorEmployeeId: r.doctor_employee_id || null, visitType: r.visit_type, status: r.status, queueStatus: r.queue_status,
    notes: r.notes, branchId: r.branch_id, openedAt: r.opened_at, openedBy: r.opened_by,
    closedAt: r.closed_at, calledAt: r.called_at, queueNumber: r.queue_number,
    patientName: r.patient_name, patientMrn: r.patient_mrn, doctorName: r.doctor_name
  };
}

async function openVisitDb(data, user) {
  const { patientId, specialty, doctorId = null, doctorEmployeeId = null, visitType = 'clinic', notes = '' } = data;
  const branchId = Number(user?.branchId) || 1;
  if (doctorId && doctorEmployeeId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا فقط', 400);
  const pid = parseInt(patientId, 10);
  if (!Number.isInteger(pid)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب تحديد المريض', 400);
  }
  if (!['clinic', 'emergency', 'followup'].includes(visitType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الزيارة غير صحيح', 400);
  }
  const pat = await withUserContext(user, (client) => client.query(
    'SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true', [pid, branchId]));
  if (!pat.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);

  const v = await withTransaction(async (client) => {
    const spec = specialty || 'عام';
    if (doctorEmployeeId) {
      const doctor = await client.query(
        `SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true`,
        [doctorEmployeeId, branchId]);
      if (!doctor.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود في الموارد البشرية أو غير مفعّل', 404);
    }
    const queueNumber = await nextQueueNumber(client, branchId, spec);
    const res = await client.query(
      `INSERT INTO visits (visit_number, patient_id, specialty, doctor_id, doctor_employee_id, visit_type, notes, branch_id, opened_by, queue_number)
       VALUES ('VIS' || lpad(nextval('visit_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [pid, spec, doctorId, doctorEmployeeId, visitType, notes, branchId, Number.isInteger(user?.id) ? user.id : null, queueNumber]
    );
    const created = rowToVisit(res.rows[0]);
    await audit.record(client, { user, action: 'visit.open', entity: 'visit', entityId: created.id, after: { patientId: pid, specialty: created.specialty, doctorId, doctorEmployeeId } });
    await outbox.enqueue(client, DomainEvents.VISIT_OPENED, {
      visitId: created.id, visitNumber: created.visitNumber, patientId: pid, specialty: created.specialty, branchId
    });
    return created;
  }, user);
  outbox.notify();
  logger.info('Visit opened', { visitNumber: v.visitNumber, patientId: pid, specialty: v.specialty });
  return { id: v.id, visitNumber: v.visitNumber, patientId: pid, specialty: v.specialty,
    status: v.status, queueStatus: v.queueStatus, queueNumber: v.queueNumber, openedAt: v.openedAt };
}

async function getVisitByIdDb(id, user) {
  const n = parseInt(id, 10);
  if (!Number.isInteger(n) || String(n) !== String(id)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  }
  const visitRow = await withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT v.*, COALESCE(u.full_name, e.full_name) AS doctor_name
         FROM visits v
         LEFT JOIN users u ON u.id = v.doctor_id
         LEFT JOIN employees e ON e.id = v.doctor_employee_id
        WHERE v.id = $1 AND v.branch_id = $2`, [n, Number(user?.branchId) || 1]);
    return rows[0];
  });
  if (!visitRow) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
  return rowToVisit(visitRow);
}

async function listOpenVisitsDb({ branchId, specialty, limit = 50, mine = false }, user) {
  // A visit whose invoice is not paid yet is not in the queue (it joins when paid, see billing routeAfterPayment).
  const where = ["v.status = 'open'", "v.queue_status IS DISTINCT FROM 'awaiting_payment'",
    `(v.visit_type IN ('emergency', 'inpatient') OR ${QUEUED_TODAY('v.')})`];
  const params = [];
  if (branchId) { params.push(branchId); where.push(`v.branch_id = $${params.length}`); }
  if (specialty) { params.push(specialty); where.push(`v.specialty = $${params.length}`); }
  // mine: only visits booked with the signed-in doctor (as a user or through the linked HR employee)
  if (mine && Number.isInteger(user?.id)) {
    params.push(user.id);
    where.push(`(v.doctor_id = $${params.length} OR v.doctor_employee_id IN (SELECT id FROM employees WHERE user_id = $${params.length}))`);
  }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200));
  return withUserContext(user, async (client) => {
    const res = await client.query(
      `SELECT v.*, p.full_name AS patient_name, p.mrn AS patient_mrn, COALESCE(u.full_name, e.full_name) AS doctor_name
       FROM visits v JOIN patients p ON p.id = v.patient_id
       LEFT JOIN users u ON u.id = v.doctor_id LEFT JOIN employees e ON e.id = v.doctor_employee_id
       WHERE ${where.join(' AND ')}
       ORDER BY CASE v.queue_status
                  WHEN 'waiting' THEN 0 WHEN 'called' THEN 1 WHEN 'in_service' THEN 2 ELSE 3 END,
                v.queue_number NULLS LAST, v.opened_at ASC
       LIMIT $${params.length}`, params);
    return res.rows.map(rowToVisit);
  });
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
           AND ${QUEUED_TODAY('')}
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
  }, user);
  if (!next) throw new AppError(ErrorCodes.NOT_FOUND, 'لا يوجد مرضى في الانتظار', 404);
  outbox.notify();
  const v = rowToVisit(next);
  logger.info('Patient called', { visitNumber: v.visitNumber, specialty });
  return v;
}


async function completeVisitDb(visitId, user) {
  const updated = await withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE visits SET status = 'completed', queue_status = 'done', closed_at = NOW()
       WHERE id = $1 AND branch_id = $2 AND status = 'open'
       RETURNING *`, [visitId, user?.branchId || 1]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة أو مغلقة', 404);
    await audit.record(client, { user, action: 'visit.complete', entity: 'visit', entityId: visitId,
      after: { status: 'completed' } });
    return rowToVisit(rows[0]);
  }, user);
  outbox.notify();
  return updated;
}

// ---------------- Public API ----------------

const openVisit = (data, user) => isDatabaseMock() ? openVisitMem(data, user) : openVisitDb(data, user);
async function getVisitById(id, user) {
  if (isDatabaseMock()) return getVisitByIdMem(id);
  const visit = await getVisitByIdDb(id, user);
  await audit.recordAccess(user, [visit.patientId], 'visit.view');
  return visit;
}

async function completeVisit(visitId, user) {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'غير متاح في الوضع التجريبي', 503);
  return completeVisitDb(visitId, user);
}

async function listOpenVisits(query, user) {
  if (isDatabaseMock()) return listOpenVisitsMem(query);
  const visits = await listOpenVisitsDb(query, user);
  if (user) await audit.recordAccess(user, [...new Set(visits.map((v) => v.patientId))], 'queue.view');
  return visits;
}
const callNext = (specialty, user) => isDatabaseMock() ? callNextMem(specialty, user) : callNextDb(specialty, user);

module.exports = {
  completeVisit,
  nextQueueNumber,
  openVisit,
  getVisitById,
  listOpenVisits,
  callNext
};
