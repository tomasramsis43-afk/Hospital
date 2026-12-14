/**
 * Sales and write-offs lock items before lots, items in id order, so they never deadlock on each
 * other; and FEFO leaves out a lot whose expiry date has passed in Cairo.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = `Lk-${crypto.randomBytes(9).toString('hex')}`;
const suffix = crypto.randomBytes(3).toString('hex');
let server;
let base;
let token;

async function call(path, body, tok) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: {
      'Content-Type': 'application/json',
      ...(tok && { Authorization: `Bearer ${tok}` }),
      ...(body && { 'Idempotency-Key': crypto.randomUUID() })
    },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `lk_admin_${suffix}`, password, fullName: 'LK Admin', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await call('/api/auth/login', { username: `lk_admin_${suffix}`, password });
  assert.strictEqual(login.status, 200);
  token = login.body.token;
  const shift = await call('/api/shifts/open', { countedBalance: '0', drawer: 'pharmacy', varianceReason: 'اختبار' }, token);
  assert.strictEqual(shift.status, 201, JSON.stringify(shift.body));
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('sales in opposite item order and write-offs run side by side without a deadlock', async () => {
  const a = `LKA-${suffix}`;
  const b = `LKB-${suffix}`;
  for (const sku of [a, b]) {
    assert.strictEqual((await call('/api/pharmacy/drugs', { sku, name: `Lock ${sku}`, unitCost: 5, sellPrice: 10, vatRate: 0 }, token)).status, 201);
    for (let i = 0; i < 6; i += 1) {
      assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 50, lotNumber: `L${i}`, expiryDate: '2031-01-01', unitCost: 5 }, token)).status, 201);
    }
  }
  const { rows: lots } = await getPool().query(
    `SELECT l.id FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id WHERE i.sku = ANY($1) ORDER BY l.id DESC`, [[a, b]]);
  for (let round = 0; round < 6; round += 1) {
    const results = await Promise.all([
      call('/api/pharmacy/sales', { items: [{ sku: a, quantity: 1 }, { sku: b, quantity: 1 }], paymentMethod: 'cash' }, token),
      call('/api/pharmacy/sales', { items: [{ sku: b, quantity: 1 }, { sku: a, quantity: 1 }], paymentMethod: 'cash' }, token),
      call('/api/pharmacy/write-offs', { reasonType: 'damaged', reason: 'كسر', items: [{ lotId: lots[round].id, quantity: 1 }, { lotId: lots[round + 1].id, quantity: 1 }] }, token)
    ]);
    for (const r of results) assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  }
});

test('a lot whose expiry date has passed is not sold', async () => {
  const sku = `LKE-${suffix}`;
  assert.strictEqual((await call('/api/pharmacy/drugs', { sku, name: 'Expired lock', unitCost: 5, sellPrice: 10, vatRate: 0 }, token)).status, 201);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 5, lotNumber: 'GONE', expiryDate: '2031-01-01', unitCost: 5 }, token)).status, 201);
  // Yesterday in Cairo, set directly: a receipt can't be dated in the past.
  await getPool().query(
    `UPDATE inventory_lots SET expiry_date = (now() AT TIME ZONE 'Africa/Cairo')::date - 1
      WHERE lot_number = 'GONE' AND item_id = (SELECT id FROM inventory_items WHERE sku = $1)`, [sku]);
  const r = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1 }], paymentMethod: 'cash' }, token);
  assert.strictEqual(r.status, 409, JSON.stringify(r.body));
});
