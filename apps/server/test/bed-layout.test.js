/**
 * Bed layout (Settings → الأسرّة): add, edit and delete beds with bed:configure.
 * Nurses can change a bed's status but not the layout; a bed that held a patient cannot be deleted.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex').toUpperCase();
let server;
let base;

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (username) => (await call('/api/auth/login', { method: 'POST', body: { username, password } })).body.token;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `bl_gm_${suffix}`, password, fullName: 'BL Manager', roles: ['general_manager'] });
  await auth.createUser({ username: `bl_nurse_${suffix}`, password, fullName: 'BL Nurse', roles: ['nurse'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('bed layout: manager adds, edits and deletes a bed; nurse cannot', async () => {
  const gm = await login(`bl_gm_${suffix}`);
  const nurse = await login(`bl_nurse_${suffix}`);
  const code = `T-${suffix}-1`;

  const denied = await call('/api/beds', { method: 'POST', body: { code, ward: 'الباطنة' }, token: nurse });
  assert.strictEqual(denied.status, 403);

  const bad = await call('/api/beds', { method: 'POST', body: { code: '', ward: 'الباطنة', unitType: 'garage' }, token: gm });
  assert.strictEqual(bad.status, 400);

  const created = await call('/api/beds', {
    method: 'POST', token: gm,
    body: { code, ward: 'الباطنة', building: 'المبنى B', floor: 'الثالث', room: '305', unitType: 'icu' }
  });
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  assert.strictEqual(created.body.status, 'available');
  assert.strictEqual(created.body.unitType, 'icu');
  assert.strictEqual(created.body.room, '305');

  const plain = await call('/api/beds', { method: 'POST', body: { code: `T-${suffix}-2`, ward: 'الجراحة' }, token: gm });
  assert.strictEqual(plain.status, 201);
  assert.strictEqual(plain.body.unitType, 'inpatient');
  assert.strictEqual(plain.body.building, 'المبنى الرئيسي');

  const dup = await call('/api/beds', { method: 'POST', body: { code, ward: 'الجراحة' }, token: gm });
  assert.strictEqual(dup.status, 409);

  const listed = await call('/api/beds', { token: nurse });
  assert.ok(listed.body.some((b) => b.id === created.body.id));

  const edited = await call(`/api/beds/${created.body.id}`, { method: 'PATCH', body: { room: '306', ward: 'القلب' }, token: gm });
  assert.strictEqual(edited.status, 200, JSON.stringify(edited.body));
  assert.strictEqual(edited.body.room, '306');
  assert.strictEqual(edited.body.ward, 'القلب');
  assert.strictEqual(edited.body.building, 'المبنى B');

  const empty = await call(`/api/beds/${created.body.id}`, { method: 'PATCH', body: {}, token: gm });
  assert.strictEqual(empty.status, 400);

  const nurseEdit = await call(`/api/beds/${created.body.id}`, { method: 'PATCH', body: { room: '1' }, token: nurse });
  assert.strictEqual(nurseEdit.status, 403);

  const removed = await call(`/api/beds/${plain.body.id}`, { method: 'DELETE', token: gm });
  assert.strictEqual(removed.status, 200);
  const after = await call('/api/beds', { token: nurse });
  assert.ok(!after.body.some((b) => b.id === plain.body.id));

  const missing = await call(`/api/beds/${plain.body.id}`, { method: 'DELETE', token: gm });
  assert.strictEqual(missing.status, 404);

  const audit = await getPool().query(
    "SELECT action FROM audit_log WHERE entity = 'bed' AND entity_id = $1 ORDER BY id", [String(created.body.id)]);
  assert.deepStrictEqual(audit.rows.map((r) => r.action), ['bed.create', 'bed.update']);
});

test('bed layout: a bed with an admission history is not deleted, and an occupied bed is not edited', async () => {
  const gm = await login(`bl_gm_${suffix}`);
  const bed = await call('/api/beds', { method: 'POST', body: { code: `T-${suffix}-3`, ward: 'الباطنة' }, token: gm });
  assert.strictEqual(bed.status, 201);
  const pool = getPool();
  const patient = await pool.query(
    `INSERT INTO patients (mrn, full_name, branch_id) VALUES ($1, 'BL Patient', 1) RETURNING id`, [`BL-${suffix}`]);
  const adm = await pool.query(
    `INSERT INTO admissions (patient_id, bed_id, ward, status, branch_id) VALUES ($1, $2, 'الباطنة', 'active', 1) RETURNING id`,
    [patient.rows[0].id, bed.body.id]);
  await pool.query("UPDATE beds SET status = 'occupied', current_admission_id = $2 WHERE id = $1", [bed.body.id, adm.rows[0].id]);

  const edit = await call(`/api/beds/${bed.body.id}`, { method: 'PATCH', body: { room: '9' }, token: gm });
  assert.strictEqual(edit.status, 409);

  await pool.query("UPDATE admissions SET status = 'discharged' WHERE id = $1", [adm.rows[0].id]);
  await pool.query("UPDATE beds SET status = 'cleaning', current_admission_id = NULL WHERE id = $1", [bed.body.id]);
  const del = await call(`/api/beds/${bed.body.id}`, { method: 'DELETE', token: gm });
  assert.strictEqual(del.status, 409);
  assert.match(del.body.error?.message || del.body.message || JSON.stringify(del.body), /صيانة/);
});
