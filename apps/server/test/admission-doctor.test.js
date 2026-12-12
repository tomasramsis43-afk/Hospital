/**
 * The attending doctor of an admission is an HR physician (employees.is_doctor). Doctors added from HR
 * or the Excel import have no login account and must still be selectable on the ward.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const sfx = crypto.randomBytes(3).toString('hex').toUpperCase();
let server;
let base;
let pool;
const ids = {};

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (username) => (await call('/api/auth/login', { method: 'POST', body: { username, password } })).body.token;
const employee = async (name, isDoctor, userId = null) => (await pool.query(
  `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id, user_id)
   VALUES ($1, $2, 'الباطنة', 'طبيب', $3, 1, $4) RETURNING id`, [`AD-${sfx}-${name}`, name, isDoctor, userId])).rows[0].id;
const patient = async (n) => (await pool.query(
  'INSERT INTO patients (mrn, full_name, branch_id) VALUES ($1, $2, 1) RETURNING id', [`AD-${sfx}-${n}`, `مريض ${n}`])).rows[0].id;
const bed = async (n) => (await pool.query(
  "INSERT INTO beds (code, ward, status, branch_id) VALUES ($1, 'الباطنة', 'available', 1) RETURNING id", [`AD-${sfx}-${n}`])).rows[0].id;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  await auth.createUser({ username: `ad_md_${sfx}`, password, fullName: 'AD Director', roles: ['medical_director'] });
  await auth.createUser({ username: `ad_gm_${sfx}`, password, fullName: 'AD Manager', roles: ['general_manager'] });
  const doc = await auth.createUser({ username: `ad_doc_${sfx}`, password, fullName: 'د. صاحب حساب', roles: ['doctor'] });
  ids.docUser = doc.id;
  // createUser may already have made the HR record for a doctor account; make sure one is linked.
  const linked = await pool.query('SELECT id FROM employees WHERE user_id = $1 AND is_doctor', [doc.id]);
  ids.linkedEmployee = linked.rows[0]?.id || await employee(`د. صاحب حساب ${sfx}`, true, doc.id);
  ids.hrDoctor = await employee(`د. بدون حساب ${sfx}`, true);
  ids.clerk = await employee(`موظف إداري ${sfx}`, false);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await pool.end();
});

test('a doctor with no login account is listed and can be the attending doctor', async () => {
  const gm = await login(`ad_md_${sfx}`);
  const doctors = await call('/api/hr/doctors', { token: gm });
  assert.strictEqual(doctors.status, 200);
  assert.ok(doctors.body.some((d) => d.id === ids.hrDoctor), 'HR doctor without an account is in the list');
  assert.ok(!doctors.body.some((d) => d.id === ids.clerk));

  const adm = await call('/api/admissions', {
    method: 'POST', token: gm, body: { patientId: await patient(1), bedId: await bed(1), doctorEmployeeId: ids.hrDoctor }
  });
  assert.strictEqual(adm.status, 201, JSON.stringify(adm.body));
  assert.strictEqual(adm.body.doctorEmployeeId, ids.hrDoctor);
  assert.strictEqual(adm.body.attendingDoctorId, null);

  const listed = (await call('/api/admissions', { token: gm })).body.find((a) => a.id === adm.body.id);
  assert.strictEqual(listed.doctorName, `د. بدون حساب ${sfx}`);
  const one = await call(`/api/admissions/${adm.body.id}`, { token: gm });
  assert.strictEqual(one.body.doctorName, `د. بدون حساب ${sfx}`);
});

test('an employee who is not a doctor is refused', async () => {
  const gm = await login(`ad_md_${sfx}`);
  const adm = await call('/api/admissions', {
    method: 'POST', token: gm, body: { patientId: await patient(2), bedId: await bed(2), doctorEmployeeId: ids.clerk }
  });
  assert.strictEqual(adm.status, 404);
});

test('a doctor with an account keeps both links, and the old user id request still works', async () => {
  const gm = await login(`ad_md_${sfx}`);
  const byEmployee = await call('/api/admissions', {
    method: 'POST', token: gm, body: { patientId: await patient(3), bedId: await bed(3), doctorEmployeeId: ids.linkedEmployee }
  });
  assert.strictEqual(byEmployee.status, 201, JSON.stringify(byEmployee.body));
  assert.strictEqual(byEmployee.body.attendingDoctorId, ids.docUser);

  const byUser = await call('/api/admissions', {
    method: 'POST', token: gm, body: { patientId: await patient(4), bedId: await bed(4), attendingDoctorId: ids.docUser }
  });
  assert.strictEqual(byUser.status, 201, JSON.stringify(byUser.body));
  assert.strictEqual(byUser.body.doctorEmployeeId, ids.linkedEmployee);
});

test('the general manager can admit a patient', async () => {
  const gm = await login(`ad_gm_${sfx}`);
  const adm = await call('/api/admissions', {
    method: 'POST', token: gm, body: { patientId: await patient(5), bedId: await bed(5), doctorEmployeeId: ids.hrDoctor }
  });
  assert.strictEqual(adm.status, 201, JSON.stringify(adm.body));
});
