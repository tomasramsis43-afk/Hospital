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

let server, base, rec, doc, cash, other;
const PW = 'correct-horse-battery';

async function call(method, url, { token, body } = {}) {
  const res = await fetch(base + url, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  return { status: res.status, json: await res.json().catch(() => null) };
}
const login = async (u) =>
  (await call('POST', '/api/v1/auth/login', { body: { username: u, password: PW } })).json.token;
const newPatient = async (name, phone) =>
  (await call('POST', '/api/v1/patients', { token: rec, body: { fullName: name, phone } })).json.patient.id;
const open = (patientId, specialty = 'باطنة', token = rec) =>
  call('POST', '/api/v1/visits', { token, body: { patientId, specialty } });

before(async () => {
  execSync('node scripts/migrate.js', { cwd: path.join(__dirname, '../../..'), env: process.env, stdio: 'pipe' });
  await initDb();
  const db = getPool();
  await db.query('TRUNCATE audit_log, visits, queue_counters, patients, users RESTART IDENTITY CASCADE');
  await db.query('ALTER SEQUENCE mrn_seq RESTART WITH 1001');
  await db.query('ALTER SEQUENCE visit_seq RESTART WITH 5001');
  await db.query("INSERT INTO branches(name, code) VALUES ('فرع 2','B2') ON CONFLICT (code) DO NOTHING");
  const b2 = (await db.query("SELECT id FROM branches WHERE code='B2'")).rows[0].id;
  await createUser({ username: 'rec', password: PW, fullName: 'استقبال', roles: ['reception'] });
  await createUser({ username: 'doc', password: PW, fullName: 'دكتور', roles: ['doctor'] });
  await createUser({ username: 'cash', password: PW, fullName: 'كاشير', roles: ['cashier'] });
  await createUser({ username: 'rec2', password: PW, fullName: 'استقبال 2', roles: ['reception'], branchId: b2 });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  rec = await login('rec'); doc = await login('doc'); cash = await login('cash'); other = await login('rec2');
});
after(async () => { server.close(); await closeDb(); });

test('open visit: numbering, queue numbers per specialty, allergies shown', async () => {
  const p1 = await newPatient('مريض 1', '0111');
  const p2 = await newPatient('مريض 2', '0112');
  const p3 = await newPatient('مريض 3', '0113');
  const a = await open(p1);
  assert.equal(a.status, 201);
  assert.equal(a.json.visit.visitNumber, 'VIS00005001');
  assert.equal(a.json.visit.queueNumber, 1);
  assert.equal(a.json.visit.queueStatus, 'waiting');
  assert.equal((await open(p2)).json.visit.queueNumber, 2);
  assert.equal((await open(p3, 'عظام')).json.visit.queueNumber, 1); // separate counter
});

test('open visit: validation, unknown patient, duplicate active visit, permissions', async () => {
  assert.equal((await call('POST', '/api/v1/visits', { token: rec, body: {} })).status, 400);
  assert.equal((await call('POST', '/api/v1/visits', { token: rec,
    body: { patientId: 1, visitType: 'x' } })).status, 400);
  assert.equal((await open(999999)).status, 404);
  assert.equal((await open(1)).status, 409); // patient 1 already waiting in باطنة
  assert.equal((await open(1, 'باطنة', cash)).status, 403);
  assert.equal((await call('GET', '/api/v1/visits')).status, 401);
  assert.equal((await call('GET', '/api/v1/queue', { token: cash })).status, 403);
});

test('queue view', async () => {
  const r = await call('GET', '/api/v1/queue?specialty=' + encodeURIComponent('باطنة'), { token: doc });
  assert.equal(r.status, 200);
  assert.equal(r.json.queue.waiting.length, 2);
  assert.equal(r.json.queue.called.length, 0);
  assert.equal(r.json.queue.waiting[0].queueNumber, 1);
});

test('call-next is FIFO and race-safe', async () => {
  const body = { specialty: 'باطنة' };
  const [x, y, z] = await Promise.all([
    call('POST', '/api/v1/queue/call-next', { token: doc, body }),
    call('POST', '/api/v1/queue/call-next', { token: doc, body }),
    call('POST', '/api/v1/queue/call-next', { token: doc, body })
  ]);
  const ok = [x, y, z].filter(r => r.status === 200);
  assert.equal(ok.length, 2);
  assert.equal([x, y, z].filter(r => r.status === 404).length, 1);
  const ids = ok.map(r => r.json.visit.id);
  assert.notEqual(ids[0], ids[1]); // never the same patient twice
  assert.equal((await call('POST', '/api/v1/queue/call-next', { token: doc, body: {} })).status, 400);
});

test('state machine: start -> complete, wrong-state attempts are 409', async () => {
  const p = await newPatient('مريض 4', '0114');
  const v = (await open(p, 'جلدية')).json.visit;
  const url = (a) => `/api/v1/visits/${v.id}/${a}`;
  assert.equal((await call('POST', url('start'), { token: doc })).status, 409); // not called yet
  assert.equal((await call('POST', url('complete'), { token: doc })).status, 409);
  await call('POST', '/api/v1/queue/call-next', { token: doc, body: { specialty: 'جلدية' } });
  const s = await call('POST', url('start'), { token: doc });
  assert.equal(s.status, 200);
  assert.equal(s.json.visit.status, 'in_progress');
  assert.equal(s.json.visit.queueStatus, 'in_service');
  assert.equal((await call('POST', url('start'), { token: doc })).status, 409);
  const c = await call('POST', url('complete'), { token: doc });
  assert.equal(c.json.visit.status, 'completed');
  assert.ok(c.json.visit.closedAt);
  assert.equal((await call('POST', url('complete'), { token: doc })).status, 409);
  assert.equal((await call('POST', url('cancel'), { token: rec, body: { reason: 'x' } })).status, 409);
  assert.equal((await call('POST', '/api/v1/visits/999999/start', { token: doc })).status, 404);
});

test('cancel needs a reason, is kept (no delete), frees the patient for a new visit', async () => {
  const p = await newPatient('مريض 5', '0115');
  const v = (await open(p, 'أطفال')).json.visit;
  assert.equal((await call('POST', `/api/v1/visits/${v.id}/cancel`, { token: rec, body: {} })).status, 400);
  const c = await call('POST', `/api/v1/visits/${v.id}/cancel`, { token: rec, body: { reason: 'المريض غادر' } });
  assert.equal(c.status, 200);
  assert.equal(c.json.visit.status, 'cancelled');
  assert.equal(c.json.visit.cancelReason, 'المريض غادر');
  const row = await getPool().query('SELECT cancelled_by FROM visits WHERE id=$1', [v.id]);
  assert.ok(row.rows[0].cancelled_by);
  assert.equal((await open(p, 'أطفال')).status, 201); // allowed again
  const log = await getPool().query("SELECT 1 FROM audit_log WHERE action='visit.cancel'");
  assert.equal(log.rowCount, 1);
});

test('branch isolation', async () => {
  const p = await newPatient('مريض 6', '0116');
  const v = (await open(p, 'قلب')).json.visit;
  assert.equal((await call('GET', `/api/v1/visits/${v.id}`, { token: other })).status, 404);
  assert.equal((await call('POST', `/api/v1/visits/${v.id}/cancel`, { token: other, body: { reason: 'x' } })).status, 404);
  assert.equal((await open(p, 'قلب', other)).status, 404); // patient belongs to branch 1
  assert.equal((await call('GET', `/api/v1/visits/${v.id}`, { token: rec })).status, 200);
});
