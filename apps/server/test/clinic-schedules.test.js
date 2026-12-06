/**
 * Clinic schedules: weekly template, one-day absence, cover doctor, appointment hand-over.
 * Needs an empty, migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
let server; let base;
const tok = {}; const id = {};

async function call(path, body, token, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (u) => (await call('/api/auth/login', { username: u, password })).body.token;

const dayAhead = (n) => new Date(Date.now() + n * 86400000).toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
const isoWeekday = (day) => new Date(`${day}T12:00:00Z`).getUTCDay() || 7;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const users = [['cs_admin', 'super_admin'], ['cs_sup', 'reception_supervisor'], ['cs_desk', 'reception'],
    ['cs_a', 'doctor'], ['cs_b', 'doctor'], ['cs_c', 'doctor'], ['cs_d', 'doctor']];
  for (const [username, role] of users) await auth.createUser({ username, password, fullName: username, roles: [role] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [username] of users) tok[username] = await login(username);
  const { rows } = await getPool().query("SELECT id, username FROM users WHERE username LIKE 'cs\\_%'");
  for (const r of rows) id[r.username] = r.id;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

const day = dayAhead(3);
const weekday = isoWeekday(day);
let scheduleA; let patient; let hrDoctor; let hrSchedule; let hrAppointment;
const apptAt = (doctorId, time = '09:00:00Z', patientId = patient) =>
  call('/api/appointments', { patientId, specialty: 'باطنة', doctorId, scheduledAt: `${day}T${time}`, durationMin: 20 }, tok.cs_admin);

test('only managers create schedules; one clinic per doctor per day', async () => {
  const body = { doctorId: id.cs_a, specialty: 'باطنة', clinicName: 'العيادة الباطنية', room: '101', weekday, startTime: '10:00', endTime: '14:00', slotMinutes: 20 };
  assert.equal((await call('/api/clinic-schedules', body, tok.cs_desk)).status, 403);
  assert.equal((await call('/api/clinic-schedules', body, tok.cs_sup)).status, 403, 'supervisor overrides but does not edit templates');
  const created = await call('/api/clinic-schedules', body, tok.cs_admin);
  assert.equal(created.status, 201);
  scheduleA = created.body;
  assert.equal(scheduleA.startTime, '10:00');

  const again = await call('/api/clinic-schedules', { ...body, specialty: 'أطفال' }, tok.cs_admin);
  assert.equal(again.status, 409, 'same doctor, same weekday');
  const bad = await call('/api/clinic-schedules', { ...body, weekday: (weekday % 7) + 1, startTime: '15:00', endTime: '14:00' }, tok.cs_admin);
  assert.equal(bad.status, 400, 'end must be after start');
  const notDoctor = await call('/api/clinic-schedules', { ...body, doctorId: id.cs_desk }, tok.cs_admin);
  assert.equal(notDoctor.status, 404);

  // B has a clinic the same day (so B cannot cover); C and D are free
  const b = await call('/api/clinic-schedules', { ...body, doctorId: id.cs_b, specialty: 'أطفال', clinicName: 'الأطفال', room: '102' }, tok.cs_admin);
  assert.equal(b.status, 201);
});

test('HR physicians without user accounts appear in the clinic schedule directory and can be scheduled', async () => {
  const invalid = await call('/api/hr/employees', {
    employeeCode: `HR-NOSPEC-${Date.now()}`, fullName: 'طبيب بلا تخصص', isDoctor: true
  }, tok.cs_admin);
  assert.equal(invalid.status, 400);
  const created = await call('/api/hr/employees', {
    employeeCode: `HR-DOC-${Date.now()}`, fullName: 'طبيب HR بدون حساب', department: 'جلدية', jobTitle: 'طبيب',
    isDoctor: true, specialties: ['جلدية']
  }, tok.cs_admin);
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.isDoctor, true);
  assert.deepEqual(created.body.specialties, ['جلدية']);
  assert.deepEqual(created.body.specialtyCodes, ['DERMATOLOGY']);
  const assignments = await getPool().query(
    `SELECT source_column, specialty_code, is_primary FROM employee_specialty_assignments
      WHERE employee_id = $1 ORDER BY source_column`, [created.body.id]);
  assert.deepEqual(assignments.rows, [
    { source_column: 'department', specialty_code: 'DERMATOLOGY', is_primary: true },
    { source_column: 'specialties', specialty_code: 'DERMATOLOGY', is_primary: false }
  ]);

  const directory = await call('/api/hr/doctors', null, tok.cs_admin);
  assert.equal(directory.status, 200);
  assert.ok(directory.body.some((d) => d.employeeId === created.body.id && d.doctorType === 'employee'));
  assert.deepEqual(directory.body.find((d) => d.employeeId === created.body.id).specialtyCodes, ['DERMATOLOGY']);

  const createdSchedule = await call('/api/clinic-schedules', {
    doctorEmployeeId: created.body.id, specialty: 'جلدية', weekday,
    startTime: '09:00', endTime: '12:00', slotMinutes: 15
  }, tok.cs_admin);
  assert.equal(createdSchedule.status, 201, JSON.stringify(createdSchedule.body));
  assert.equal(createdSchedule.body.doctorEmployeeId, created.body.id);
  assert.equal(createdSchedule.body.doctorName, created.body.fullName);

  const dayView = await call(`/api/clinic-schedules/day?date=${day}`, null, tok.cs_admin);
  assert.ok(dayView.body.some((s) => s.doctorEmployeeId === created.body.id));
  const wrongSpecialty = await call('/api/clinic-schedules', {
    doctorEmployeeId: created.body.id, specialty: 'باطنة', weekday: (weekday % 7) + 1,
    startTime: '09:00', endTime: '12:00'
  }, tok.cs_admin);
  assert.equal(wrongSpecialty.status, 400);

  hrDoctor = created.body;
  hrSchedule = createdSchedule.body;
  const hrSlots = await call(`/api/appointments/availability?doctorEmployeeId=${hrDoctor.id}&specialty=${encodeURIComponent('جلدية')}&date=${day}`, null, tok.cs_admin);
  assert.equal(hrSlots.status, 200);
  assert.equal(hrSlots.body.length, 12);
  const otherSpecialtySlots = await call(`/api/appointments/availability?doctorEmployeeId=${hrDoctor.id}&specialty=${encodeURIComponent('باطنة')}&date=${day}`, null, tok.cs_admin);
  assert.equal(otherSpecialtySlots.status, 200, 'active HR doctors remain selectable when their specialty profile is incomplete or differs');
  assert.equal(otherSpecialtySlots.body.length, 12, 'the clinic schedule still determines the available hours');
  const p = await call('/api/patients', { fullName: 'مريض طبيب HR', phone: `011${String(Date.now()).slice(-8)}` }, tok.cs_admin);
  const hrSlot = hrSlots.body[0];
  const booked = await call('/api/appointments', { patientId: p.body.id, specialty: 'جلدية', doctorEmployeeId: hrDoctor.id,
    scheduledAt: hrSlot.startsAt, durationMin: 15 }, tok.cs_admin);
  assert.equal(booked.status, 201, JSON.stringify(booked.body));
  hrAppointment = booked.body;
  assert.equal(hrAppointment.doctorEmployeeId, hrDoctor.id);
  const againPatient = await call('/api/patients', { fullName: 'مريض تعارض HR', phone: `012${String(Date.now()).slice(-8)}` }, tok.cs_admin);
  const overlap = await call('/api/appointments', { patientId: againPatient.body.id, specialty: 'جلدية', doctorEmployeeId: hrDoctor.id,
    scheduledAt: hrSlot.startsAt, durationMin: 15 }, tok.cs_admin);
  assert.equal(overlap.status, 409, 'database exclusion prevents overlapping employee appointments');
  const listed = await call(`/api/appointments?date=${day}&doctorEmployeeId=${hrDoctor.id}`, null, tok.cs_admin);
  assert.ok(listed.body.some((a) => a.id === hrAppointment.id && a.doctorName === hrDoctor.fullName));
  const changedSpecialty = await call(`/api/appointments/${hrAppointment.id}`, { specialty: 'باطنة' }, tok.cs_admin, 'PATCH');
  assert.equal(changedSpecialty.status, 200, JSON.stringify(changedSpecialty.body));
  assert.equal(changedSpecialty.body.doctorEmployeeId, hrDoctor.id, 'changing specialty preserves the HR physician link');
  assert.equal(changedSpecialty.body.specialty, 'باطنة');
  const rescheduled = await call(`/api/appointments/${hrAppointment.id}`, { scheduledAt: hrSlots.body[1].startsAt }, tok.cs_admin, 'PATCH');
  assert.equal(rescheduled.status, 200, JSON.stringify(rescheduled.body));
  assert.equal(rescheduled.body.doctorEmployeeId, hrDoctor.id, 'rescheduling keeps the HR provider type and ID');
  const visit = await call('/api/visits', { patientId: p.body.id, specialty: 'جلدية', doctorEmployeeId: hrDoctor.id }, tok.cs_admin);
  assert.equal(visit.status, 201, JSON.stringify(visit.body));
  const visitRecord = await call(`/api/visits/${visit.body.id}`, null, tok.cs_admin);
  assert.equal(visitRecord.body.doctorEmployeeId, hrDoctor.id);
  assert.equal(visitRecord.body.doctorName, hrDoctor.fullName);
});



test('checking in an HR appointment creates a visit linked to the employee doctor', async (t) => {
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Cairo' });
  const nowParts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Africa/Cairo', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date()).split(':').map(Number);
  const nowMin = nowParts[0] * 60 + nowParts[1];
  const startMin = Math.max(9 * 60, Math.ceil((nowMin + 10) / 15) * 15);
  if (startMin + 45 > 17 * 60) { t.skip('Current time is too late to create a same-day test appointment'); return; }
  const hhmm = (mins) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
  const schedule = await call('/api/clinic-schedules', { doctorEmployeeId: hrDoctor.id, specialty: 'جلدية',
    weekday: isoWeekday(today), startTime: hhmm(startMin), endTime: hhmm(startMin + 45), slotMinutes: 15 }, tok.cs_admin);
  assert.equal(schedule.status, 201, JSON.stringify(schedule.body));
  const available = await call(`/api/appointments/availability?doctorEmployeeId=${hrDoctor.id}&specialty=${encodeURIComponent('جلدية')}&date=${today}`, null, tok.cs_admin);
  const slot = available.body.find((x) => x.status === 'free' && new Date(x.startsAt).getTime() > Date.now() + 5 * 60000);
  assert.ok(slot, JSON.stringify(available.body));
  const p = await call('/api/patients', { fullName: 'مريض وصول HR', phone: `013${String(Date.now()).slice(-8)}` }, tok.cs_admin);
  const booked = await call('/api/appointments', { patientId: p.body.id, specialty: 'جلدية', doctorEmployeeId: hrDoctor.id,
    scheduledAt: slot.startsAt, durationMin: 15 }, tok.cs_admin);
  assert.equal(booked.status, 201, JSON.stringify(booked.body));
  const checked = await call(`/api/appointments/${booked.body.id}/check-in`, {}, tok.cs_admin);
  assert.equal(checked.status, 200, JSON.stringify(checked.body));
  const visit = await call(`/api/visits/${checked.body.visitId}`, null, tok.cs_admin);
  assert.equal(visit.body.doctorEmployeeId, hrDoctor.id);
  assert.equal(visit.body.doctorName, hrDoctor.fullName);
});

test('HR absences do not claim appointments were handed to a cover', async () => {
  const record = await call('/api/clinic-absences', { scheduleId: hrSchedule.id, date: day, reason: 'غياب طبيب HR' }, tok.cs_sup);
  assert.equal(record.status, 201, JSON.stringify(record.body));
  assert.equal(record.body.movedAppointments, 0);
  assert.ok(record.body.needsAction >= 1);
  assert.equal((await call(`/api/clinic-absences/${record.body.id}/cover`, { coveringDoctorId: id.cs_c }, tok.cs_sup)).status, 409);
  const view = await call(`/api/clinic-schedules/day?date=${day}`, null, tok.cs_sup);
  const hrRow = view.body.find((r) => r.doctorEmployeeId === hrDoctor.id);
  assert.equal(hrRow.status, 'absent');
  assert.ok(hrRow.needsAction >= 1);
  assert.equal(hrRow.bookedCount >= 1, true);
  const blocked = await call('/api/appointments', { patientId: (await call('/api/patients', { fullName: 'مريض بعد الغياب', phone: `014${String(Date.now()).slice(-8)}` }, tok.cs_admin)).body.id,
    specialty: 'جلدية', doctorEmployeeId: hrDoctor.id, scheduledAt: `${day}T08:00:00Z` }, tok.cs_admin);
  assert.equal(blocked.status, 409, 'an absent HR physician cannot receive new bookings');
  assert.deepEqual((await call(`/api/appointments/availability?doctorEmployeeId=${hrDoctor.id}&specialty=${encodeURIComponent('جلدية')}&date=${day}`, null, tok.cs_admin)).body, []);
});

test('availability follows the schedule hours', async () => {
  const slots = await call(`/api/appointments/availability?doctorId=${id.cs_a}&date=${day}`, null, tok.cs_admin);
  assert.equal(slots.body.length, 12, '10:00-14:00 in 20 minute slots');
  const noSchedule = await call(`/api/appointments/availability?doctorId=${id.cs_c}&date=${day}`, null, tok.cs_admin);
  assert.equal(noSchedule.body.length, 32, 'doctors without a schedule keep the 09:00-17:00 default');
});

test('absence with a cover moves booked appointments and blocks new bookings for the absent doctor', async () => {
  patient = (await call('/api/patients', { fullName: 'مريض الغياب', phone: '01055550001' }, tok.cs_admin)).body.id;
  const p2 = (await call('/api/patients', { fullName: 'مريض ثاني', phone: '01055550002' }, tok.cs_admin)).body.id;
  const first = await apptAt(id.cs_a, '09:00:00Z');
  const second = await apptAt(id.cs_a, '10:00:00Z', p2);
  assert.equal(first.status, 201); assert.equal(second.status, 201);

  assert.equal((await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: day, reason: 'ظرف طارئ', coveringDoctorId: id.cs_c }, tok.cs_desk)).status, 403);
  const wrongDay = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: dayAhead(4), coveringDoctorId: id.cs_c }, tok.cs_sup);
  assert.equal(wrongDay.status, 400, 'date must match the clinic weekday');
  const busyCover = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: day, coveringDoctorId: id.cs_b }, tok.cs_sup);
  assert.equal(busyCover.status, 409, 'B has a clinic that day');
  const self = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: day, coveringDoctorId: id.cs_a }, tok.cs_sup);
  assert.equal(self.status, 400);

  const rec = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: day, reason: 'ظرف طارئ', coveringDoctorId: id.cs_c }, tok.cs_sup);
  assert.equal(rec.status, 201);
  assert.equal(rec.body.movedAppointments, 2);
  assert.equal(rec.body.needsAction, 0);

  const { rows } = await getPool().query('SELECT doctor_id, covered_from_doctor_id FROM appointments WHERE id = ANY($1)', [[first.body.id, second.body.id]]);
  assert.ok(rows.every((r) => r.doctor_id === id.cs_c && r.covered_from_doctor_id === id.cs_a));

  const blocked = await apptAt(id.cs_a, '11:00:00Z');
  assert.equal(blocked.status, 409);
  assert.match(blocked.body.error.message, /cs_c/, 'the message names the cover');
  assert.deepEqual((await call(`/api/appointments/availability?doctorId=${id.cs_a}&date=${day}`, null, tok.cs_admin)).body, []);
  const coverSlots = await call(`/api/appointments/availability?doctorId=${id.cs_c}&date=${day}`, null, tok.cs_admin);
  assert.equal(coverSlots.body.length, 12, 'the cover works the covered clinic hours');
  assert.equal(coverSlots.body.filter((s) => s.status === 'booked').length > 0, true);

  const view = (await call(`/api/clinic-schedules/day?date=${day}`, null, tok.cs_desk)).body;
  const rowA = view.find((v) => v.doctorId === id.cs_a);
  assert.equal(rowA.status, 'covered');
  assert.equal(rowA.coveringDoctorName, 'cs_c');
  assert.equal(rowA.bookedCount, 2);
  assert.equal(view.find((v) => v.doctorId === id.cs_b).status, 'normal');

  const dup = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: day }, tok.cs_sup);
  assert.equal(dup.status, 409, 'already recorded');
  scheduleA.absenceId = rec.body.id;
  scheduleA.appointments = [first.body.id, second.body.id];
});

test('changing the cover moves the appointments on; restoring hands them back', async () => {
  const change = await call(`/api/clinic-absences/${scheduleA.absenceId}/cover`, { coveringDoctorId: id.cs_d }, tok.cs_sup);
  assert.equal(change.status, 200);
  assert.equal(change.body.movedAppointments, 2);
  let { rows } = await getPool().query('SELECT doctor_id FROM appointments WHERE id = ANY($1)', [scheduleA.appointments]);
  assert.ok(rows.every((r) => r.doctor_id === id.cs_d));

  const restored = await call(`/api/clinic-absences/${scheduleA.absenceId}/restore`, {}, tok.cs_sup);
  assert.equal(restored.status, 200);
  assert.equal(restored.body.movedBack, 2);
  ({ rows } = await getPool().query('SELECT doctor_id, covered_from_doctor_id FROM appointments WHERE id = ANY($1)', [scheduleA.appointments]));
  assert.ok(rows.every((r) => r.doctor_id === id.cs_a && r.covered_from_doctor_id === null));
  assert.equal((await apptAt(id.cs_a, '11:00:00Z')).status, 201, 'the doctor can be booked again');
  assert.equal((await call(`/api/clinic-absences/${scheduleA.absenceId}/restore`, {}, tok.cs_sup)).status, 409, 'already restored');
});

test('absence without a cover flags the patients, and the cover can be named later', async () => {
  const rec = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: day, reason: 'مرض' }, tok.cs_sup);
  assert.equal(rec.status, 201);
  assert.equal(rec.body.coveringDoctorId, null);
  assert.ok(rec.body.needsAction >= 2, 'booked patients are still waiting for a doctor');
  const row = (await call(`/api/clinic-schedules/day?date=${day}`, null, tok.cs_sup)).body.find((v) => v.doctorId === id.cs_a);
  assert.equal(row.status, 'absent');
  assert.ok(row.needsAction >= 2);

  const cover = await call(`/api/clinic-absences/${rec.body.id}/cover`, { coveringDoctorId: id.cs_c }, tok.cs_sup);
  assert.equal(cover.status, 200);
  assert.ok(cover.body.movedAppointments >= 2);
  const after = (await call(`/api/clinic-schedules/day?date=${day}`, null, tok.cs_sup)).body.find((v) => v.doctorId === id.cs_a);
  assert.equal(after.status, 'covered');
  assert.equal(after.needsAction, 0);
});

test('upcoming days list the doctors of a specialty, with absence and cover, for the reception', async () => {
  // schedule A (cs_a, باطنة) runs on `weekday`, cs_b is أطفال the same day; the previous test left
  // cs_a absent on `day` with cs_c covering
  const spec = encodeURIComponent('باطنة');
  const res = await call(`/api/clinic-schedules/upcoming?specialty=${spec}&days=7`, null, tok.cs_desk);
  assert.equal(res.status, 200);
  assert.equal(res.body.length, 7, 'one entry per day, even days without a clinic');
  const target = res.body.find((d) => d.date === day);
  assert.ok(target, 'the target day is inside the window');
  assert.equal(target.clinics.length, 1, 'only the requested specialty');
  const c = target.clinics[0];
  assert.equal(c.doctorId, id.cs_a);
  assert.equal(c.status, 'covered');
  assert.equal(c.coveringDoctorId, id.cs_c);
  assert.equal(c.startTime, '10:00');
  // the same weekday a week later has the doctor back
  const next = await call(`/api/clinic-schedules/upcoming?specialty=${spec}&from=${dayAhead(10)}&days=1`, null, tok.cs_desk);
  assert.equal(next.body[0].clinics[0].status, 'normal');
  assert.equal((await call('/api/clinic-schedules/upcoming?from=nope', null, tok.cs_desk)).status, 400);
});

test('past days are refused, schedules can be deactivated, every change is audited', async () => {
  const past = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: dayAhead(-7) }, tok.cs_sup);
  assert.equal(past.status, 400);
  assert.equal((await call('/api/clinic-schedules/day?date=nope', null, tok.cs_sup)).status, 400);
  const off = await call(`/api/clinic-schedules/${scheduleA.id}`, { isActive: false }, tok.cs_admin, 'PATCH');
  assert.equal(off.status, 200);
  assert.equal(off.body.isActive, false);
  assert.ok(!(await call('/api/clinic-schedules', null, tok.cs_sup)).body.some((s) => s.id === scheduleA.id));
  const { rows } = await getPool().query("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'clinic_%'");
  const actions = rows.map((r) => r.action);
  for (const a of ['clinic_schedule.create', 'clinic_schedule.update', 'clinic_absence.record', 'clinic_absence.cover', 'clinic_absence.restore']) {
    assert.ok(actions.includes(a), a);
  }
});
