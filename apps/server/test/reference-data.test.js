/**
 * Reference-data unification (migration 0045): specialty text always resolves to the catalog code,
 * clinics live in the database, and unmatched values are reported instead of guessed.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Reference-test-1234';
let server, base, pool;

async function call(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const resolve = async (txt) => (await pool.query('SELECT resolve_specialty_code($1) AS c', [txt])).rows[0].c;

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  try { await auth.createUser({ username: 'ref_reception', password, fullName: 'Ref Reception', roles: ['reception'] }); } catch (_) {}
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (pool) await pool.query("DELETE FROM services WHERE code LIKE 'REFTEST-%'");
  if (server) server.close();
});

test('resolver matches name, code, alias and Arabic spelling variants; never guesses', async (t) => {
  if (isDatabaseMock()) { t.skip('requires real DATABASE_URL'); return; }
  assert.equal(await resolve('أطفال'), 'PEDIATRICS');
  assert.equal(await resolve('  اطفال '), 'PEDIATRICS');
  assert.equal(await resolve('pediatrics'), 'PEDIATRICS');
  assert.equal(await resolve('نسا وولادة'), 'OBSTETRICS_GYNECOLOGY');
  assert.equal(await resolve('باطنة'), 'INTERNAL_MEDICINE');
  assert.equal(await resolve('تخصص غير موجود'), null);
  assert.equal(await resolve(''), null);
  assert.equal(await resolve(null), null);
});

test('every writer keeps specialty_code in sync (trigger) and unmatched text is reported', async (t) => {
  if (isDatabaseMock()) { t.skip('requires real DATABASE_URL'); return; }
  const ins = (code, spec, speccode = null) => pool.query(
    `INSERT INTO services (code, name_ar, category, price, specialty, specialty_code, branch_id, is_active)
     VALUES ($1, $1, 'clinic', 10, $2, $3, 1, true) RETURNING specialty, specialty_code`, [code, spec, speccode]);
  assert.equal((await ins('REFTEST-1', 'اطفال')).rows[0].specialty_code, 'PEDIATRICS');
  const codeOnly = (await ins('REFTEST-2', null, 'ORTHOPEDICS')).rows[0];
  assert.equal(codeOnly.specialty, 'عظام', 'text is derived from the catalog when only the code is given');
  assert.equal((await ins('REFTEST-3', 'تخصص وهمي')).rows[0].specialty_code, null);
  const un = await pool.query("SELECT value FROM specialty_unmatched WHERE table_name = 'services' AND value = 'تخصص وهمي'");
  assert.equal(un.rows.length, 1);
  await pool.query("UPDATE services SET specialty = 'جلدية' WHERE code = 'REFTEST-1'");
  assert.equal((await pool.query("SELECT specialty_code FROM services WHERE code = 'REFTEST-1'")).rows[0].specialty_code, 'DERMATOLOGY');
  const trg = await pool.query("SELECT count(DISTINCT event_object_table)::int AS n FROM information_schema.triggers WHERE trigger_name = 'trg_sync_specialty_code'");
  assert.equal(trg.rows[0].n, 6);
});

test('clinics come from the database and reference the catalog', async (t) => {
  if (isDatabaseMock() || !base) { t.skip('requires real DATABASE_URL'); return; }
  const token = (await call('/api/auth/login', { method: 'POST', body: { username: 'ref_reception', password } })).body.token;
  const res = await call('/api/clinics', { token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const list = res.body.data || res.body;
  assert.ok(list.length >= 6);
  const peds = list.find((c) => c.specialtyCode === 'PEDIATRICS');
  assert.ok(peds && peds.specialty === 'أطفال' && peds.template.sections.length > 0);
  const db = await pool.query('SELECT count(*)::int AS n FROM clinics c LEFT JOIN medical_specialties s ON s.code = c.specialty_code WHERE s.code IS NULL');
  assert.equal(db.rows[0].n, 0, 'every clinic points to a real specialty');
});
