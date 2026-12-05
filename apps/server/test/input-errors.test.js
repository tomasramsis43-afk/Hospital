/**
 * Bad client input must be rejected with 4xx, never surface as a server fault.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.BOOKING_RATE_LIMIT = '3';

const { initDb, getPool } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const username = `input_${crypto.randomBytes(3).toString('hex')}`;
const password = 'Test-password-123';
let server; let base; let token;

const call = async (path, body) => {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
};

test.before(async () => {
  await initDb({});
  await auth.createUser({ username, password, fullName: 'Input', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}/api`;
  token = (await call('/auth/login', { username, password })).body.token;
});
test.after(async () => { server.close(); await getPool().end(); });

test('malformed query values and unknown references are client errors', async () => {
  for (const path of ['/payments?from=zz', '/users?limit=-1', '/hr/attendance?date=zz', '/patients/999999/notes']) {
    const { status } = await call(path);
    assert.ok(status < 500, `${path} -> ${status}`);
  }
});

test('public booking validates input and is rate limited', async () => {
  const good = { fullName: 'طلب اختبار', phone: '01000000000', specialty: 'باطنة' };
  assert.equal((await call('/appointments/online', { ...good, phone: 'x' })).status, 400);
  assert.equal((await call('/appointments/online', { ...good, fullName: 'a'.repeat(500) })).status, 400);
  assert.equal((await call('/appointments/online', good)).status, 201);
  assert.equal((await call('/appointments/online', good)).status, 429);
});

test('administrators can read clinical records through the record scope', async () => {
  const patient = await call('/patients', { fullName: `مريض اختبار ${username}`, phone: '01099999999', confirmNotDuplicate: true });
  assert.equal(patient.status, 201);
  for (const path of ['notes', 'attachments']) {
    assert.equal((await call(`/patients/${patient.body.id}/${path}`)).status, 200, path);
  }
  const visit = await call('/visits', { patientId: patient.body.id, specialty: 'باطنة' });
  assert.equal(visit.status, 201, JSON.stringify(visit.body));
  for (const path of ['encounter', 'notes', 'orders']) {
    assert.equal((await call(`/visits/${visit.body.id}/${path}`)).status, 200, path);
  }
});
