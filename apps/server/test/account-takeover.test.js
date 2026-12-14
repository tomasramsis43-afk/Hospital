/**
 * An administrator may only manage accounts whose roles he could grant himself.
 * Needs an empty, migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
const ids = {};
let server; let base;

async function call(method, path, body, token) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}
const login = async (u) => (await call('POST', '/api/auth/login', { username: `${u}_${suffix}`, password })).body.token;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  for (const [u, role] of [['it', 'it_admin'], ['gm', 'general_manager'], ['fd', 'financial_director'], ['nurse', 'nurse'], ['rec', 'reception']]) {
    ids[u] = (await auth.createUser({ username: `${u}_${suffix}`, password, fullName: u, roles: [role] })).id;
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await getPool().end(); });

test('an IT admin cannot take over, strip, lock or weaken the 2FA of higher roles', async () => {
  const it = await login('it');
  assert.equal((await call('POST', `/api/users/${ids.gm}/reset-password`, null, it)).status, 403);
  assert.equal((await call('PATCH', `/api/users/${ids.fd}`, { roles: ['reception'] }, it)).status, 403);
  assert.equal((await call('PUT', `/api/users/${ids.gm}/mfa`, { required: false }, it)).status, 403);
  assert.equal((await call('POST', `/api/users/${ids.gm}/deactivate`, null, it)).status, 403);
  // the general manager is untouched and can still sign in with the old password
  assert.ok(await login('gm'));
});

test('an IT admin still manages the staff roles he may grant', async () => {
  const it = await login('it');
  const r = await call('POST', `/api/users/${ids.nurse}/reset-password`, null, it);
  assert.equal(r.status, 200);
  assert.ok(r.body.temporaryPassword);
  assert.equal((await call('PUT', `/api/users/${ids.rec}/mfa`, { required: true }, it)).status, 200);
});

test('a general manager still manages every non-system account', async () => {
  const gm = await login('gm');
  assert.equal((await call('POST', `/api/users/${ids.fd}/reset-password`, null, gm)).status, 200);
});
