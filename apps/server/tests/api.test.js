const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execSync } = require('node:child_process');
const path = require('node:path');

process.env.DATABASE_URL = process.env.TEST_DATABASE_URL ||
  'postgresql://hospital:hospital@localhost:5432/hospital_test';
process.env.JWT_SECRET = 'test-secret-test-secret-test-secret-123';
process.env.NODE_ENV = 'test';

const { initDb, closeDb, getPool } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const { createUser } = require('../src/modules/auth/auth.service');

let server, base;
const PW = 'correct-horse-battery';

async function call(method, url, { token, body, raw } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: raw ?? (body ? JSON.stringify(body) : undefined)
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const login = async (u, p = PW) => (await call('POST', '/api/v1/auth/login', { body: { username: u, password: p } }));

before(async () => {
  execSync('node scripts/migrate.js', { cwd: path.join(__dirname, '../../..'), env: process.env, stdio: 'pipe' });
  await initDb();
  await getPool().query('TRUNCATE audit_log, patients, users RESTART IDENTITY CASCADE');
  await getPool().query('ALTER SEQUENCE mrn_seq RESTART WITH 1001');
  await createUser({ username: 'rec1', password: PW, fullName: 'استقبال', roles: ['reception'] });
  await createUser({ username: 'cash1', password: PW, fullName: 'كاشير', roles: ['cashier'] });
  await createUser({ username: 'locky', password: PW, fullName: 'قفل', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await closeDb(); });

test('health ok', async () => {
  const r = await call('GET', '/health');
  assert.equal(r.status, 200);
});

test('passwords are stored as argon2id hashes', async () => {
  const { rows } = await getPool().query("SELECT password_hash FROM users WHERE username='rec1'");
  assert.match(rows[0].password_hash, /^\$argon2id\$/);
  assert.ok(!rows[0].password_hash.includes(PW));
});

test('login: wrong password and unknown user give the same 401', async () => {
  const a = await login('rec1', 'wrong-password-123');
  const b = await login('nobody', 'wrong-password-123');
  assert.equal(a.status, 401); assert.equal(b.status, 401);
  assert.deepEqual(a.json.error.message, b.json.error.message);
  assert.ok(a.json.error.requestId);
});

test('login: lockout after 5 failures', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await login('locky', 'bad-password-xx')).status, 401);
  assert.equal((await login('locky')).status, 423); // even the right password is refused
});

test('login + /me', async () => {
  const l = await login('rec1');
  assert.equal(l.status, 200);
  assert.ok(l.json.token);
  const me = await call('GET', '/api/v1/auth/me', { token: l.json.token });
  assert.equal(me.json.user.username, 'rec1');
});

test('patients: requires token, enforces RBAC', async () => {
  assert.equal((await call('GET', '/api/v1/patients')).status, 401);
  assert.equal((await call('GET', '/api/v1/patients', { token: 'garbage' })).status, 401);
  const cash = (await login('cash1')).json.token;
  const r = await call('POST', '/api/v1/patients', { token: cash, body: { fullName: 'x', phone: '010' } });
  assert.equal(r.status, 403); // cashier has patient:read only
});

test('patients: create, MRN, duplicate warning, force, read, audit, search', async () => {
  const t = (await login('rec1')).json.token;
  const c1 = await call('POST', '/api/v1/patients', { token: t,
    body: { fullName: 'أحمد محمد', phone: '01000000001', gender: 'male', bloodType: 'O+', allergies: ['بنسلين'] } });
  assert.equal(c1.status, 201);
  assert.equal(c1.json.patient.mrn, 'MRN00001001');

  const dup = await call('POST', '/api/v1/patients', { token: t, body: { fullName: 'آخر', phone: '01000000001' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.json.error.details.existingMRN, 'MRN00001001');

  const forced = await call('POST', '/api/v1/patients', { token: t,
    body: { fullName: 'توأم', phone: '01000000001', force: true } });
  assert.equal(forced.status, 201);
  assert.equal(forced.json.patient.mrn, 'MRN00001002');

  const got = await call('GET', `/api/v1/patients/${c1.json.patient.id}`, { token: t });
  assert.equal(got.status, 200);
  assert.deepEqual(got.json.patient.allergies, ['بنسلين']);
  const log = await getPool().query("SELECT * FROM audit_log WHERE action='patient.read'");
  assert.equal(log.rowCount, 1);
  assert.ok(log.rows[0].request_id);

  const s = await call('GET', '/api/v1/patients?q=' + encodeURIComponent('أحمد'), { token: t });
  assert.equal(s.json.patients.length, 1);
  const wild = await call('GET', '/api/v1/patients?q=%25', { token: t }); // literal "%" must not match all
  assert.equal(wild.json.patients.length, 0);
  assert.equal((await call('GET', '/api/v1/patients/abc', { token: t })).status, 404);
  assert.equal((await call('GET', '/api/v1/patients/999999', { token: t })).status, 404);
});

test('validation + malformed JSON are 400, unknown route 404', async () => {
  const t = (await login('rec1')).json.token;
  assert.equal((await call('POST', '/api/v1/patients', { token: t, body: { fullName: 'بلا هاتف' } })).status, 400);
  assert.equal((await call('POST', '/api/v1/patients', { token: t,
    body: { fullName: 'س', phone: '0109', bloodType: 'Z+' } })).status, 400);
  assert.equal((await call('POST', '/api/v1/patients', { token: t, raw: '{bad json' })).status, 400);
  assert.equal((await call('GET', '/api/v1/nope')).status, 404);
});
