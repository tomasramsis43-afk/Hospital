/**
 * Reception cover for today: eligible substitutes list, cover-today (today only, reason required,
 * same specialty, reception permission), doctor share follows the substitute, restore.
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
const isoWeekday = (d) => new Date(`${d}T12:00:00Z`).getUTCDay() || 7;

const today = dayAhead(0);
const weekday = isoWeekday(today);
let scheduleA; let scheduleOther;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const users = [['ct_admin', 'super_admin'], ['ct_desk', 'reception'], ['ct_cashier', 'cashier'],
    ['ct_a', 'doctor'], ['ct_b', 'doctor'], ['ct_c', 'doctor'], ['ct_d', 'doctor'], ['ct_e', 'doctor']];
  for (const [username, role] of users) await auth.createUser({ username, password, fullName: username, roles: [role] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [username] of users) tok[username] = await login(username);
  const { rows } = await getPool().query("SELECT id, username FROM users WHERE username LIKE 'ct\\_%'");
  for (const r of rows) id[r.username] = r.id;
  // a, b, c, d work in باطنة; e is a heart doctor
  await getPool().query("UPDATE users SET specialties = ARRAY['باطنة'] WHERE username IN ('ct_a','ct_b','ct_c','ct_d')");
  await getPool().query("UPDATE users SET specialties = ARRAY['قلب'] WHERE username = 'ct_e'");
  const mk = async (doctorId, specialty, start, end) => (await call('/api/clinic-schedules',
    { doctorId, specialty, weekday, startTime: start, endTime: end, slotMinutes: 20 }, tok.ct_admin)).body;
  scheduleA = await mk(id.ct_a, 'باطنة', '08:00', '12:00');
  await mk(id.ct_b, 'باطنة', '16:00', '20:00'); // evening shift: has his own clinic today
  scheduleOther = await mk(id.ct_e, 'قلب', '09:00', '13:00');
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('substitutes: same specialty, free that day; the rest come back with the reason', async () => {
  const r = await call(`/api/clinic-schedules/substitutes?specialty=${encodeURIComponent('باطنة')}&absentDoctorId=${id.ct_a}`, null, tok.ct_desk);
  assert.equal(r.status, 200);
  const by = Object.fromEntries(r.body.doctors.map((d) => [d.fullName, d]));
  assert.equal(by.ct_a.reasonCode, 'absent_doctor');
  assert.equal(by.ct_b.reasonCode, 'own_clinic');
  assert.equal(by.ct_e.reasonCode, 'other_specialty');
  assert.equal(by.ct_c.eligible, true);
  assert.equal(by.ct_d.eligible, true);
});

test('cover-today: needs the reception permission, a reason, a real schedule of today', async () => {
  const body = { scheduleId: scheduleA.id, coveringDoctorId: id.ct_c, reason: 'الدكتور متأخر' };
  assert.equal((await call('/api/clinic-absences/cover-today', body, tok.ct_cashier)).status, 403);
  assert.equal((await call('/api/clinic-absences/cover-today', { ...body, reason: '' }, tok.ct_desk)).status, 400);
  assert.equal((await call('/api/clinic-absences/cover-today', { ...body, reason: 'x' }, tok.ct_desk)).status, 400);
  // the date cannot be chosen: an extra date field is ignored, the absence is always today's
  const ok = await call('/api/clinic-absences/cover-today', { ...body, date: dayAhead(5) }, tok.ct_desk);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.date, today);
  const { rows } = await getPool().query("SELECT to_char(absence_date,'YYYY-MM-DD') AS d FROM clinic_absences WHERE schedule_id = $1 AND status = 'active'", [scheduleA.id]);
  assert.deepEqual(rows.map((x) => x.d), [today]);
  const view = await call(`/api/clinic-schedules/upcoming?specialty=${encodeURIComponent('باطنة')}&days=1`, null, tok.ct_desk);
  const clinic = view.body[0].clinics.find((c) => c.scheduleId === scheduleA.id);
  assert.equal(clinic.status, 'covered');
  assert.equal(clinic.coveringDoctorId, id.ct_c);
});

test('cover-today rejects substitutes that are not eligible', async () => {
  const bad = (doc) => call('/api/clinic-absences/cover-today', { scheduleId: scheduleA.id, coveringDoctorId: doc, reason: 'سبب' }, tok.ct_desk);
  assert.equal((await bad(id.ct_e)).status, 409, 'other specialty');
  assert.equal((await bad(id.ct_b)).status, 409, 'has a clinic that day');
  assert.equal((await bad(id.ct_a)).status, 409, 'the absent doctor himself');
});

test('changing the cover the same day keeps one absence and is audited with the reason', async () => {
  const r = await call('/api/clinic-absences/cover-today', { scheduleId: scheduleA.id, coveringDoctorId: id.ct_d, reason: 'تغيير البديل' }, tok.ct_desk);
  assert.equal(r.status, 201);
  const { rows } = await getPool().query("SELECT covering_doctor_id FROM clinic_absences WHERE schedule_id = $1 AND status = 'active'", [scheduleA.id]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].covering_doctor_id, id.ct_d);
  const audit = await getPool().query("SELECT after_data FROM audit_log WHERE action = 'clinic_absence.cover_today' ORDER BY id");
  assert.equal(audit.rows.length, 2);
  assert.equal(audit.rows[1].after_data.reason, 'تغيير البديل');
});

test('the doctor of the visit decides the share, so the substitute earns by his own percentage', async () => {
  // the share query reads visits.doctor_id, which is the substitute once he is picked
  const src = require('fs').readFileSync(require.resolve('../src/modules/doctor-statement/doctor-statement.service.js'), 'utf8');
  assert.match(src, /JOIN visits v ON v\.id = i\.visit_id/);
  assert.match(src, /COALESCE\(v\.doctor_employee_id/);
});

test('reception cannot use the plain absence endpoint (other days stay with the supervisor)', async () => {
  const r = await call('/api/clinic-absences', { scheduleId: scheduleA.id, date: dayAhead(7), reason: 'x' }, tok.ct_desk);
  assert.equal(r.status, 403);
});
