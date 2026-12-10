/**
 * Who performs a procedure and the ER doctor: reception names one doctor per specialty on each
 * procedure line (login account or HR doctor) and the ER doctor with his specialty on the ticket.
 * The invoice, the ticket and the doctor's share follow that choice. Requires a migrated DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Proc-doctor-1234';
let server, base, pool, rTok, eTok, dressing, injection, doctorUser, hrDoctor, sfx;

async function call(path, { method, body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key !== false) headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'), headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const phone = () => `01${String(Date.now() + Math.floor(Math.random() * 1e6)).slice(-9)}`;
const login = async (username) => (await call('/api/auth/login', { body: { username, password } })).body.token;
async function patient() {
  const p = await call('/api/patients', { body: { fullName: 'مريض إجراءات', phone: phone() }, token: rTok });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  return p.body.id;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  sfx = String(Date.now()).slice(-6);
  await pool.query(`INSERT INTO services (code, name_ar, category, specialty, price, branch_id, is_active) VALUES
    ('PD-DRESS', 'غيار جرح', 'procedure', 'جراحة', 100, 1, true), ('PD-INJ', 'حقنة مفصل', 'procedure', 'عظام', 200, 1, true)
    ON CONFLICT DO NOTHING`);
  dressing = (await pool.query("SELECT id FROM services WHERE code = 'PD-DRESS'")).rows[0].id;
  injection = (await pool.query("SELECT id FROM services WHERE code = 'PD-INJ'")).rows[0].id;
  doctorUser = (await auth.createUser({ username: `pd_doc_${sfx}`, password, fullName: 'د. جراح النظام', roles: ['doctor'] })).id;
  await auth.createUser({ username: `pd_rec_${sfx}`, password, fullName: 'PD Reception', roles: ['reception'] });
  hrDoctor = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id, doctor_default_share_percent)
     VALUES ($1, 'د. عظام HR', 'عظام', 'استشاري', true, 1, 40) RETURNING id`, [`PDE${sfx}`])).rows[0].id;
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  rTok = await login(`pd_rec_${sfx}`);
  eTok = rTok;
});

test.after(async () => {
  server.close();
  await pool.end();
});

test('each procedure line keeps its own doctor and specialty', async () => {
  const res = await call('/api/invoices', { token: rTok, body: { patientId: await patient(), items: [
    { serviceId: dressing, quantity: 1, doctorId: doctorUser, doctorSpecialty: 'جراحة' },
    { serviceId: injection, quantity: 1, doctorEmployeeId: hrDoctor, doctorSpecialty: 'عظام' }
  ] } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const full = await call(`/api/invoices/${res.body.id}`, { token: rTok, key: false });
  const [a, b] = full.body.items;
  assert.equal(a.doctorId, doctorUser);
  assert.equal(a.doctorName, 'د. جراح النظام');
  assert.equal(a.doctorSpecialty, 'جراحة');
  assert.equal(b.doctorEmployeeId, hrDoctor);
  assert.equal(b.doctorName, 'د. عظام HR');
  assert.equal(b.doctorSpecialty, 'عظام');
  // The HR doctor earns his share on his own line only
  const shares = await pool.query('SELECT employee_id, share_amount FROM doctor_share_lines WHERE invoice_id = $1', [res.body.id]);
  assert.deepEqual(shares.rows.map((r) => [r.employee_id, Number(r.share_amount)]), [[hrDoctor, 80]]);
});

test('a line cannot name two doctors, nor a doctor who does not exist', async () => {
  const both = await call('/api/invoices', { token: rTok, body: { patientId: await patient(), items: [
    { serviceId: dressing, doctorId: doctorUser, doctorEmployeeId: hrDoctor }] } });
  assert.equal(both.status, 400);
  const ghost = await call('/api/invoices', { token: rTok, body: { patientId: await patient(), items: [
    { serviceId: dressing, doctorId: 2147480000 }] } });
  assert.equal(ghost.status, 400);
});

test('the ER ticket keeps the doctor and specialty chosen at reception', async () => {
  const t = await call('/api/er/tickets', { token: eTok, body: {
    patientId: await patient(), complaint: 'كسر', doctorEmployeeId: hrDoctor, doctorSpecialty: 'عظام' } });
  assert.equal(t.status, 201, JSON.stringify(t.body));
  assert.equal(t.body.doctorEmployeeId, hrDoctor);
  assert.equal(t.body.doctorSpecialty, 'عظام');
  const list = await call('/api/er/tickets?status=active', { token: eTok, key: false });
  const row = list.body.find((x) => x.id === t.body.id);
  assert.equal(row.doctorName, 'د. عظام HR');
  assert.equal(row.doctorSpecialty, 'عظام');

  // Reception can change the doctor while the case is open
  const moved = await call(`/api/er/tickets/${t.body.id}`, { method: 'PATCH', token: eTok, body: { doctorId: doctorUser, doctorSpecialty: 'جراحة' } });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.body.doctorId, doctorUser);
  assert.equal(moved.body.doctorEmployeeId, null);
  assert.equal(moved.body.doctorSpecialty, 'جراحة');

  const bad = await call('/api/er/tickets', { token: eTok, body: { patientId: await patient(), complaint: 'ألم', doctorId: doctorUser, doctorEmployeeId: hrDoctor } });
  assert.equal(bad.status, 400);
});

test('reception sees today at a glance', async () => {
  const before = (await call('/api/invoices/today-summary', { token: rTok, key: false })).body;
  const res = await call('/api/invoices', { token: rTok, body: { patientId: await patient(), items: [
    { serviceId: dressing, quantity: 1, doctorId: doctorUser, doctorSpecialty: 'جراحة' }] } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  const after = await call('/api/invoices/today-summary', { token: rTok, key: false });
  assert.equal(after.status, 200, JSON.stringify(after.body));
  assert.equal(after.body.invoices, before.invoices + 1);
  assert.equal(after.body.mine, before.mine + 1);
  assert.equal(after.body.waitingCashier, before.waitingCashier + 1);
  assert.equal(Number(after.body.billed) - Number(before.billed), 100);
  assert.ok(after.body.newPatients >= 1);
});

test('reception sees which doctors are on shift now, overnight shifts and leave included', async () => {
  const today = "(NOW() AT TIME ZONE 'Africa/Cairo')::date";
  const mk = async (name, start, end) => (await pool.query(
    'INSERT INTO work_shifts (branch_id, name, start_time, end_time) VALUES (1, $1, $2, $3) RETURNING id', [`${name}-${sfx}`, start, end])).rows[0].id;
  const doc = async (name) => (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id)
     VALUES ($1, $2, 'عظام', 'أخصائي', true, 1) RETURNING id`, [`S${name}${sfx}`, name])).rows[0].id;
  const allDay = await mk('allday', '00:00', '23:59');
  const night = await mk('night', '23:59', '23:58');
  const [onToday, onLastNight, tomorrow, onLeave] = [await doc('د. شيفت اليوم'), await doc('د. شيفت الليل'), await doc('د. شيفت بكرة'), await doc('د. في إجازة')];
  await pool.query(`INSERT INTO shift_assignments (employee_id, shift_id, work_date, branch_id) VALUES
    ($1, $5, ${today}, 1), ($2, $6, ${today} - 1, 1), ($3, $5, ${today} + 1, 1), ($4, $5, ${today}, 1)`,
  [onToday, onLastNight, tomorrow, onLeave, allDay, night]);
  await pool.query(`INSERT INTO leave_requests (employee_id, leave_type, start_date, end_date, days, status)
    VALUES ($1, 'annual', ${today}, ${today}, 1, 'approved')`, [onLeave]);
  const res = await call('/api/hr/doctors/on-shift', { token: rTok, key: false });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const ids = res.body.map((d) => d.employeeId);
  const minute = (await pool.query("SELECT to_char(NOW() AT TIME ZONE 'Africa/Cairo', 'HH24:MI') AS t")).rows[0].t;
  if (minute < '23:58') {
    assert.ok(ids.includes(onToday));
    assert.ok(ids.includes(onLastNight), 'overnight shift from yesterday still running');
    assert.equal(res.body.find((d) => d.employeeId === onToday).shiftName, `allday-${sfx}`);
  }
  assert.ok(!ids.includes(tomorrow));
  assert.ok(!ids.includes(onLeave));
});
