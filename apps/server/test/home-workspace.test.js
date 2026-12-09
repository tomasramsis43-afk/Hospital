/**
 * "My workspace" home page: sections follow the user's permissions, a doctor sees their own queue,
 * a cashier sees the cashier inbox but no management figures, and no section fails to load.
 * Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
let server, base;

async function call(path, tok) {
  const res = await fetch(base + path, { headers: { Authorization: `Bearer ${tok}` } });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
async function login(name, roles) {
  await auth.createUser({ username: `${name}_${suffix}`, password, fullName: name, roles });
  const res = await fetch(base + '/api/auth/login', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: `${name}_${suffix}`, password })
  });
  return (await res.json()).token;
}
function noErrors(body) {
  for (const key of body.sections) assert.ok(!body[key].error, `section ${key} failed to load`);
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('a doctor gets the clinic section and no money sections', async () => {
  const r = await call('/api/home/workspace', await login('hw_doc', ['doctor']));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.sections.includes('clinic'));
  assert.ok(!r.body.sections.includes('cashier'));
  assert.ok(!r.body.sections.includes('management'));
  assert.ok(Array.isArray(r.body.clinic.waiting));
  noErrors(r.body);
});

test('a cashier gets the cashier section and no clinical or management sections', async () => {
  const r = await call('/api/home/workspace', await login('hw_cash', ['cashier']));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.sections.includes('cashier'));
  assert.ok(!r.body.sections.includes('clinic'));
  assert.ok(!r.body.sections.includes('management'));
  noErrors(r.body);
});

test('an administrator gets every section and all of them load', async () => {
  const r = await call('/api/home/workspace', await login('hw_admin', ['super_admin']));
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  for (const s of ['management', 'clinic', 'cashier', 'lab', 'stock', 'hr', 'approvals']) {
    assert.ok(r.body.sections.includes(s), `missing ${s}`);
  }
  assert.strictEqual(r.body.sections[0], 'management');
  noErrors(r.body);
});

test('the workspace needs a signed-in user', async () => {
  const res = await fetch(base + '/api/home/workspace');
  assert.strictEqual(res.status, 401);
});
