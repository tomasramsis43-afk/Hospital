/**
 * Hospital-wide doctor share: one general percentage and per-department percentages earn the doctor a
 * share on every service he provides (ER included) except lab, radiology and pharmacy, after every more
 * specific rule. A doctor's own default percentage skips those three departments too.
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Doctor-share-1234';
const sfx = Date.now().toString(36);
let server, base, pool, adminTok, recTok, doctorId, before;
const svc = {};

async function call(path, { method, body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(base + path, { method: method || (body !== undefined ? 'POST' : 'GET'), headers,
    body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const skip = (t) => (isDatabaseMock() || !base ? (t.skip('requires real DATABASE_URL'), true) : false);

/** Bill one of each service to the doctor; the share each line earned, by service key. */
async function shares() {
  const patient = await call('/api/patients', { token: recTok, body: { fullName: 'مريض نسبة الطبيب', phone: `01${String(Date.now()).slice(-9)}` } });
  assert.equal(patient.status, 201, JSON.stringify(patient.body));
  const inv = await call('/api/invoices', { token: recTok, body: {
    patientId: patient.body.id, doctorEmployeeId: doctorId,
    items: Object.values(svc).map((id) => ({ serviceId: id, quantity: 1 }))
  } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  const { rows } = await pool.query('SELECT service_id, share_amount FROM doctor_share_lines WHERE invoice_id = $1', [inv.body.id]);
  const byId = new Map(rows.map((r) => [r.service_id, Number(r.share_amount)]));
  return Object.fromEntries(Object.entries(svc).map(([k, id]) => [k, byId.has(id) ? byId.get(id) : null]));
}

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  before = (await pool.query("SELECT value FROM settings WHERE key = 'doctor_share'")).rows[0]?.value;
  const auth = require('../src/modules/auth/auth.service');
  await auth.createUser({ username: `dsh_admin_${sfx}`, password, fullName: 'DSH Admin', roles: ['general_manager'] });
  await auth.createUser({ username: `dsh_rec_${sfx}`, password, fullName: 'DSH Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  adminTok = (await call('/api/auth/login', { body: { username: `dsh_admin_${sfx}`, password } })).body.token;
  recTok = (await call('/api/auth/login', { body: { username: `dsh_rec_${sfx}`, password } })).body.token;
  doctorId = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id)
     VALUES ($1, 'د. نسبة عامة', 'طوارئ', 'استشاري', true, 1) RETURNING id`, [`DSH${sfx}`])).rows[0].id;
  const add = async (key, category, price, extra = '') => {
    svc[key] = (await pool.query(
      `INSERT INTO services (code, name_ar, category, price, branch_id${extra ? ', doctor_share_type, doctor_share_value' : ''})
       VALUES ($1, $2, $3, $4, 1${extra}) RETURNING id`, [`DSH-${key}-${sfx}`, `خدمة ${key}`, category, price])).rows[0].id;
  };
  await add('er', 'emergency', 200);
  await add('clinic', 'clinic', 300);
  await add('lab', 'lab', 100);
  await add('rad', 'radiology', 400);
  await add('proc', 'procedure', 500, ", 'fixed', 50");
});

test.after(async () => {
  if (pool) {
    // Leave the hospital setting as it was, so other tests see no automatic share
    await pool.query("UPDATE settings SET value = $1::jsonb WHERE key = 'doctor_share'",
      [JSON.stringify(before || { allPercent: null, departments: {} })]).catch(() => {});
  }
  if (server) server.close();
  if (pool) await pool.end().catch(() => {});
});

test('with no percentage set, nothing changes: only the service with its own share earns', async (t) => {
  if (skip(t)) return;
  const put = await call('/api/settings/doctor-share', { method: 'PUT', token: adminTok, body: { allPercent: null, departments: {} } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(await shares(), { er: null, clinic: null, lab: null, rad: null, proc: 50 });
});

test('the general and department percentages reach ER and clinics, never lab or radiology', async (t) => {
  if (skip(t)) return;
  const put = await call('/api/settings/doctor-share', { method: 'PUT', token: adminTok, body: { allPercent: 20, departments: { emergency: 30, clinic: '' } } });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.deepEqual(put.body.departments, { emergency: 30 });
  assert.deepEqual(put.body.excluded, ['lab', 'radiology', 'pharmacy']);
  const got = await call('/api/settings/doctor-share', { token: adminTok });
  assert.equal(got.body.allPercent, 20);
  // ER 30% of 200, clinic 20% of 300, procedure keeps its own fixed 50, lab and radiology nothing
  assert.deepEqual(await shares(), { er: 60, clinic: 60, lab: null, rad: null, proc: 50 });
});

test("a doctor's own default percentage beats the hospital's, and also skips lab and radiology", async (t) => {
  if (skip(t)) return;
  await pool.query('UPDATE employees SET doctor_default_share_percent = 10 WHERE id = $1', [doctorId]);
  try {
    assert.deepEqual(await shares(), { er: 20, clinic: 30, lab: null, rad: null, proc: 50 });
  } finally {
    await pool.query('UPDATE employees SET doctor_default_share_percent = NULL WHERE id = $1', [doctorId]);
  }
});

test('lab, radiology and pharmacy cannot be given a percentage; values stay within 0-100', async (t) => {
  if (skip(t)) return;
  for (const body of [{ allPercent: 10, departments: { lab: 10 } }, { allPercent: 150 }, { allPercent: 10, departments: { nowhere: 5 } }]) {
    const res = await call('/api/settings/doctor-share', { method: 'PUT', token: adminTok, body });
    assert.equal(res.status, 400, JSON.stringify(body));
  }
  const raw = await call('/api/settings/doctor_share', { method: 'PUT', token: adminTok, body: { allPercent: 99, departments: { lab: 99 } } });
  assert.equal(raw.status, 400, 'the generic settings route cannot bypass the checks');
  const denied = await call('/api/settings/doctor-share', { method: 'PUT', token: recTok, body: { allPercent: 10 } });
  assert.equal(denied.status, 403);
});
