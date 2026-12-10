/**
 * Hospital profile (Settings → بيانات المستشفى): read by every signed-in user for printing,
 * changed only with settings:prices, validated before it is stored.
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

async function call(path, { method = 'GET', body, token } = {}) {
  const res = await fetch(base + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const login = async (username) => (await call('/api/auth/login', { method: 'POST', body: { username, password } })).body.token;

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: 'hp_admin', password, fullName: 'HP Admin', roles: ['super_admin'] });
  await auth.createUser({ username: 'hp_cashier', password, fullName: 'HP Cashier', roles: ['cashier'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('hospital profile: admin saves it, every user reads it for printing', async () => {
  const admin = await login('hp_admin');
  const cashier = await login('hp_cashier');

  const empty = await call('/api/settings/hospital-profile', { token: cashier });
  assert.strictEqual(empty.status, 200);
  assert.strictEqual(empty.body.nameAr, '');
  assert.ok('logo' in empty.body);

  const profile = {
    nameAr: '  مستشفى الشفاء التخصصي ', nameEn: 'Al Shifa Specialized Hospital', address: '12 شارع النصر، المعادي، القاهرة',
    phone: '02 2525 0000 - 0100 000 0000', email: 'info@example.com', commercialRegister: '123456', taxNumber: '123-456-789', logo: PNG
  };
  const saved = await call('/api/settings/hospital-profile', { method: 'PUT', body: profile, token: admin });
  assert.strictEqual(saved.status, 200, JSON.stringify(saved.body));
  assert.strictEqual(saved.body.nameAr, 'مستشفى الشفاء التخصصي');

  const read = await call('/api/settings/hospital-profile', { token: cashier });
  assert.strictEqual(read.body.phone, profile.phone);
  assert.strictEqual(read.body.logo, PNG);

  // The generic settings list still carries the key; the generic /settings/:key route is not used for it.
  const list = await call('/api/settings', { token: admin });
  assert.ok(list.body.some((r) => r.key === 'hospital_profile'));
});

test('hospital profile: only settings managers change it, and bad input is refused', async () => {
  const admin = await login('hp_admin');
  const cashier = await login('hp_cashier');
  const ok = { nameAr: 'مستشفى' };

  assert.strictEqual((await call('/api/settings/hospital-profile', { method: 'PUT', body: ok, token: cashier })).status, 403);
  assert.strictEqual((await call('/api/settings/hospital-profile')).status, 401);

  const bad = [
    { nameAr: '' },
    { nameAr: 'x'.repeat(121) },
    { nameAr: 'مستشفى', phone: 5 },
    { nameAr: 'مستشفى', logo: 'data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=' },
    { nameAr: 'مستشفى', logo: 'javascript:alert(1)' },
    { nameAr: 'مستشفى', logo: 'data:image/png;base64,' + 'A'.repeat(420 * 1024) }
  ];
  for (const body of bad) {
    const r = await call('/api/settings/hospital-profile', { method: 'PUT', body, token: admin });
    assert.strictEqual(r.status, 400, `expected 400 for ${JSON.stringify(body).slice(0, 80)}`);
  }
  const still = await call('/api/settings/hospital-profile', { token: admin });
  assert.notStrictEqual(still.body.nameAr, '');
});
