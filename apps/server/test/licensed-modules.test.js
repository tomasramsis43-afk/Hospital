/**
 * Licensed modules: the system owner (environment-only account) turns departments off; the hospital's
 * menus hide them and their APIs answer 403. No hospital user, super_admin included, can change this.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
process.env.OWNER_USERNAME = 'vendor';
process.env.OWNER_PASSWORD = 'Owner-secret-password-1';

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const modules = require('../src/modules/licensing/modules.service');

const password = 'Test-password-123';
const sfx = crypto.randomBytes(3).toString('hex');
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
const ownerToken = async () => (await call('/api/owner/login', { method: 'POST', body: { username: 'vendor', password: process.env.OWNER_PASSWORD } })).body.token;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `lm_admin_${sfx}`, password, fullName: 'LM Admin', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  // Leave every module on for the other test files.
  await getPool().query('DELETE FROM hospital_modules');
  server.close();
  await getPool().end();
});

test('owner sign-in is separate from hospital accounts', async () => {
  modules._resetForTests();
  const wrong = await call('/api/owner/login', { method: 'POST', body: { username: 'vendor', password: 'nope-nope-nope' } });
  assert.strictEqual(wrong.status, 401);

  const admin = await login(`lm_admin_${sfx}`);
  // A hospital super_admin token is not an owner token.
  assert.strictEqual((await call('/api/owner/modules', { token: admin })).status, 401);
  assert.strictEqual((await call('/api/owner/modules', { method: 'PUT', token: admin, body: { enabled: { er: false } } })).status, 401);
  // A hospital user cannot sign in to the owner page with their own account.
  const asAdmin = await call('/api/owner/login', { method: 'POST', body: { username: `lm_admin_${sfx}`, password } });
  assert.strictEqual(asAdmin.status, 401);

  const owner = await ownerToken();
  assert.ok(owner);
  // And an owner token opens nothing in the hospital.
  assert.strictEqual((await call('/api/patients', { token: owner })).status, 401);
  const list = await call('/api/owner/modules', { token: owner });
  assert.strictEqual(list.status, 200);
  assert.ok(list.body.every((m) => m.enabled), 'every module starts enabled');
});

test('a disabled module is hidden and its API refused; shared paths stay open', async () => {
  modules._resetForTests();
  const owner = await ownerToken();
  const admin = await login(`lm_admin_${sfx}`);
  assert.strictEqual((await call('/api/er/tickets', { token: admin })).status, 200);

  const saved = await call('/api/owner/modules', { method: 'PUT', token: owner, body: { enabled: { er: false, hr: false } } });
  assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
  assert.strictEqual(saved.body.find((m) => m.code === 'er').enabled, false);

  const view = await call('/api/modules', { token: admin });
  assert.ok(view.body.disabledScreens.includes('er'));
  assert.ok(view.body.disabledScreens.includes('hr'));
  assert.ok(!view.body.disabledScreens.includes('reception'));

  const er = await call('/api/er/tickets', { token: admin });
  assert.strictEqual(er.status, 403);
  assert.strictEqual(er.body.error.code, 'MODULE_DISABLED');
  assert.strictEqual((await call('/api/v1/er/tickets', { token: admin })).status, 403);
  // Routing ignores case and decodes letters, so the gate does too.
  assert.strictEqual((await call('/api/ER/tickets', { token: admin })).status, 403);
  assert.strictEqual((await call('/api/v1/Er/tickets', { token: admin })).status, 403);
  assert.strictEqual((await call('/api/%65r/tickets', { token: admin })).status, 403);
  assert.strictEqual((await call('/api/hr/employees', { token: admin })).status, 403);
  // Other departments read the HR doctor list, so it stays open.
  assert.strictEqual((await call('/api/hr/doctors', { token: admin })).status, 200);
  assert.strictEqual((await call('/api/patients?q=x', { token: admin })).status, 200);

  const back = await call('/api/owner/modules', { method: 'PUT', token: owner, body: { enabled: { er: true } } });
  assert.strictEqual(back.status, 200);
  assert.strictEqual((await call('/api/er/tickets', { token: admin })).status, 200);
  assert.strictEqual((await call('/api/hr/employees', { token: admin })).status, 403);

  const bad = await call('/api/owner/modules', { method: 'PUT', token: owner, body: { enabled: { nope: false } } });
  assert.strictEqual(bad.status, 400);
});

test('path matching keeps prefixes apart', () => {
  assert.strictEqual(modules.moduleForPath('/er/tickets').code, 'er');
  assert.strictEqual(modules.moduleForPath('/or').code, 'or');
  assert.strictEqual(modules.moduleForPath('/orders/1'), null);
  assert.strictEqual(modules.moduleForPath('/hr/doctors/on-shift'), null);
  assert.strictEqual(modules.moduleForPath('/hr/payroll'), modules.MODULES.find((m) => m.code === 'hr'));
  assert.strictEqual(modules.moduleForPath('/HR/Payroll').code, 'hr');
  assert.strictEqual(modules.moduleForPath('/HR/Doctors/on-shift'), null);
});
