/**
 * Visits Service — PostgreSQL-backed (Phase 1)
 * Life cycle: open/waiting -> called -> in_service(in_progress) -> done(completed)
 *             any non-final state -> cancelled (with reason; never deleted)
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { eventBus, DomainEvents } = require('../../core/events/EventBus');
const { getPool, withTransaction } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');

const VISIT_TYPES = ['clinic', 'emergency', 'followup'];
const NOT_FOUND = () => new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);

const SELECT = `SELECT v.*, p.full_name AS patient_name, p.mrn AS patient_mrn,
                       p.allergies AS patient_allergies
                FROM visits v JOIN patients p ON p.id = v.patient_id`;

const toApi = (r) => ({
  id: r.id, visitNumber: r.visit_number, queueNumber: r.queue_number,
  patientId: r.patient_id, patientName: r.patient_name, patientMrn: r.patient_mrn,
  allergies: r.patient_allergies, specialty: r.specialty, doctorId: r.doctor_id,
  visitType: r.visit_type, status: r.status, queueStatus: r.queue_status,
  notes: r.notes, branchId: r.branch_id, openedAt: r.opened_at,
  calledAt: r.called_at, startedAt: r.started_at, closedAt: r.closed_at,
  cancelReason: r.cancel_reason
});

function toId(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) throw NOT_FOUND();
  return n;
}

async function loadFull(db, id, branchId) {
  const { rows } = await db.query(
    `${SELECT} WHERE v.id = $1 ${branchId ? 'AND v.branch_id = $2' : ''}`,
    branchId ? [id, branchId] : [id]);
  if (!rows[0]) throw NOT_FOUND();
  return toApi(rows[0]);
}

async function openVisit(data, user, ctx = {}) {
  const { patientId, specialty = 'عام', doctorId = null, visitType = 'clinic', notes = '' } = data || {};
  const branchId = user?.branchId || 1;

  if (!patientId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'يجب تحديد المريض', 400);
  if (!VISIT_TYPES.includes(visitType)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'نوع الزيارة غير صحيح', 400);
  }
  if (typeof specialty !== 'string' || !specialty.trim() || specialty.length > 50) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التخصص غير صحيح', 400);
  }
  const pid = Number(patientId);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
  }

  let id;
  try {
    id = await withTransaction(async (db) => {
      const pat = await db.query(
        'SELECT id FROM patients WHERE id = $1 AND is_active AND branch_id = $2', [pid, branchId]);
      if (!pat.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);

      const q = await db.query(
        `INSERT INTO queue_counters(branch_id, specialty, day, last_number)
         VALUES ($1, $2, (NOW() AT TIME ZONE 'Africa/Cairo')::date, 1)
         ON CONFLICT (branch_id, specialty, day)
         DO UPDATE SET last_number = queue_counters.last_number + 1
         RETURNING last_number`, [branchId, specialty.trim()]);

      const ins = await db.query(
        `INSERT INTO visits(visit_number, patient_id, specialty, doctor_id, visit_type,
                            notes, branch_id, opened_by, queue_number)
         VALUES ('VIS' || LPAD(nextval('visit_seq')::text, 8, '0'), $1,$2,$3,$4,$5,$6,$7,$8)
         RETURNING id`,
        [pid, specialty.trim(), doctorId, visitType, notes, branchId, user?.id || null,
          q.rows[0].last_number]);
      await audit.record({ userId: user?.id, action: 'visit.create', resourceType: 'visit',
        resourceId: ins.rows[0].id, requestId: ctx.requestId, branchId }, db);
      return ins.rows[0].id;
    });
  } catch (err) {
    if (err.code === '23505' && /uq_visits_active_patient_specialty/.test(err.constraint || err.message)) {
      throw new AppError(ErrorCodes.CONFLICT, 'للمريض زيارة مفتوحة في نفس التخصص', 409);
    }
    throw err;
  }

  const visit = await loadFull(getPool(), id, branchId);
  await eventBus.publish(DomainEvents.VISIT_OPENED, {
    visitId: visit.id, visitNumber: visit.visitNumber, patientId: visit.patientId,
    specialty: visit.specialty, queueNumber: visit.queueNumber, branchId
  });
  logger.info('Visit opened', { visitNumber: visit.visitNumber, queueNumber: visit.queueNumber });
  return visit;
}

async function getVisitById(id, user = null) {
  return loadFull(getPool(), toId(id), user?.branchId);
}

async function listOpenVisits({ specialty, limit = 50 } = {}, user = null) {
  const lim = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 200);
  const where = [`v.status IN ('open','in_progress')`]; const params = [];
  if (user?.branchId) { params.push(user.branchId); where.push(`v.branch_id = $${params.length}`); }
  if (specialty) { params.push(specialty); where.push(`v.specialty = $${params.length}`); }
  params.push(lim);
  const { rows } = await getPool().query(
    `${SELECT} WHERE ${where.join(' AND ')} ORDER BY v.opened_at, v.id LIMIT $${params.length}`, params);
  return rows.map(toApi);
}

/** Atomically take the oldest waiting visit; concurrent callers never get the same one. */
async function callNext(specialty, user) {
  if (!specialty) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التخصص مطلوب', 400);
  const branchId = user?.branchId || 1;
  const { rows } = await getPool().query(
    `UPDATE visits SET queue_status = 'called', called_at = NOW()
     WHERE id = (SELECT id FROM visits
                 WHERE status = 'open' AND queue_status = 'waiting'
                   AND specialty = $1 AND branch_id = $2
                 ORDER BY opened_at, id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id`, [specialty, branchId]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'لا يوجد مرضى في الانتظار', 404);
  const visit = await loadFull(getPool(), rows[0].id, branchId);
  await eventBus.publish(DomainEvents.QUEUE_CALLED, {
    visitId: visit.id, visitNumber: visit.visitNumber, queueNumber: visit.queueNumber,
    specialty, patientId: visit.patientId, branchId
  });
  logger.info('Patient called', { visitNumber: visit.visitNumber, specialty });
  return visit;
}

async function transition(id, user, { sql, params = [], event, action, ctx = {} }) {
  const vid = toId(id);
  const branchId = user?.branchId || 1;
  const res = await getPool().query(sql, [vid, branchId, ...params]);
  if (!res.rows[0]) {
    // distinguish missing vs. wrong state
    await loadFull(getPool(), vid, branchId); // throws 404 if absent or other branch
    throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن تنفيذ هذا الإجراء في حالة الزيارة الحالية', 409);
  }
  await audit.record({ userId: user?.id, action, resourceType: 'visit', resourceId: vid,
    requestId: ctx.requestId, branchId });
  const visit = await loadFull(getPool(), vid, branchId);
  await eventBus.publish(event, { visitId: visit.id, visitNumber: visit.visitNumber,
    specialty: visit.specialty, patientId: visit.patientId, branchId });
  return visit;
}

const startService = (id, user, ctx) => transition(id, user, {
  sql: `UPDATE visits SET queue_status = 'in_service', status = 'in_progress', started_at = NOW()
        WHERE id = $1 AND branch_id = $2 AND queue_status = 'called' AND status = 'open' RETURNING id`,
  event: DomainEvents.VISIT_STARTED, action: 'visit.start', ctx
});

const completeVisit = (id, user, ctx) => transition(id, user, {
  sql: `UPDATE visits SET queue_status = 'done', status = 'completed', closed_at = NOW()
        WHERE id = $1 AND branch_id = $2 AND status = 'in_progress' RETURNING id`,
  event: DomainEvents.VISIT_COMPLETED, action: 'visit.complete', ctx
});

async function cancelVisit(id, reason, user, ctx) {
  if (!reason || !String(reason).trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب الإلغاء مطلوب', 400);
  }
  return transition(id, user, {
    sql: `UPDATE visits SET status = 'cancelled', queue_status = 'done', closed_at = NOW(),
                 cancel_reason = $3, cancelled_by = $4
          WHERE id = $1 AND branch_id = $2 AND status IN ('open','in_progress') RETURNING id`,
    params: [String(reason).trim(), Number(user?.id) || null],
    event: DomainEvents.VISIT_CANCELLED, action: 'visit.cancel', ctx
  });
}

module.exports = { openVisit, getVisitById, listOpenVisits, callNext,
  startService, completeVisit, cancelVisit };
