/**
 * Clinic schedules (outpatient)
 * - Weekly template per account doctor or HR physician (no login required): one clinic per doctor per weekday
 * - An absence is recorded for one calendar day (Cairo) and may name the covering doctor
 * - No approval flow: whoever holds schedule:override sets the cover directly
 * - Appointments booked for the absent doctor on that day move to the cover doctor in the
 *   same transaction; restoring moves exactly those appointments back. Nothing is deleted.
 */
const { AppError, ErrorCodes } = require('../../core/errors/AppError');
const { DomainEvents } = require('../../core/events/EventBus');
const { isDatabaseMock, withTransaction, withUserContext } = require('../../core/db/pool');
const audit = require('../../core/audit/audit');
const outbox = require('../../jobs/outbox-relay');

const CAIRO_DAY = (col) => `(${col} AT TIME ZONE 'Africa/Cairo')::date`;
const hhmm = (t) => (t ? String(t).slice(0, 5) : t);

function requireDb() {
  if (isDatabaseMock()) throw new AppError(ErrorCodes.INTERNAL_ERROR, 'جداول العيادات تحتاج قاعدة بيانات', 503);
}

const branchOf = (user) => user?.branchId || 1;
const userId = (user) => (Number.isInteger(user?.id) ? user.id : null);

function rowToSchedule(r) {
  return {
    id: r.id, doctorId: r.doctor_id, doctorEmployeeId: r.doctor_employee_id || null,
    doctorType: r.doctor_employee_id ? 'employee' : 'user', doctorName: r.doctor_name, specialty: r.specialty,
    clinicName: r.clinic_name, room: r.room, weekday: r.weekday,
    startTime: hhmm(r.start_time), endTime: hhmm(r.end_time), slotMinutes: r.slot_minutes,
    isActive: r.is_active
  };
}

async function assertDoctor(client, doctorId, branchMsg = 'الطبيب غير موجود') {
  const doc = await client.query(
    "SELECT id, full_name FROM users WHERE id = $1 AND is_active = true AND 'doctor' = ANY(roles)", [doctorId]);
  if (!doc.rows[0]) throw new AppError(ErrorCodes.NOT_FOUND, branchMsg, 404);
  return doc.rows[0];
}

function mapScheduleError(err) {
  if (err.code === '23505' && ['uq_clinic_schedule_doctor_day', 'uq_clinic_schedule_employee_day'].includes(err.constraint)) {
    throw new AppError(ErrorCodes.CONFLICT, 'الدكتور له عيادة بالفعل في هذا اليوم، ويعمل في عيادة واحدة فقط يومياً', 409);
  }
  if (err.code === '23514') throw new AppError(ErrorCodes.VALIDATION_ERROR, 'وقت النهاية لازم يكون بعد وقت البداية', 400);
  throw err;
}

async function listSchedules({ doctorId, specialty, includeInactive = false } = {}, user) {
  requireDb();
  const where = ['s.branch_id = $1'];
  const params = [branchOf(user)];
  if (!includeInactive) where.push('s.is_active = true');
  if (doctorId) { params.push(doctorId); where.push(`s.doctor_id = $${params.length}`); }
  if (specialty) { params.push(specialty); where.push(`s.specialty = $${params.length}`); }
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT s.*, COALESCE(u.full_name, e.full_name) AS doctor_name
         FROM clinic_schedules s LEFT JOIN users u ON u.id = s.doctor_id
         LEFT JOIN employees e ON e.id = s.doctor_employee_id
        WHERE ${where.join(' AND ')} ORDER BY s.weekday, s.start_time, COALESCE(u.full_name, e.full_name)`, params);
    return rows.map(rowToSchedule);
  });
}

async function createSchedule(data, user) {
  requireDb();
  const { doctorId = null, doctorEmployeeId = null, specialty, clinicName = null, room = null, weekday, startTime, endTime, slotMinutes = 15 } = data;
  if (Boolean(doctorId) === Boolean(doctorEmployeeId)) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'اختر طبيبًا واحدًا من المستخدمين أو الموارد البشرية', 400);
  }
  try {
    return await withTransaction(async (client) => {
      let doc;
      if (doctorEmployeeId) {
        const found = await client.query(
          `SELECT e.id, e.full_name,
                  COALESCE((
                    SELECT array_agg(DISTINCT m.name_ar::text ORDER BY m.name_ar::text)
                      FROM employee_specialty_assignments esa
                      JOIN medical_specialties m ON m.code = esa.specialty_code AND m.is_active = true
                     WHERE esa.employee_id = e.id
                  ), e.specialties) AS specialties
             FROM employees e
            WHERE e.id = $1 AND e.branch_id = $2 AND e.is_active = true AND e.is_doctor = true`,
          [doctorEmployeeId, branchOf(user)]);
        doc = found.rows[0];
        if (!doc) throw new AppError(ErrorCodes.NOT_FOUND, 'الطبيب غير موجود في الموارد البشرية أو غير مفعل', 404);
        if (!(doc.specialties || []).includes(specialty)) {
          throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التخصص غير مسجل في ملف الطبيب بالموارد البشرية', 400, { fields: ['specialty'] });
        }
      } else doc = await assertDoctor(client, doctorId);
      const { rows } = await client.query(
        `INSERT INTO clinic_schedules (branch_id, doctor_id, doctor_employee_id, specialty, clinic_name, room, weekday, start_time, end_time, slot_minutes, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [branchOf(user), doctorId, doctorEmployeeId, specialty, clinicName, room, weekday, startTime, endTime, slotMinutes, userId(user)]);
      const schedule = rowToSchedule({ ...rows[0], doctor_name: doc.full_name });
      await audit.record(client, { user, action: 'clinic_schedule.create', entity: 'clinic_schedule', entityId: schedule.id, after: schedule });
      return schedule;
    }, user);
  } catch (err) { return mapScheduleError(err); }
}

async function updateSchedule(id, data, user) {
  requireDb();
  try {
    return await withTransaction(async (client) => {
      const cur = await client.query(
        'SELECT s.*, u.full_name AS doctor_name FROM clinic_schedules s JOIN users u ON u.id = s.doctor_id WHERE s.id = $1 AND s.branch_id = $2 FOR UPDATE',
        [id, branchOf(user)]);
      const row = cur.rows[0];
      if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'الجدول غير موجود', 404);
      const next = {
        specialty: data.specialty ?? row.specialty,
        clinic_name: data.clinicName !== undefined ? (data.clinicName || null) : row.clinic_name,
        room: data.room !== undefined ? (data.room || null) : row.room,
        weekday: data.weekday ?? row.weekday,
        start_time: data.startTime ?? row.start_time,
        end_time: data.endTime ?? row.end_time,
        slot_minutes: data.slotMinutes ?? row.slot_minutes,
        is_active: data.isActive ?? row.is_active
      };
      const { rows } = await client.query(
        `UPDATE clinic_schedules SET specialty=$2, clinic_name=$3, room=$4, weekday=$5, start_time=$6, end_time=$7,
                slot_minutes=$8, is_active=$9, updated_at = NOW() WHERE id = $1 RETURNING *`,
        [id, next.specialty, next.clinic_name, next.room, next.weekday, next.start_time, next.end_time, next.slot_minutes, next.is_active]);
      const before = rowToSchedule(row);
      const after = rowToSchedule({ ...rows[0], doctor_name: row.doctor_name });
      await audit.record(client, { user, action: 'clinic_schedule.update', entity: 'clinic_schedule', entityId: id, before, after });
      return after;
    }, user);
  } catch (err) { return mapScheduleError(err); }
}

/**
 * Everything the reception needs for one day: each clinic running that weekday,
 * whether its doctor is absent, who covers, and how many patients are booked.
 */
async function dayView(date, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT s.*, COALESCE(u.full_name, e.full_name) AS doctor_name,
              a.id AS absence_id, a.reason AS absence_reason, a.covering_doctor_id, cu.full_name AS cover_name,
              (SELECT COUNT(*)::int FROM appointments ap
                WHERE ap.branch_id = s.branch_id AND ap.status IN ('booked','checked_in')
                  AND (ap.doctor_id = s.doctor_id OR ap.doctor_employee_id = s.doctor_employee_id
                       OR ap.covered_from_doctor_id = s.doctor_id)
                  AND ${CAIRO_DAY('ap.scheduled_at')} = $2::date) AS booked_count,
              (SELECT COUNT(*)::int FROM appointments ap
                WHERE ap.branch_id = s.branch_id AND ap.status = 'booked'
                  AND (ap.doctor_id = s.doctor_id OR ap.doctor_employee_id = s.doctor_employee_id)
                  AND ${CAIRO_DAY('ap.scheduled_at')} = $2::date) AS orphaned_count
         FROM clinic_schedules s
         LEFT JOIN users u ON u.id = s.doctor_id
         LEFT JOIN employees e ON e.id = s.doctor_employee_id
         LEFT JOIN clinic_absences a ON a.schedule_id = s.id AND a.absence_date = $2::date AND a.status = 'active'
         LEFT JOIN users cu ON cu.id = a.covering_doctor_id
        WHERE s.branch_id = $1 AND s.is_active = true AND s.weekday = EXTRACT(ISODOW FROM $2::date)::int
        ORDER BY s.start_time, s.specialty, COALESCE(u.full_name, e.full_name)`, [branchOf(user), date]);
    return rows.map((r) => ({
      ...rowToSchedule(r),
      date,
      status: !r.absence_id ? 'normal' : r.covering_doctor_id && !r.doctor_employee_id ? 'covered' : 'absent',
      absenceId: r.absence_id ? Number(r.absence_id) : null,
      absenceReason: r.absence_reason,
      coveringDoctorId: r.covering_doctor_id,
      coveringDoctorName: r.cover_name,
      bookedCount: r.booked_count,
      // booked patients still assigned to an absent doctor with nobody covering
      needsAction: r.absence_id && !r.covering_doctor_id ? r.orphaned_count : 0
    }));
  });
}

/**
 * What the reception needs when it picks a clinic: for each of the next N Cairo days, the
 * doctors running that specialty (own clinic or covering an absent colleague) and who is absent.
 * One query for the whole window. Days with no clinic come back with an empty list.
 */
async function upcoming({ specialty = null, from = null, days = 7 } = {}, user) {
  requireDb();
  const span = Math.min(Math.max(parseInt(days, 10) || 7, 1), 14);
  return withUserContext(user, async (client) => {
    const { rows } = await client.query(
      `SELECT to_char(d.day, 'YYYY-MM-DD') AS day, s.id AS schedule_id, s.doctor_id, s.doctor_employee_id, s.specialty, s.clinic_name, s.room,
              s.start_time, s.end_time, s.slot_minutes, COALESCE(u.full_name, e.full_name) AS doctor_name,
              a.id AS absence_id, a.covering_doctor_id, cu.full_name AS cover_name,
              (d.day = (NOW() AT TIME ZONE 'Africa/Cairo')::date
                 AND s.end_time <= (NOW() AT TIME ZONE 'Africa/Cairo')::time) AS ended
         FROM (SELECT (COALESCE($2::date, (NOW() AT TIME ZONE 'Africa/Cairo')::date) + n) AS day
                 FROM generate_series(0, $3::int - 1) AS n) d
         LEFT JOIN clinic_schedules s
                ON s.branch_id = $1 AND s.is_active = true
               AND s.weekday = EXTRACT(ISODOW FROM d.day)::int
               AND ($4::text IS NULL OR s.specialty = $4)
         LEFT JOIN users u ON u.id = s.doctor_id
         LEFT JOIN employees e ON e.id = s.doctor_employee_id
         LEFT JOIN clinic_absences a ON a.schedule_id = s.id AND a.absence_date = d.day AND a.status = 'active'
         LEFT JOIN users cu ON cu.id = a.covering_doctor_id
        ORDER BY d.day, s.start_time, COALESCE(u.full_name, e.full_name)`,
      [branchOf(user), from, span, specialty || null]);
    const byDay = new Map();
    for (const r of rows) {
      if (!byDay.has(r.day)) byDay.set(r.day, { date: r.day, clinics: [] });
      if (!r.schedule_id) continue;
      byDay.get(r.day).clinics.push({
        scheduleId: r.schedule_id, doctorId: r.doctor_id, doctorEmployeeId: r.doctor_employee_id || null,
        doctorType: r.doctor_employee_id ? 'employee' : 'user', doctorName: r.doctor_name, specialty: r.specialty,
        clinicName: r.clinic_name, room: r.room, startTime: hhmm(r.start_time), endTime: hhmm(r.end_time),
        status: !r.absence_id ? 'normal' : r.covering_doctor_id && !r.doctor_employee_id ? 'covered' : 'absent',
        coveringDoctorId: r.covering_doctor_id, coveringDoctorName: r.cover_name, ended: !!r.ended
      });
    }
    return [...byDay.values()];
  });
}

/** The active absence (if any) for a doctor on a Cairo day, with the cover's name. */
async function absenceForDoctor(client, doctorId, date) {
  const { rows } = await client.query(
    `SELECT a.id, a.covering_doctor_id, cu.full_name AS cover_name
       FROM clinic_absences a
       JOIN clinic_schedules s ON s.id = a.schedule_id
       LEFT JOIN users cu ON cu.id = a.covering_doctor_id
      WHERE s.doctor_id = $1 AND a.absence_date = $2::date AND a.status = 'active'`, [doctorId, date]);
  return rows[0] || null;
}

async function absenceForEmployee(client, employeeId, date) {
  const { rows } = await client.query(
    `SELECT a.id, a.covering_doctor_id, cu.full_name AS cover_name
       FROM clinic_absences a
       JOIN clinic_schedules s ON s.id = a.schedule_id
       LEFT JOIN users cu ON cu.id = a.covering_doctor_id
      WHERE s.doctor_employee_id = $1 AND a.absence_date = $2::date AND a.status = 'active'`, [employeeId, date]);
  return rows[0] || null;
}

/**
 * Hand booked appointments of one Cairo day from one doctor to another.
 * original = the absent doctor; covered_from_doctor_id keeps pointing at him so a later
 * change of cover, or restoring him, moves exactly these appointments.
 */
async function moveAppointments(client, { from, to, original, date, branchId, onlyCovered = false }) {
  try {
    const res = await client.query(
      `UPDATE appointments
          SET doctor_id = $2, covered_from_doctor_id = $3, updated_at = NOW()
        WHERE doctor_id = $1 AND status = 'booked' AND branch_id = $5
          AND ${CAIRO_DAY('scheduled_at')} = $4::date
          AND ($6::boolean = false OR covered_from_doctor_id = $3)`,
      [from, to, original, date, branchId, onlyCovered]);
    return res.rowCount;
  } catch (err) {
    if (err.code === '23P01') {
      throw new AppError(ErrorCodes.CONFLICT, 'للبديل مواعيد في نفس الأوقات، اختر بديلاً آخر', 409);
    }
    throw err;
  }
}

async function loadAbsence(client, absenceId, user) {
  const { rows } = await client.query(
    `SELECT a.*, s.doctor_id, s.doctor_employee_id, s.weekday, s.specialty FROM clinic_absences a
       JOIN clinic_schedules s ON s.id = a.schedule_id
      WHERE a.id = $1 AND a.branch_id = $2 FOR UPDATE OF a`, [absenceId, branchOf(user)]);
  const row = rows[0];
  if (!row) throw new AppError(ErrorCodes.NOT_FOUND, 'سجل الغياب غير موجود', 404);
  if (row.status !== 'active') throw new AppError(ErrorCodes.CONFLICT, 'تم إلغاء هذا الغياب بالفعل', 409);
  return row;
}

async function applyCover(client, absence, coveringDoctorId, user) {
  if (absence.doctor_employee_id) {
    throw new AppError(ErrorCodes.CONFLICT, 'التغطية الآلية لمواعيد هذا الطبيب غير متاحة؛ تواصل مع المرضى أو أعد جدولة مواعيدهم يدويًا', 409);
  }
  if (coveringDoctorId === absence.doctor_id) {
    throw new AppError(ErrorCodes.VALIDATION_ERROR, 'البديل لازم يكون دكتور غير الغائب', 400, { fields: ['coveringDoctorId'] });
  }
  const cover = await assertDoctor(client, coveringDoctorId, 'الدكتور البديل غير موجود');
  const date = absence.absence_date_text;
  // The cover must be free that day: no clinic of his own (unless he is absent from it too)
  const own = await client.query(
    `SELECT 1 FROM clinic_schedules s
      WHERE s.doctor_id = $1 AND s.is_active = true AND s.weekday = EXTRACT(ISODOW FROM $2::date)::int
        AND NOT EXISTS (SELECT 1 FROM clinic_absences a WHERE a.schedule_id = s.id AND a.absence_date = $2::date AND a.status = 'active')`,
    [coveringDoctorId, date]);
  if (own.rows[0]) {
    throw new AppError(ErrorCodes.CONFLICT, 'هذا الدكتور عنده عيادة في نفس اليوم، اختر بديلاً غير مرتبط', 409);
  }
  const previous = absence.covering_doctor_id;
  try {
    await client.query(
      'UPDATE clinic_absences SET covering_doctor_id = $2, updated_at = NOW() WHERE id = $1', [absence.id, coveringDoctorId]);
  } catch (err) {
    if (err.code === '23505' && err.constraint === 'uq_clinic_cover_day') {
      throw new AppError(ErrorCodes.CONFLICT, 'هذا الدكتور مكلّف بتغطية عيادة أخرى في نفس اليوم', 409);
    }
    throw err;
  }
  // Appointments of the absent doctor go to the cover; if the cover changes, they move on again
  const ctx = { original: absence.doctor_id, date, branchId: branchOf(user) };
  const moved = await moveAppointments(client, { ...ctx, from: absence.doctor_id, to: coveringDoctorId });
  const movedAgain = previous && previous !== coveringDoctorId
    ? await moveAppointments(client, { ...ctx, from: previous, to: coveringDoctorId, onlyCovered: true })
    : 0;
  return { cover, moved: moved + movedAgain };
}

async function recordAbsence({ scheduleId, date, reason = null, coveringDoctorId = null }, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const sch = await client.query(
      `SELECT s.*, ($2::date < (NOW() AT TIME ZONE 'Africa/Cairo')::date) AS in_past,
              (EXTRACT(ISODOW FROM $2::date)::int = s.weekday) AS weekday_ok
         FROM clinic_schedules s WHERE s.id = $1 AND s.branch_id = $3 AND s.is_active = true`,
      [scheduleId, date, branchOf(user)]);
    const s = sch.rows[0];
    if (!s) throw new AppError(ErrorCodes.NOT_FOUND, 'الجدول غير موجود', 404);
    if (s.in_past) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'لا يمكن تسجيل غياب في يوم سابق', 400, { fields: ['date'] });
    if (!s.weekday_ok) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'التاريخ لا يوافق يوم العيادة في الجدول', 400, { fields: ['date'] });
    if (s.doctor_employee_id && coveringDoctorId) {
      throw new AppError(ErrorCodes.CONFLICT, 'التغطية الآلية لمواعيد هذا الطبيب غير متاحة؛ سجّل الغياب بدون بديل ثم عالج المواعيد يدويًا', 409);
    }
    let created;
    try {
      created = await client.query(
        `INSERT INTO clinic_absences (branch_id, schedule_id, absence_date, reason, created_by)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`, [branchOf(user), scheduleId, date, reason, userId(user)]);
    } catch (err) {
      if (err.code === '23505' && err.constraint === 'uq_clinic_absence_day') {
        throw new AppError(ErrorCodes.CONFLICT, 'الغياب مسجل بالفعل لهذا اليوم، عدّل البديل بدل التسجيل مرة ثانية', 409);
      }
      throw err;
    }
    const absence = { ...created.rows[0], doctor_id: s.doctor_id, doctor_employee_id: s.doctor_employee_id, absence_date_text: date };
    let moved = 0;
    let coverName = null;
    if (coveringDoctorId) {
      const applied = await applyCover(client, absence, coveringDoctorId, user);
      moved = applied.moved;
      coverName = applied.cover.full_name;
    }
    const affected = await client.query(
      `SELECT COUNT(*)::int AS n FROM appointments
        WHERE branch_id = $1 AND status = 'booked'
          AND (doctor_id = $2 OR doctor_employee_id = $3)
          AND ${CAIRO_DAY('scheduled_at')} = $4::date`, [branchOf(user), s.doctor_id, s.doctor_employee_id, date]);
    await audit.record(client, { user, action: 'clinic_absence.record', entity: 'clinic_absence', entityId: absence.id,
      after: { scheduleId, date, reason, doctorId: s.doctor_id, doctorEmployeeId: s.doctor_employee_id, coveringDoctorId, movedAppointments: moved } });
    await outbox.enqueue(client, DomainEvents.CLINIC_ABSENCE_RECORDED, {
      absenceId: Number(absence.id), scheduleId, date, doctorId: s.doctor_id, doctorEmployeeId: s.doctor_employee_id, coveringDoctorId,
      specialty: s.specialty, branchId: branchOf(user) });
    return { id: Number(absence.id), scheduleId, date, reason, doctorId: s.doctor_id, doctorEmployeeId: s.doctor_employee_id || null,
      doctorType: s.doctor_employee_id ? 'employee' : 'user', coveringDoctorId, coveringDoctorName: coverName,
      movedAppointments: moved, needsAction: affected.rows[0].n };
  }, user);
  outbox.notify();
  return result;
}

async function assignCover(absenceId, coveringDoctorId, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const absence = await loadAbsence(client, absenceId, user);
    const d = await client.query('SELECT to_char($1::date, \'YYYY-MM-DD\') AS d', [absence.absence_date]);
    absence.absence_date_text = d.rows[0].d;
    const before = { coveringDoctorId: absence.covering_doctor_id };
    const applied = await applyCover(client, absence, coveringDoctorId, user);
    await audit.record(client, { user, action: 'clinic_absence.cover', entity: 'clinic_absence', entityId: absenceId,
      before, after: { coveringDoctorId, movedAppointments: applied.moved } });
    await outbox.enqueue(client, DomainEvents.CLINIC_COVER_ASSIGNED, {
      absenceId, date: absence.absence_date_text, doctorId: absence.doctor_id, coveringDoctorId,
      specialty: absence.specialty, branchId: branchOf(user) });
    return { id: absenceId, coveringDoctorId, coveringDoctorName: applied.cover.full_name, movedAppointments: applied.moved };
  }, user);
  outbox.notify();
  return result;
}

/** The doctor is back after all: remove the absence and hand the appointments back. */
async function restore(absenceId, user) {
  requireDb();
  const result = await withTransaction(async (client) => {
    const absence = await loadAbsence(client, absenceId, user);
    const d = await client.query('SELECT to_char($1::date, \'YYYY-MM-DD\') AS d', [absence.absence_date]);
    const date = d.rows[0].d;
    let moved = 0;
    if (absence.covering_doctor_id) {
      try {
        const res = await client.query(
          `UPDATE appointments SET doctor_id = $1, covered_from_doctor_id = NULL, updated_at = NOW()
            WHERE doctor_id = $2 AND covered_from_doctor_id = $1 AND status = 'booked'
              AND ${CAIRO_DAY('scheduled_at')} = $3::date`, [absence.doctor_id, absence.covering_doctor_id, date]);
        moved = res.rowCount;
      } catch (err) {
        if (err.code === '23P01') throw new AppError(ErrorCodes.CONFLICT, 'تعذر إرجاع المواعيد للدكتور الأصلي لوجود تعارض في الأوقات', 409);
        throw err;
      }
    }
    await client.query("UPDATE clinic_absences SET status = 'restored', updated_at = NOW() WHERE id = $1", [absenceId]);
    await audit.record(client, { user, action: 'clinic_absence.restore', entity: 'clinic_absence', entityId: absenceId,
      before: { coveringDoctorId: absence.covering_doctor_id }, after: { restored: true, movedBack: moved } });
    await outbox.enqueue(client, DomainEvents.CLINIC_ABSENCE_RESTORED, {
      absenceId, date, doctorId: absence.doctor_id, coveringDoctorId: absence.covering_doctor_id,
      specialty: absence.specialty, branchId: branchOf(user) });
    return { id: absenceId, restored: true, movedBack: moved };
  }, user);
  outbox.notify();
  return result;
}

/** Hours that apply to a doctor on a date: his own clinic, the clinic he covers, or none. */
async function sessionFor(client, doctorId, date) {
  const own = await client.query(
    `SELECT s.start_time, s.end_time, s.slot_minutes,
            EXISTS (SELECT 1 FROM clinic_absences a WHERE a.schedule_id = s.id AND a.absence_date = $2::date AND a.status = 'active') AS absent
       FROM clinic_schedules s
      WHERE s.doctor_id = $1 AND s.is_active = true AND s.weekday = EXTRACT(ISODOW FROM $2::date)::int`, [doctorId, date]);
  if (own.rows[0]) return { kind: own.rows[0].absent ? 'absent' : 'own', ...own.rows[0] };
  const cover = await client.query(
    `SELECT s.start_time, s.end_time, s.slot_minutes
       FROM clinic_absences a JOIN clinic_schedules s ON s.id = a.schedule_id
      WHERE a.covering_doctor_id = $1 AND a.absence_date = $2::date AND a.status = 'active'`, [doctorId, date]);
  if (cover.rows[0]) return { kind: 'cover', ...cover.rows[0] };
  return null;
}

async function sessionForEmployee(client, employeeId, date) {
  const own = await client.query(
    `SELECT s.start_time, s.end_time, s.slot_minutes,
            EXISTS (SELECT 1 FROM clinic_absences a WHERE a.schedule_id = s.id AND a.absence_date = $2::date AND a.status = 'active') AS absent
       FROM clinic_schedules s
      WHERE s.doctor_employee_id = $1 AND s.is_active = true AND s.weekday = EXTRACT(ISODOW FROM $2::date)::int`, [employeeId, date]);
  if (own.rows[0]) return { kind: own.rows[0].absent ? 'absent' : 'own', ...own.rows[0] };
  return null;
}

const todayCairo = async (client) =>
  (await client.query("SELECT to_char((NOW() AT TIME ZONE 'Africa/Cairo')::date, 'YYYY-MM-DD') AS d")).rows[0].d;

const SUBSTITUTE_REASONS = {
  absent_doctor: 'هو الدكتور الغائب',
  other_specialty: 'ليس من نفس التخصص',
  own_clinic: 'عنده عيادة في نفس اليوم',
  covering_other: 'مكلّف بتغطية عيادة أخرى في نفس اليوم'
};

/**
 * Doctors the reception may offer as a substitute for a specialty on a Cairo day.
 * Same rules as applyCover (active doctor, no clinic of his own that day, not already covering
 * another clinic) plus the specialty. Doctors who cannot be chosen come back with the reason.
 */
async function substitutes({ specialty, date = null, absentDoctorId = null }, user) {
  requireDb();
  return withUserContext(user, async (client) => {
    const day = date || await todayCairo(client);
    const { rows } = await client.query(
      `SELECT u.id, u.full_name, COALESCE(u.specialties, ARRAY[]::text[]) AS specialties,
              ($3::int IS NOT NULL AND u.id = $3::int) AS is_absent,
              EXISTS (SELECT 1 FROM clinic_schedules s
                       WHERE s.doctor_id = u.id AND s.branch_id = $1 AND s.is_active = true
                         AND s.weekday = EXTRACT(ISODOW FROM $2::date)::int
                         AND NOT EXISTS (SELECT 1 FROM clinic_absences a WHERE a.schedule_id = s.id
                                          AND a.absence_date = $2::date AND a.status = 'active')) AS has_clinic,
              EXISTS (SELECT 1 FROM clinic_absences a WHERE a.covering_doctor_id = u.id AND a.branch_id = $1
                       AND a.absence_date = $2::date AND a.status = 'active') AS covers_other
         FROM users u
        WHERE u.is_active = true AND 'doctor' = ANY(u.roles)
        ORDER BY u.full_name`, [branchOf(user), day, absentDoctorId]);
    return {
      date: day,
      doctors: rows.map((r) => {
        const code = r.is_absent ? 'absent_doctor'
          : specialty && !r.specialties.includes(specialty) ? 'other_specialty'
            : r.has_clinic ? 'own_clinic'
              : r.covers_other ? 'covering_other' : null;
        return { id: r.id, fullName: r.full_name, eligible: !code, reasonCode: code, reason: code ? SUBSTITUTE_REASONS[code] : null };
      })
    };
  });
}

/**
 * Reception: cover a clinic with a substitute for TODAY only. Records the absence of the clinic's
 * doctor for today (or changes the cover of an absence already recorded), which hands every
 * booked appointment of today to the substitute; patients who register afterwards see him too.
 * A reason is mandatory. Other days and long absences stay with schedule:override.
 */
async function coverToday({ scheduleId, coveringDoctorId, reason }, user) {
  requireDb();
  const why = String(reason || '').trim();
  if (why.length < 3) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'سبب الغياب مطلوب', 400, { fields: ['reason'] });
  const { date, existing } = await withUserContext(user, async (client) => {
    const day = await todayCairo(client);
    const sch = await client.query(
      `SELECT s.specialty, s.doctor_id, (EXTRACT(ISODOW FROM $2::date)::int = s.weekday) AS today_ok
         FROM clinic_schedules s WHERE s.id = $1 AND s.branch_id = $3 AND s.is_active = true`, [scheduleId, day, branchOf(user)]);
    const s = sch.rows[0];
    if (!s) throw new AppError(ErrorCodes.NOT_FOUND, 'الجدول غير موجود', 404);
    if (!s.today_ok) throw new AppError(ErrorCodes.VALIDATION_ERROR, 'هذه العيادة لا تعمل اليوم', 400);
    const list = await substitutes({ specialty: s.specialty, date: day, absentDoctorId: s.doctor_id }, user);
    const pick = list.doctors.find((d) => d.id === coveringDoctorId);
    if (!pick) throw new AppError(ErrorCodes.NOT_FOUND, 'الدكتور البديل غير موجود', 404);
    if (!pick.eligible) throw new AppError(ErrorCodes.CONFLICT, `لا يصلح كبديل: ${pick.reason}`, 409, { reasonCode: pick.reasonCode });
    const ab = await client.query(
      "SELECT id, covering_doctor_id FROM clinic_absences WHERE schedule_id = $1 AND absence_date = $2::date AND status = 'active'", [scheduleId, day]);
    return { date: day, existing: ab.rows[0] ? { id: Number(ab.rows[0].id), coveringDoctorId: ab.rows[0].covering_doctor_id } : null };
  });
  const result = existing
    ? await assignCover(existing.id, coveringDoctorId, user)
    : await recordAbsence({ scheduleId, date, reason: why, coveringDoctorId }, user);
  await withTransaction(async (client) => {
    await audit.record(client, { user, action: 'clinic_absence.cover_today', entity: 'clinic_absence', entityId: result.id,
      before: existing ? { coveringDoctorId: existing.coveringDoctorId } : null,
      after: { scheduleId, date, reason: why, coveringDoctorId, movedAppointments: result.movedAppointments } });
  }, user);
  return { absenceId: result.id, date, coveringDoctorId, coveringDoctorName: result.coveringDoctorName, movedAppointments: result.movedAppointments };
}

module.exports = {
  listSchedules, createSchedule, updateSchedule, dayView, upcoming,
  recordAbsence, assignCover, restore, substitutes, coverToday, absenceForDoctor, absenceForEmployee, sessionFor, sessionForEmployee
};
