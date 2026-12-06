/** EDA code and barcode on inventory items: entry, search, uniqueness, edit. Needs a migrated DB. */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
let server; let base; let token;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `eda_admin_${suffix}`, password, fullName: 'EDA Admin', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = (await call('/api/auth/login', { username: `eda_admin_${suffix}`, password })).body.token;
});
test.after(async () => { server.close(); await getPool().end(); });

test('EDA code and barcode are saved, searchable, unique per branch and editable', async () => {
  const sku = `EDA-${suffix}`.toUpperCase();
  const barcode = `622${Math.floor(Math.random() * 1e10)}`;
  const created = await call('/api/inventory/items', { sku, name: `Paracetamol ${suffix}`, category: 'drug', edaCode: `EDA-${suffix}-01`, barcode }, token);
  assert.strictEqual(created.status, 201);
  assert.strictEqual(created.body.barcode, barcode);
  assert.strictEqual(created.body.edaCode, `EDA-${suffix}-01`);

  const byBarcode = await call(`/api/inventory/items?q=${barcode}`, null, token);
  assert.strictEqual(byBarcode.status, 200);
  assert.deepStrictEqual(byBarcode.body.map((i) => i.sku), [sku]);
  const byEda = await call(`/api/inventory/items?q=EDA-${suffix}-01`, null, token);
  assert.strictEqual(byEda.body.length, 1);

  // Same barcode on a different item is refused.
  const dup = await call('/api/inventory/items', { sku: `${sku}-2`, name: 'Other', barcode }, token);
  assert.ok(dup.status >= 400 && dup.status < 500 || dup.status === 409, `duplicate barcode status ${dup.status}`);

  // Bad characters are rejected by validation.
  assert.strictEqual((await call('/api/inventory/items', { sku: `${sku}-3`, name: 'Bad', barcode: 'a b;c' }, token)).status, 400);

  // Editing keeps them editable through the master-edit route.
  const edited = await call(`/api/inventory/items/${created.body.id}`, { edaCode: `EDA-${suffix}-02` }, token, 'PATCH');
  assert.strictEqual(edited.status, 200);
  const again = await call(`/api/inventory/items?q=EDA-${suffix}-02`, null, token);
  assert.strictEqual(again.body[0].edaCode, `EDA-${suffix}-02`);
});
