/**
 * Emergency Service — Phase 6, persisted.
 * Rules from the plan:
 * - Triage level 1 (critical) → 5 (non-urgent); the board orders by acuity, then arrival
 * - Every stage change is audited; tickets are never deleted
 * - A ticket ends as discharged, admitted or left without treatment
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');
const doctorStatement = require('../doctor-statement/doctor-statement.service');

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);
const CLOSED = ['discharged', 'admitted', 'left'];

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الطوارئ تحتاج قاعدة بيانات', 503);
}

const rowToTicket = (r) => ({
  id: r.id, ticketNumber: r.ticket_number, isManual: r.is_manual, manualTicketRef: r.manual_ticket_ref,
  companion: { name: r.companion_name, phone: r.companion_phone, relation: r.companion_relation },
  invoiceId: r.invoice_id, paymentRequestedAt: r.payment_requested_at, patientId: r.patient_id, visitId: r.visit_id,
  complaint: r.complaint, triageLevel: r.triage_level, status: r.status,
  vitals: r.vitals || {}, doctorId: r.doctor_id, doctorEmployeeId: r.doctor_employee_id || null,
  doctorName: r.doctor_name || null, doctorSpecialty: r.doctor_specialty || null,
  triagedBy: r.triaged_by, triagedAt: r.triaged_at, closedAt: r.closed_at,
  disposition: r.disposition, createdAt: r.created_at, branchId: r.branch_id,
  patientName: r.patient_name, mrn: r.mrn, allergies: r.allergies || []
});

async function loadTicket(client, ticketId, user, forUpdate = false) {
  const { rows } = await client.query(
    `SELECT * FROM er_tickets WHERE id = $1${forUpdate ? ' FOR UPDATE' : ''}`, [ticketId]);
  const ticket = rows[0];
  if (!ticket || ticket.branch_id !== branchOf(user)) {
    throw new AppError(ErrorCodes.NOT_FOUND, 'تذكرة الطوارئ غير موجودة', 404);
  }
  return ticket;
}

/** The ER doctor chosen at reception: a doctor's login account or an HR doctor, active in this branch. */
async function checkDoctor(client, { doctorId = null, doctorEmployeeId = null }, user) {
  if (doctorId && doctorEmployeeId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا فقط', 400, { fields: ['doctorId'] });
  if (doctorId) {
    const { rows } = await client.query(
      "SELECT id FROM users WHERE id = $1 AND branch_id = $2 AND is_active = true AND 'doctor' = ANY(roles)",
      [Number(doctorId), branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الطبيب غير موجود', 400, { fields: ['doctorId'] });
  }
  if (doctorEmployeeId) {
    const { rows } = await client.query(
      'SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true',
      [Number(doctorEmployeeId), branchOf(user)]);
    if (!rows[0]) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الطبيب غير موجود في الموارد البشرية أو غير مفعّل', 400, { fields: ['doctorEmployeeId'] });
  }
}

const DOCTOR_NAME = `COALESCE(u.full_name, de.full_name) AS doctor_name`;
const DOCTOR_JOINS = `LEFT JOIN users u ON u.id = t.doctor_id
       LEFT JOIN employees de ON de.id = t.doctor_employee_id`;

async function openTicket(data, user) {
  requireDb();
  const { patientId, complaint, triageLevel = null, vitals = {}, companionName = null, companionPhone = null,
    companionRelation = null, isManual = false, manualTicketRef = null,
    doctorId = null, doctorEmployeeId = null, doctorSpecialty = null } = data;
  let { visitId = null } = data;
  if (!patientId || !String(complaint || '').trim()) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'المريض والشكوى مطلوبان', 400, {
      fields: ['patientId', 'complaint']
    });
  }
  if (triageLevel != null && !(Number(triageLevel) >= 1 && Number(triageLevel) <= 5)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'درجة الفرز من 1 إلى 5', 400, { fields: ['triageLevel'] });
  }
  const ticket = await withTransaction(async (client) => {
    await checkDoctor(client, { doctorId, doctorEmployeeId }, user);
    const patient = await client.query(
      'SELECT id, branch_id FROM patients WHERE id = $1 AND is_active = true', [patientId]);
    if (!patient.rows[0] || patient.rows[0].branch_id !== branchOf(user)) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
    }
    if (visitId) {
      const visit = await client.query(
        'SELECT id FROM visits WHERE id = $1 AND patient_id = $2 AND branch_id = $3',
        [visitId, patientId, branchOf(user)]);
      if (!visit.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الزيارة غير موجودة', 404);
    } else {
      // The ER stay is its own visit so lab/radiology orders and the invoice have a home
      const v = await client.query(
        `INSERT INTO visits (visit_number, patient_id, specialty, visit_type, queue_status, branch_id, opened_by)
         VALUES ('VIS' || lpad(nextval('visit_seq')::text, 8, '0'), $1, 'طوارئ', 'emergency', 'in_service', $2, $3)
         RETURNING id`, [patientId, branchOf(user), userId(user)]);
      visitId = v.rows[0].id;
    }
    const { rows } = await client.query(
      `INSERT INTO er_tickets (ticket_number, patient_id, visit_id, complaint, triage_level,
         vitals, created_by, branch_id, is_manual, manual_ticket_ref, companion_name, companion_phone,
         companion_relation, doctor_id, doctor_employee_id, doctor_specialty)
       VALUES ('ER' || lpad(nextval('er_ticket_seq')::text, 8, '0'), $1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       RETURNING *`,
      [patientId, visitId, String(complaint).trim(), triageLevel, JSON.stringify(vitals),
        userId(user), branchOf(user), Boolean(isManual), manualTicketRef, companionName, companionPhone,
        companionRelation, doctorId || null, doctorEmployeeId || null,
        doctorSpecialty ? String(doctorSpecialty).trim() || null : null]);
    await audit.record(client, {
      user, action: 'er.ticket.open', entity: 'er_ticket', entityId: rows[0].id,
      after: { patientId, triageLevel, complaint, doctorId, doctorEmployeeId, doctorSpecialty }
    });
    await outbox.enqueue(client, DomainEvents.ER_TICKET_OPENED, {
      ticketId: rows[0].id, patientId, triageLevel
    });
    return rowToTicket(rows[0]);
  }, user);
  outbox.notify();
  logger.info('ER ticket opened', { ticketId: ticket.id, triageLevel });
  return ticket;
}

/** Reception completes the nurse's manual ticket: complaint, paper ticket number and companion. */
async function updateTicket(ticketId, data, user) {
  requireDb();
  return withTransaction(async (client) => {
    const current = await loadTicket(client, ticketId, user, true);
    if (CLOSED.includes(current.status)) throw new AppError(ErrorCodes.CONFLICT, 'التذكرة مغلقة', 409);
    if (data.doctorId || data.doctorEmployeeId) {
      await checkDoctor(client, data, user);
      await client.query(
        `UPDATE er_tickets SET doctor_id = $2, doctor_employee_id = $3, doctor_specialty = COALESCE($4, doctor_specialty)
          WHERE id = $1`, [ticketId, data.doctorId || null, data.doctorEmployeeId || null, data.doctorSpecialty || null]);
    }
    if (data.doctorId || data.doctorEmployeeId) await doctorStatement.resyncVisit(client, current.visit_id, user);
    const { rows } = await client.query(
      `UPDATE er_tickets SET complaint = COALESCE($2, complaint), manual_ticket_ref = COALESCE($3, manual_ticket_ref),
         is_manual = is_manual OR $3 IS NOT NULL, companion_name = COALESCE($4, companion_name),
         companion_phone = COALESCE($5, companion_phone), companion_relation = COALESCE($6, companion_relation)
       WHERE id = $1 RETURNING *`,
      [ticketId, data.complaint ?? null, data.manualTicketRef ?? null, data.companionName ?? null,
        data.companionPhone ?? null, data.companionRelation ?? null]);
    await audit.record(client, {
      user, action: 'er.ticket.update', entity: 'er_ticket', entityId: ticketId,
      before: { complaint: current.complaint, companionName: current.companion_name,
        doctorId: current.doctor_id, doctorEmployeeId: current.doctor_employee_id }, after: data
    });
    return rowToTicket(rows[0]);
  }, user);
}

async function triage(ticketId, data, user) {
  requireDb();
  const { triageLevel, vitals = {}, doctorId = null } = data;
  const level = Number(triageLevel);
  if (!(level >= 1 && level <= 5)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'درجة الفرز من 1 إلى 5', 400, { fields: ['triageLevel'] });
  }
  const ticket = await withTransaction(async (client) => {
    const current = await loadTicket(client, ticketId, user, true);
    if (CLOSED.includes(current.status)) throw new AppError(ErrorCodes.CONFLICT, 'التذكرة مغلقة', 409);
    if (doctorId) {
      const doctor = await client.query(
        "SELECT id FROM users WHERE id = $1 AND branch_id = $2 AND is_active = true AND 'doctor' = ANY(roles)",
        [doctorId, branchOf(user)]);
      if (!doctor.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404);
    }
    const { rows } = await client.query(
      `UPDATE er_tickets SET triage_level = $2, vitals = vitals || $3::jsonb,
         status = CASE WHEN status = 'waiting' THEN 'triaged' ELSE status END,
         triaged_by = $4, triaged_at = NOW(),
         doctor_id = COALESCE($5, doctor_id),
         doctor_employee_id = CASE WHEN $5::int IS NULL THEN doctor_employee_id END
       WHERE id = $1 RETURNING *`,
      [ticketId, level, JSON.stringify(vitals), userId(user), doctorId]);
    if (doctorId) await doctorStatement.resyncVisit(client, rows[0].visit_id, user);
    await audit.record(client, {
      user, action: 'er.ticket.triage', entity: 'er_ticket', entityId: ticketId,
      before: { triageLevel: current.triage_level, status: current.status },
      after: { triageLevel: level, status: rows[0].status }
    });
    return rowToTicket(rows[0]);
  }, user);
  return ticket;
}

async function startTreatment(ticketId, doctorId, user) {
  requireDb();
  const ticket = await withTransaction(async (client) => {
    const current = await loadTicket(client, ticketId, user, true);
    if (CLOSED.includes(current.status)) throw new AppError(ErrorCodes.CONFLICT, 'التذكرة مغلقة', 409);
    if (doctorId) {
      const doctor = await client.query(
        "SELECT id FROM users WHERE id = $1 AND branch_id = $2 AND is_active = true AND 'doctor' = ANY(roles)",
        [Number(doctorId), branchOf(user)]);
      if (!doctor.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404);
    }
    // A named doctor replaces the one chosen at reception; otherwise the reception's choice stays,
    // and a ticket that has none gets whoever starts the treatment.
    const { rows } = await client.query(
      `UPDATE er_tickets SET status = 'in_treatment',
         doctor_id = CASE WHEN $2::int IS NOT NULL THEN $2::int
                          WHEN doctor_id IS NULL AND doctor_employee_id IS NULL THEN $3::int
                          ELSE doctor_id END,
         doctor_employee_id = CASE WHEN $2::int IS NOT NULL THEN NULL ELSE doctor_employee_id END
       WHERE id = $1 RETURNING *`, [ticketId, doctorId ? Number(doctorId) : null, userId(user)]);
    if (rows[0].doctor_id !== current.doctor_id || rows[0].doctor_employee_id !== current.doctor_employee_id) {
      await doctorStatement.resyncVisit(client, rows[0].visit_id, user);
    }
    await audit.record(client, {
      user, action: 'er.ticket.start', entity: 'er_ticket', entityId: ticketId,
      before: { status: current.status }, after: { status: 'in_treatment' }
    });
    return rowToTicket(rows[0]);
  }, user);
  return ticket;
}

async function closeTicket(ticketId, data, user) {
  requireDb();
  const status = data.status;
  if (!CLOSED.includes(status)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'حالة الإغلاق غير صحيحة', 400, { fields: ['status'] });
  }
  const ticket = await withTransaction(async (client) => {
    const current = await loadTicket(client, ticketId, user, true);
    if (CLOSED.includes(current.status)) throw new AppError(ErrorCodes.CONFLICT, 'التذكرة مغلقة بالفعل', 409);
    const { rows } = await client.query(
      `UPDATE er_tickets SET status = $2, disposition = $3, closed_at = NOW()
       WHERE id = $1 RETURNING *`, [ticketId, status, data.disposition || null]);
    await audit.record(client, {
      user, action: `er.ticket.${status}`, entity: 'er_ticket', entityId: ticketId,
      before: { status: current.status }, after: { status, disposition: data.disposition || null }
    });
    return rowToTicket(rows[0]);
  }, user);
  logger.info('ER ticket closed', { ticketId, status });
  return ticket;
}

async function listTickets(user, status = 'active') {
  requireDb();
  const active = status === 'active';
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT t.*, p.full_name AS patient_name, p.mrn, p.allergies, ${DOCTOR_NAME}
         FROM er_tickets t
         JOIN patients p ON p.id = t.patient_id
         ${DOCTOR_JOINS}
        WHERE t.branch_id = $1
          AND (CASE WHEN $2::boolean THEN t.status NOT IN ('discharged','admitted','left')
                    WHEN $3 = 'recent' THEN COALESCE(t.closed_at, t.created_at) > NOW() - INTERVAL '3 days'
                    ELSE t.status = $3 END)
        ORDER BY CASE WHEN $2::boolean THEN COALESCE(t.triage_level, 6) END,
                 t.created_at`, [branchOf(user), active, status]);
    return rows.map(rowToTicket);
  });
}

async function getTicket(ticketId, user) {
  requireDb();
  const { rows } = await getPool().query(
    `SELECT t.*, p.full_name AS patient_name, p.mrn, p.allergies, ${DOCTOR_NAME}
       FROM er_tickets t
       JOIN patients p ON p.id = t.patient_id
       ${DOCTOR_JOINS}
      WHERE t.id = $1 AND t.branch_id = $2`, [ticketId, branchOf(user)]);
  if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'التذكرة غير موجودة', 404);
  await audit.recordAccess(user, [rows[0].patient_id], 'er.ticket.view');
  return rowToTicket(rows[0]);
}

module.exports = { openTicket, updateTicket, triage, startTreatment, closeTicket, listTickets, getTicket, CLOSED };
