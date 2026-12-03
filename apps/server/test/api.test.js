/**
 * Integration tests. Needs an empty, migrated database in DATABASE_URL.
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

async function call(path, body, token) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}

const login = async (username, pass = password) => call('/api/auth/login', { username, password: pass });

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'admin', password, fullName: 'Admin', roles: ['super_admin'] });
  await auth.createUser({ username: 'doctor', password, fullName: 'Doctor', roles: ['doctor'] });
  await auth.createUser({ username: 'victim', password, fullName: 'Victim', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('passwords are stored as Argon2id', async () => {
  const { rows } = await getPool().query("SELECT password_hash FROM users WHERE username = 'admin'");
  assert.match(rows[0].password_hash, /^\$argon2id\$/);
});

test('scrypt hashes from the previous release still work and are upgraded', async () => {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1 });
  await getPool().query("UPDATE users SET password_hash = $1 WHERE username = 'doctor'",
    [`scrypt$16384$${salt.toString('base64')}$${hash.toString('base64')}`]);
  assert.strictEqual((await login('doctor')).status, 200);
  const { rows } = await getPool().query("SELECT password_hash FROM users WHERE username = 'doctor'");
  assert.match(rows[0].password_hash, /^\$argon2id\$/);
});

test('account locks after five failures', async () => {
  for (let i = 0; i < 5; i++) assert.strictEqual((await login('victim', 'wrong')).status, 401);
  assert.strictEqual((await login('victim')).status, 401);
});

test('roles are enforced and revocation is immediate', async () => {
  const { body } = await login('doctor');
  assert.strictEqual((await call('/api/patients', { fullName: 'x', phone: '01000000000' }, body.token)).status, 403);
  await getPool().query("UPDATE users SET is_active = false WHERE username = 'doctor'");
  assert.strictEqual((await call('/api/auth/me', null, body.token)).status, 401);
});

test('patient flow writes audit and access logs', async () => {
  const { body } = await login('admin');
  const bad = await call('/api/patients', { fullName: 'x', phone: 'abc', dateOfBirth: '2020-13-40' }, body.token);
  assert.strictEqual(bad.status, 400);
  assert.deepStrictEqual(bad.body.error.details.fields, ['phone', 'dateOfBirth']);

  const patient = await call('/api/patients', { fullName: 'Test Patient', phone: '01000000009', gender: '' }, body.token);
  assert.strictEqual(patient.status, 201);
  assert.strictEqual((await call('/api/visits', { patientId: patient.body.id }, body.token)).status, 201);
  assert.strictEqual((await call('/api/visits/queue/call-next', { specialty: 'عام' }, body.token)).status, 200);
  assert.strictEqual((await call(`/api/patients/${patient.body.id}`, null, body.token)).status, 200);

  const log = await call('/api/audit', null, body.token);
  const actions = log.body.map((e) => e.action);
  for (const action of ['patient.create', 'visit.open', 'queue.call', 'auth.login', 'auth.login_failed']) {
    assert.ok(actions.includes(action), action);
  }
  const { rows } = await getPool().query("SELECT 1 FROM access_log WHERE context = 'patient.view'");
  assert.strictEqual(rows.length, 1);
});

test('audit and access logs cannot be changed', async () => {
  await assert.rejects(getPool().query('DELETE FROM audit_log'), /append-only/);
  await assert.rejects(getPool().query("UPDATE access_log SET context = 'x'"), /append-only/);
});
