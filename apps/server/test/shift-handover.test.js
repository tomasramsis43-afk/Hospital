/**
 * Nursing shift handover: a note per inpatient and a ward summary, received by another nurse.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
let server;
let base;

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method: body && method === 'GET' ? 'POST' : method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (username) => (await call('/api/auth/login', { body: { username, password } })).body.token;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'ho_reception', password, fullName: 'HO Reception', roles: ['reception'] });
  await auth.createUser({ username: 'ho_nurse_a', password, fullName: 'HO Nurse A', roles: ['nurse'] });
  await auth.createUser({ username: 'ho_nurse_b', password, fullName: 'HO Nurse B', roles: ['nurse'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('a nurse hands over the ward and another nurse receives it', async () => {
  const reception = await login('ho_reception');
  const a = await login('ho_nurse_a');
  const b = await login('ho_nurse_b');
  const patient = await call('/api/patients', { token: reception, body: { fullName: 'مريض التسليم', phone: '01099980001', confirmNotDuplicate: true } });
  assert.strictEqual(patient.status, 201, JSON.stringify(patient.body));
  const adm = (await getPool().query(
    "INSERT INTO admissions (patient_id, status, branch_id) VALUES ($1, 'active', 1) RETURNING id", [patient.body.id])).rows[0];

  const empty = await call('/api/handovers', { token: a, body: { shift: 'day', items: [{ admissionId: adm.id, note: '' }] } });
  assert.strictEqual(empty.status, 400, 'nothing written is not a handover');
  const denied = await call('/api/handovers', { token: reception, body: { shift: 'day', summary: 'x' } });
  assert.strictEqual(denied.status, 403);

  const made = await call('/api/handovers', { token: a, body: {
    shift: 'day', summary: 'الوردية هادئة', items: [{ admissionId: adm.id, status: 'watch', note: 'متابعة الحرارة كل 4 ساعات' }]
  } });
  assert.strictEqual(made.status, 201, JSON.stringify(made.body));
  assert.strictEqual(made.body.items[0].patientName, 'مريض التسليم');
  assert.strictEqual(made.body.items[0].status, 'watch');

  const list = await call('/api/handovers', { token: b });
  assert.strictEqual(list.status, 200);
  assert.strictEqual(list.body[0].id, made.body.id);

  const own = await call(`/api/handovers/${made.body.id}/acknowledge`, { method: 'POST', token: a });
  assert.strictEqual(own.status, 409, 'the outgoing nurse cannot receive their own handover');
  const ok = await call(`/api/handovers/${made.body.id}/acknowledge`, { method: 'POST', token: b });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual(ok.body.acknowledgedByName, 'HO Nurse B');
  const again = await call(`/api/handovers/${made.body.id}/acknowledge`, { method: 'POST', token: b });
  assert.strictEqual(again.status, 409);

  const gone = await call('/api/handovers', { token: a, body: { shift: 'night', items: [{ admissionId: 999999, note: 'x' }] } });
  assert.strictEqual(gone.status, 404);
});
