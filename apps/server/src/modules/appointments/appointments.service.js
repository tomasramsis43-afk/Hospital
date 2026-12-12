/**
 * Appointments Service
 * Phase 1 - booking and check-in
 * - A doctor cannot be double-booked: the database enforces it (exclusion constraint)
 * - Check-in opens the visit and issues today's queue number in one transaction
 * - Cancel and no-show keep the row; nothing is deleted
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { logger } = require('../../core/logger/logger');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, getPool, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const { encrypt, decrypt } = require('../../core/crypto/fieldCrypto');
const outbox = require('../../jobs/outbox-relay');
const { nextQueueNumber } = require('../visits/visits.service');
const schedules = require('../clinics/schedules.service');

const CAIRO_DAY = "(a.scheduled_at AT TIME ZONE 'Africa/Cairo')::date";

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'الحجز يحتاج قاعدة بيانات', 503);
}

function rowToAppointment(r) {
  return {
    id: r.id, patientId: r.patient_id, specialty: r.specialty, doctorId: r.doctor_id,
    doctorEmployeeId: r.doctor_employee_id || null,
    scheduledAt: r.scheduled_at, endsAt: r.ends_at, status: r.status, visitId: r.visit_id,
    notes: r.notes, cancelReason: r.cancel_reason, branchId: r.branch_id,
    patientName: r.patient_name, patientMrn: r.patient_mrn, doctorName: r.doctor_name
  };
}

const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);


/** Refuse to book a doctor on a day his clinic is recorded as absent; point to the cover when there is one. */
async function assertDoctorPresent(client, doctorId, start) {
  const day = await client.query("SELECT to_char(($1::timestamptz AT TIME ZONE 'Africa/Cairo')::date, 'YYYY-MM-DD') AS d", [start.toISOString()]);
  const absence = await schedules.absenceForDoctor(client, doctorId, day.rows[0].d);
  if (absence) {
    const hint = absence.cover_name ? ` — البديل في هذا اليوم: ${absence.cover_name}` : '';
    throw new AppError(ErrorCodes.CONFLICT, `الدكتور غائب في هذا اليوم${hint}`, 409, { coveringDoctorId: absence.covering_doctor_id });
  }
}

async function assertEmployeeDoctorPresent(client, employeeId, start) {
  const day = await client.query("SELECT to_char(($1::timestamptz AT TIME ZONE 'Africa/Cairo')::date, 'YYYY-MM-DD') AS d", [start.toISOString()]);
  const absence = await schedules.absenceForEmployee(client, employeeId, day.rows[0].d);
  if (absence) {
    const hint = absence.cover_name ? ` — البديل في هذا اليوم: ${absence.cover_name}` : '';
    throw new AppError(ErrorCodes.CONFLICT, `الطبيب غائب في هذا اليوم${hint}`, 409, { coveringDoctorId: absence.covering_doctor_id });
  }
}

async function book(data, user) {
  requireDb();
  const { patientId, specialty, doctorId = null, doctorEmployeeId = null, scheduledAt, durationMin = 15, notes = null } = data;
  if (doctorId && doctorEmployeeId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا فقط', 400);
  const start = new Date(scheduledAt);
  if (start.getTime() < Date.now() - 5 * 60000) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن الحجز في وقت سابق', 400, { fields: ['scheduledAt'] });
  }
  const end = new Date(start.getTime() + durationMin * 60000);
  const branchId = user?.branchId || 1;
  try {
    const created = await withTransaction(async (client) => {
      const pat = await client.query('SELECT id FROM patients WHERE id = $1 AND branch_id = $2 AND is_active = true', [patientId, branchId]);
      if (!pat.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'المريض غير موجود', 404);
      let doctor = null;
      if (doctorId) {
        const doc = await client.query(
          "SELECT id, full_name FROM users WHERE id = $1 AND branch_id = $2 AND is_active = true AND 'doctor' = ANY(roles)", [doctorId, branchId]);
        doctor = doc.rows[0];
        if (!doctor) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404);
        await assertDoctorPresent(client, doctorId, start);
      } else if (doctorEmployeeId) {
        const doc = await client.query(
          `SELECT id, full_name FROM employees
            WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true`,
          [doctorEmployeeId, branchId]);
        doctor = doc.rows[0];
        if (!doctor) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود في الموارد البشرية أو غير مفعّل', 404);
        await assertEmployeeDoctorPresent(client, doctorEmployeeId, start);
      }
      const { rows } = await client.query(
        `INSERT INTO appointments (patient_id, specialty, doctor_id, doctor_employee_id, scheduled_at, ends_at, notes, branch_id, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [patientId, specialty, doctorId, doctorEmployeeId, start.toISOString(), end.toISOString(), notes, branchId, userId(user)]);
      const appt = rowToAppointment({ ...rows[0], doctor_name: doctor?.full_name || null });
      await audit.record(client, { user, action: 'appointment.book', entity: 'appointment', entityId: appt.id,
        after: { patientId, specialty, doctorId, doctorEmployeeId, scheduledAt: appt.scheduledAt } });
      await outbox.enqueue(client, DomainEvents.APPOINTMENT_BOOKED, {
        appointmentId: appt.id, patientId, specialty, doctorId, doctorEmployeeId, scheduledAt: appt.scheduledAt, branchId });
      return appt;
    }, user);
    outbox.notify();
    return created;
  } catch (err) {
    if (err.code === '23P01') {
      throw new AppError(ErrorCodes.CONFLICT, 'هذا الموعد محجوز للطبيب في نفس الوقت', 409);
    }
    throw err;
  }
}

async function list({ date, doctorId, doctorEmployeeId, specialty, status, patientId, limit = 100 }, user) {
  requireDb();
  const where = ['a.branch_id = $1'];
  const params = [user?.branchId || 1];
  if (date) { params.push(date); where.push(`${CAIRO_DAY} = $${params.length}::date`); }
  if (doctorId) { params.push(doctorId); where.push(`a.doctor_id = $${params.length}`); }
  if (doctorEmployeeId) { params.push(doctorEmployeeId); where.push(`a.doctor_employee_id = $${params.length}`); }
  if (specialty) { params.push(specialty); where.push(`a.specialty = $${params.length}`); }
  if (status) { params.push(status); where.push(`a.status = $${params.length}`); }
  if (patientId) { params.push(patientId); where.push(`a.patient_id = $${params.length}`); }
  params.push(Math.min(Math.max(parseInt(limit, 10) || 100, 1), 300));
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT a.*, p.full_name AS patient_name, p.mrn AS patient_mrn, COALESCE(u.full_name, e.full_name) AS doctor_name
       FROM appointments a JOIN patients p ON p.id = a.patient_id LEFT JOIN users u ON u.id = a.doctor_id
       LEFT JOIN employees e ON e.id = a.doctor_employee_id
       WHERE ${where.join(' AND ')} ORDER BY a.scheduled_at ASC LIMIT $${params.length}`, params);
    await audit.recordAccess(user, [...new Set(rows.map((r) => r.patient_id))], 'appointment.list');
    return rows.map(rowToAppointment);
  });
}

/**
 * Free/busy slots for one doctor on one Cairo day.
 * Slots are generated in SQL so Cairo DST is handled by the database, not by JS date maths.
 */
async function availability({ doctorId = null, doctorEmployeeId = null, specialty = null, date, fromHour = 9, toHour = 17, slotMin = 15 }, user) {
  requireDb();
  if (Boolean(doctorId) === Boolean(doctorEmployeeId)) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا فقط', 400);
  const branchId = user?.branchId || 1;
  return withUserContext(user, async (client) => {
    // Do not expose a free/busy calendar for an inactive, out-of-branch, or mismatched HR physician.
    if (doctorEmployeeId) {
      const doctor = await client.query(
        `SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true`,
        [doctorEmployeeId, branchId]);
      if (!doctor.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود في الموارد البشرية أو غير مفعّل', 404);
    }
    // Hours come from the doctor's clinic schedule (own or covered); no schedule keeps the old 09:00-17:00 default
    const session = doctorEmployeeId
      ? await schedules.sessionForEmployee(client, doctorEmployeeId, date)
      : await schedules.sessionFor(client, doctorId, date);
    if (session?.kind === 'absent') return [];
    const from = session ? String(session.start_time).slice(0, 5) : `${String(fromHour).padStart(2, '0')}:00`;
    const to = session ? String(session.end_time).slice(0, 5) : `${String(toHour).padStart(2, '0')}:00`;
    const slot = session ? session.slot_minutes : slotMin;
    const slots = await client.query(
      `WITH s AS (
         SELECT gs AS start_at, gs + make_interval(mins => $4::int) AS end_at
         FROM generate_series(
           (($1::date + $2::time) AT TIME ZONE 'Africa/Cairo'),
           (($1::date + $3::time - make_interval(mins => $4::int)) AT TIME ZONE 'Africa/Cairo'),
           make_interval(mins => $4::int)) gs)
       SELECT s.start_at, s.end_at,
              EXISTS (SELECT 1 FROM appointments a
                       WHERE ((a.doctor_id = $5 AND $5::int IS NOT NULL) OR (a.doctor_employee_id = $6 AND $6::int IS NOT NULL))
                         AND a.branch_id = $7
                         AND a.status IN ('booked', 'checked_in')
                         AND tstzrange(a.scheduled_at, a.ends_at) && tstzrange(s.start_at, s.end_at)) AS busy,
              (s.start_at < NOW()) AS past
       FROM s ORDER BY s.start_at`,
      [date, from, to, slot, doctorId, doctorEmployeeId, branchId]);
    return slots.rows.map((r) => ({
      startsAt: r.start_at, endsAt: r.end_at,
      status: r.busy ? 'booked' : r.past ? 'past' : 'free'
    }));
  });
}

async function setStatus(id, from, to, { reason = null, event, action }, user) {
  const updated = await withTransaction(async (client) => {
    const cur = await client.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [id]);
    const row = cur.rows[0];
    if (!row || row.branch_id !== (user?.branchId || 1)) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'الموعد غير موجود', 404);
    }
    if (row.status !== from) {
      throw new AppError(ErrorCodes.CONFLICT, 'حالة الموعد لا تسمح بهذا الإجراء', 409, { status: row.status });
    }
    const { rows } = await client.query(
      `UPDATE appointments SET status = $2, cancel_reason = $3, updated_at = NOW() WHERE id = $1 AND branch_id = $4 RETURNING *`,
      [id, to, reason, user?.branchId || 1]);
    await audit.record(client, { user, action, entity: 'appointment', entityId: id,
      before: { status: from }, after: { status: to, reason } });
    await outbox.enqueue(client, event, { appointmentId: id, patientId: row.patient_id, reason });
    return rowToAppointment(rows[0]);
  }, user);
  outbox.notify();
  return updated;
}

async function update(id, data, user) {
  requireDb();
  try {
    const updated = await withTransaction(async (client) => {
      const cur = await client.query('SELECT * FROM appointments WHERE id = $1 FOR UPDATE', [id]);
      const row = cur.rows[0];
      if (!row || row.branch_id !== (user?.branchId || 1)) throw new AppError(ErrorCodes.NOT_FOUND, 'الموعد غير موجود', 404);
      if (row.status !== 'booked') {
        throw new AppError(ErrorCodes.CONFLICT, 'لا يمكن تعديل موعد بعد الحضور أو الإلغاء', 409, { status: row.status });
      }
      let doctorId = row.doctor_id;
      let doctorEmployeeId = row.doctor_employee_id;
      if (data.doctorId !== undefined) { doctorId = data.doctorId || null; doctorEmployeeId = null; }
      if (data.doctorEmployeeId !== undefined) { doctorEmployeeId = data.doctorEmployeeId || null; doctorId = null; }
      if (doctorId && doctorEmployeeId) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا فقط', 400);
      if (doctorId && doctorId !== row.doctor_id) {
        const doc = await client.query(
          "SELECT id FROM users WHERE id = $1 AND is_active = true AND 'doctor' = ANY(roles)", [doctorId]);
        if (!doc.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود', 404);
      }
      if (doctorEmployeeId && doctorEmployeeId !== row.doctor_employee_id) {
        const doc = await client.query(
          `SELECT id FROM employees WHERE id = $1 AND branch_id = $2 AND is_active = true AND is_doctor = true`,
          [doctorEmployeeId, user?.branchId || 1]);
        if (!doc.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود في الموارد البشرية أو غير مفعّل', 404);
      }
      const start = data.scheduledAt ? new Date(data.scheduledAt) : new Date(row.scheduled_at);
      if (data.scheduledAt && start.getTime() < Date.now() - 5 * 60000) {
        throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن الحجز في وقت سابق', 400, { fields: ['scheduledAt'] });
      }
      if (doctorId && (doctorId !== row.doctor_id || data.scheduledAt)) await assertDoctorPresent(client, doctorId, start);
      if (doctorEmployeeId && (doctorEmployeeId !== row.doctor_employee_id || data.scheduledAt)) await assertEmployeeDoctorPresent(client, doctorEmployeeId, start);
      const duration = data.durationMin || Math.round((new Date(row.ends_at) - new Date(row.scheduled_at)) / 60000);
      const end = new Date(start.getTime() + duration * 60000);
      const specialty = data.specialty || row.specialty;
      const notes = data.notes !== undefined ? (data.notes || null) : row.notes;
      const { rows } = await client.query(
        `UPDATE appointments SET specialty = $2, doctor_id = $3, doctor_employee_id = $4, scheduled_at = $5, ends_at = $6, notes = $7, updated_at = NOW()
         WHERE id = $1 RETURNING *`, [id, specialty, doctorId, doctorEmployeeId, start.toISOString(), end.toISOString(), notes]);
      await audit.record(client, { user, action: 'appointment.update', entity: 'appointment', entityId: id,
        before: { specialty: row.specialty, doctorId: row.doctor_id, doctorEmployeeId: row.doctor_employee_id, scheduledAt: row.scheduled_at, notes: row.notes },
        after: { specialty, doctorId, doctorEmployeeId, scheduledAt: start.toISOString(), notes } });
      await outbox.enqueue(client, DomainEvents.APPOINTMENT_RESCHEDULED,
        { appointmentId: id, patientId: row.patient_id, specialty, doctorId, doctorEmployeeId, scheduledAt: start.toISOString() });
      return rowToAppointment(rows[0]);
    }, user);
    outbox.notify();
    return updated;
  } catch (err) {
    if (err.code === '23P01') throw new AppError(ErrorCodes.CONFLICT, 'هذا الموعد محجوز للطبيب في نفس الوقت', 409);
    throw err;
  }
}

const cancel = (id, reason, user) => {
  requireDb();
  return setStatus(id, 'booked', 'cancelled', { reason, event: DomainEvents.APPOINTMENT_CANCELLED, action: 'appointment.cancel' }, user);
};

const markNoShow = (id, user) => {
  requireDb();
  return setStatus(id, 'booked', 'no_show', { event: DomainEvents.APPOINTMENT_CANCELLED, action: 'appointment.no_show' }, user);
};

/**
 * Patient arrived: open the visit, take the next queue number, link both.
 */
async function checkIn(id, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const cur = await client.query(
      `SELECT a.*, ((a.scheduled_at AT TIME ZONE 'Africa/Cairo')::date = (NOW() AT TIME ZONE 'Africa/Cairo')::date) AS is_today
       FROM appointments a WHERE a.id = $1 FOR UPDATE`, [id]);
    const row = cur.rows[0];
    if (!row || row.branch_id !== (user?.branchId || 1)) {
      throw new AppError(ErrorCodes.NOT_FOUND, 'الموعد غير موجود', 404);
    }
    if (row.status !== 'booked') {
      throw new AppError(ErrorCodes.CONFLICT, 'حالة الموعد لا تسمح بتسجيل الوصول', 409, { status: row.status });
    }
    if (!row.is_today) {
      throw new AppError(ErrorCodes.CONFLICT, 'تسجيل الوصول متاح في يوم الموعد فقط', 409);
    }
    const queueNumber = await nextQueueNumber(client, row.branch_id, row.specialty);
    const v = await client.query(
      `INSERT INTO visits (visit_number, patient_id, specialty, doctor_id, doctor_employee_id, visit_type, notes, branch_id, opened_by, queue_number)
       VALUES ('VIS' || lpad(nextval('visit_seq')::text, 8, '0'), $1,$2,$3,$4,'clinic',$5,$6,$7,$8) RETURNING *`,
      [row.patient_id, row.specialty, row.doctor_id, row.doctor_employee_id, row.notes, row.branch_id, userId(user), queueNumber]);
    const visit = v.rows[0];
    await client.query(
      "UPDATE appointments SET status = 'checked_in', visit_id = $2, updated_at = NOW() WHERE id = $1 AND branch_id = $3", [id, visit.id, row.branch_id]);
    await audit.record(client, { user, action: 'appointment.check_in', entity: 'appointment', entityId: id,
      after: { visitId: visit.id, queueNumber } });
    await outbox.enqueue(client, DomainEvents.APPOINTMENT_CHECKED_IN, {
      appointmentId: id, visitId: visit.id, patientId: row.patient_id, queueNumber });
    await outbox.enqueue(client, DomainEvents.VISIT_OPENED, {
      visitId: visit.id, visitNumber: visit.visit_number, patientId: row.patient_id,
      specialty: row.specialty, branchId: row.branch_id });
    return { appointmentId: id, visitId: visit.id, visitNumber: visit.visit_number, queueNumber };
  }, user);
  outbox.notify();
  logger.info('Appointment checked in', result);
  return result;
}


async function requestOnline(data) {
  requireDb();
  const { fullName, phone, nationalId = null, specialty, preferredAt = null, notes = null, branchId = 1 } = data;
  if (!fullName || !phone || !specialty) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'الاسم والهاتف والتخصص مطلوبة', 400);
  }
  const { rows } = await getPool().query(
    `INSERT INTO online_appointment_requests
       (full_name, phone, national_id_enc, specialty, preferred_at, notes, branch_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [fullName, phone, encrypt(nationalId), specialty, preferredAt, notes, branchId]);
  const r = rows[0];
  logger.info('Online appointment request', { id: r.id, specialty });
  return {
    id: r.id, fullName: r.full_name, phone: r.phone, specialty: r.specialty,
    preferredAt: r.preferred_at, status: r.status, createdAt: r.created_at
  };
}

async function listOnlineRequests(status, user) {
  requireDb();
  const params = [user?.branchId || 1];
  let clause = '';
  if (status) { params.push(status); clause = 'AND status = $2'; }
  const { rows } = await getPool().query(
    `SELECT * FROM online_appointment_requests WHERE branch_id = $1 ${clause} ORDER BY created_at DESC LIMIT 100`,
    params);
  return rows.map((r) => ({
    id: r.id, fullName: r.full_name, phone: r.phone, nationalId: decrypt(r.national_id_enc) || r.national_id,
    specialty: r.specialty, preferredAt: r.preferred_at, notes: r.notes,
    status: r.status, patientId: r.patient_id, appointmentId: r.appointment_id,
    createdAt: r.created_at
  }));
}

async function decideOnlineRequest(id, decision, decisionNote, user) {
  requireDb();
  if (!['accepted', 'rejected'].includes(decision)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'قرار غير صالح', 400);
  }
  return withTransaction(async (client) => {
    const { rows } = await client.query(
      `UPDATE online_appointment_requests
          SET status = $1, decided_by = $2, decided_at = NOW(), decision_note = $3
        WHERE id = $4 AND branch_id = $5 AND status = 'pending'
        RETURNING *`,
      [decision, user?.id ?? null, decisionNote || null, id, user?.branchId || 1]);
    if (!rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, 'الطلب غير موجود أو تمت معالجته', 404);
    await audit.record(client, { user, action: 'appointment.online_decide', entity: 'online_appointment_request',
      entityId: id, after: { decision } });
    return { id: rows[0].id, status: rows[0].status };
  }, user);
}

module.exports = { book, list, availability, update, cancel, markNoShow, checkIn, requestOnline, listOnlineRequests, decideOnlineRequest };

