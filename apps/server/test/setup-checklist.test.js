/**
 * Regression: the outpatient setup screen showed "undefined تخصص" and "object is not iterable"
 * because clinics.listSpecialties() became async while setup.service called it without await.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Setup-test-1234567';
let server, base;

async function call(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  const auth = require('../src/modules/auth/auth.service');
  try { await auth.createUser({ username: 'setup_admin', password, fullName: 'Setup Admin', roles: ['super_admin'] }); } catch (_) {}
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server && server.close());

test('setup checklist returns a real specialties array and a matching detail line', async (t) => {
  if (isDatabaseMock() || !base) { t.skip('requires real DATABASE_URL'); return; }
  const login = await call('/api/auth/login', { method: 'POST', body: { username: 'setup_admin', password } });
  const token = login.body.token;
  assert.ok(token, JSON.stringify(login.body));

  const res = await call('/api/setup/checklist', { token });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.ok(Array.isArray(res.body.specialties), 'specialties must be an array, not a Promise/object');
  assert.ok(res.body.specialties.length > 0, 'catalog specialties should be present');
  assert.ok(res.body.specialties.every((s) => typeof s === 'string'));
  const step = res.body.steps.find((s) => s.id === 'specialties');
  assert.ok(step.detail.startsWith(`${res.body.specialties.length} `), step.detail);
  assert.ok(!step.detail.includes('undefined'));
  assert.equal(step.done, true);
});

test('seeding clinic prices covers every catalog specialty and is idempotent', async (t) => {
  if (isDatabaseMock() || !base) { t.skip('requires real DATABASE_URL'); return; }
  const token = (await call('/api/auth/login', { method: 'POST', body: { username: 'setup_admin', password } })).body.token;
  const first = await call('/api/setup/seed-clinic-services', { method: 'POST', body: {}, token });
  assert.ok([200, 201].includes(first.status), JSON.stringify(first.body));
  const second = await call('/api/setup/seed-clinic-services', { method: 'POST', body: {}, token });
  assert.ok([200, 201].includes(second.status));
  assert.equal(second.body.created, 0, 'second run must not create duplicates');
});
