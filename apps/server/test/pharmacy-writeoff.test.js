/**
 * Integration tests: pharmacy expiry overview, write-off of expired lots, low stock, item movements.
 * Needs a migrated database in DATABASE_URL.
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
const sku = `WO-${suffix}`;
let server;
let base;
let token;
let recToken;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function loginAs(username) {
  const r = await call('/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username}`);
  return r.body.token;
}

async function lotId(lotNumber) {
  const { rows } = await getPool().query(
    `SELECT l.id FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id WHERE i.sku = $1 AND l.lot_number = $2`,
    [sku, lotNumber]);
  return Number(rows[0].id);
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `wo_admin_${suffix}`, password, fullName: 'WO Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `wo_rec_${suffix}`, password, fullName: 'WO Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = await loginAs(`wo_admin_${suffix}`);
  recToken = await loginAs(`wo_rec_${suffix}`);
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('write-off endpoints refuse reception and anonymous callers', async () => {
  assert.strictEqual((await call('/api/pharmacy/write-offs', { items: [{ lotId: 1 }] }, recToken)).status, 403);
  assert.strictEqual((await call('/api/pharmacy/expiry-overview', null, recToken)).status, 403);
  assert.strictEqual((await call('/api/pharmacy/write-offs')).status, 401);
});

test('expired lots are listed, written off with stock, movement and journal; valid lots are protected', async () => {
  assert.strictEqual((await call('/api/pharmacy/drugs', { sku, name: 'Writeoff Drug', unitCost: 10, sellPrice: 20, minStock: 5 }, token)).status, 201);
  const future = new Date(Date.now() + 200 * 86400000).toISOString().slice(0, 10);
  const soon = new Date(Date.now() + 20 * 86400000).toISOString().slice(0, 10);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 10, lotNumber: 'OLD', expiryDate: future, unitCost: 10 }, token)).status, 201);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 4, lotNumber: 'NEAR', expiryDate: soon, unitCost: 10 }, token)).status, 201);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 20, lotNumber: 'GOOD', expiryDate: future, unitCost: 10 }, token)).status, 201);
  await getPool().query(
    `UPDATE inventory_lots SET expiry_date = CURRENT_DATE - 5 WHERE item_id = (SELECT id FROM inventory_items WHERE sku = $1) AND lot_number = 'OLD'`, [sku]);

  const overview = await call('/api/pharmacy/expiry-overview', null, token);
  assert.strictEqual(overview.status, 200);
  const mine = overview.body.lots.filter((l) => l.sku === sku);
  assert.strictEqual(mine.find((l) => l.lotNumber === 'OLD').bucket, 'expired');
  assert.strictEqual(mine.find((l) => l.lotNumber === 'NEAR').bucket, 'd30');
  assert.ok(!mine.find((l) => l.lotNumber === 'GOOD'), 'lot beyond 90 days is not listed');
  assert.ok(overview.body.totals.expired.lots >= 1);

  // A lot that has not expired cannot be written off as expired.
  const early = await call('/api/pharmacy/write-offs', { reasonType: 'expired', items: [{ lotId: await lotId('GOOD') }] }, token);
  assert.strictEqual(early.status, 409);

  // Bad input.
  assert.strictEqual((await call('/api/pharmacy/write-offs', { items: [] }, token)).status, 400);
  assert.strictEqual((await call('/api/pharmacy/write-offs', { reasonType: 'damaged', items: [{ lotId: await lotId('NEAR') }] }, token)).status, 400, 'reason required');
  const oldId = await lotId('OLD');
  assert.strictEqual((await call('/api/pharmacy/write-offs', { items: [{ lotId: oldId }, { lotId: oldId }] }, token)).status, 400, 'duplicate lot');
  assert.strictEqual((await call('/api/pharmacy/write-offs', { items: [{ lotId: oldId, quantity: 11 }] }, token)).status, 400, 'more than the lot holds');

  const tbBefore = await call('/api/accounting/trial-balance', null, token);
  const wo = await call('/api/pharmacy/write-offs', { reasonType: 'expired', items: [{ lotId: oldId }] }, token);
  assert.strictEqual(wo.status, 201);
  assert.match(wo.body.writeoffNumber, /^WO\d{8}$/);
  assert.strictEqual(wo.body.totalCost, 100);

  const { rows: lots } = await getPool().query(
    `SELECT l.lot_number, l.quantity FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id WHERE i.sku = $1`, [sku]);
  const byLot = Object.fromEntries(lots.map((l) => [l.lot_number, Number(l.quantity)]));
  assert.strictEqual(byLot.OLD, 0);
  assert.strictEqual(byLot.NEAR, 4);
  assert.strictEqual(byLot.GOOD, 20);
  const { rows: item } = await getPool().query('SELECT id, quantity FROM inventory_items WHERE sku = $1', [sku]);
  assert.strictEqual(Number(item[0].quantity), 24);

  const tbAfter = await call('/api/accounting/trial-balance', null, token);
  assert.strictEqual(tbAfter.body.balanced, true);
  assert.ok(tbAfter.body.totalDebit > tbBefore.body.totalDebit, 'write-off posted a journal');

  // The same lot cannot be written off twice.
  assert.strictEqual((await call('/api/pharmacy/write-offs', { items: [{ lotId: oldId }] }, token)).status, 409);

  // Partial write-off of a damaged lot, with a reason.
  const dmg = await call('/api/pharmacy/write-offs', { reasonType: 'damaged', reason: 'كسر أثناء النقل', items: [{ lotId: await lotId('GOOD'), quantity: 2 }] }, token);
  assert.strictEqual(dmg.status, 201);
  assert.strictEqual(dmg.body.totalCost, 20);

  const history = await call('/api/pharmacy/write-offs', null, token);
  assert.ok(history.body.some((w) => w.writeoffNumber === wo.body.writeoffNumber));

  const moves = await call(`/api/pharmacy/drugs/${item[0].id}/movements`, null, token);
  assert.strictEqual(moves.status, 200);
  assert.ok(moves.body.some((m) => m.referenceType === 'pharmacy_writeoff' && m.type === 'out'));
});

test('low stock lists items at or below the reorder level', async () => {
  const lowSku = `LOW-${suffix}`;
  assert.strictEqual((await call('/api/pharmacy/drugs', { sku: lowSku, name: 'Low Drug', unitCost: 5, sellPrice: 9, minStock: 10 }, token)).status, 201);
  const r = await call('/api/pharmacy/low-stock', null, token);
  assert.strictEqual(r.status, 200);
  const row = r.body.find((x) => x.sku === lowSku);
  assert.ok(row, 'item with no stock is below its minimum');
  assert.strictEqual(row.shortage, 10);
});
