/**
 * Integration tests: pharmacy (FEFO, stock, void) and accounting (journals, trial balance).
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
const sku = `T-${suffix}`;
let server;
let base;
let token;
let recToken;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(tok && { Authorization: `Bearer ${tok}` }),
      ...(body && { 'Idempotency-Key': require('node:crypto').randomUUID() })
    },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function loginAs(username) {
  const r = await call('/api/auth/login', { username, password });
  assert.strictEqual(r.status, 200, `login ${username}`);
  return r.body.token;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `pa_admin_${suffix}`, password, fullName: 'PA Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `pa_rec_${suffix}`, password, fullName: 'PA Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  token = await loginAs(`pa_admin_${suffix}`);
  recToken = await loginAs(`pa_rec_${suffix}`);
  // Cash sales go into the pharmacy drawer, so the seller needs an open pharmacy shift.
  const shift = await call('/api/shifts/open', { countedBalance: '0', drawer: 'pharmacy', varianceReason: 'اختبار' }, token);
  assert.strictEqual(shift.status, 201, JSON.stringify(shift.body));
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('pharmacy and accounting endpoints refuse reception', async () => {
  assert.strictEqual((await call('/api/pharmacy/drugs', { sku: 'X', name: 'X' }, recToken)).status, 403);
  assert.strictEqual((await call('/api/accounting/journals', { lines: [] }, recToken)).status, 403);
  assert.strictEqual((await call('/api/accounting/trial-balance', null, recToken)).status, 403);
  assert.strictEqual((await call('/api/pharmacy/drugs')).status, 401);
});

test('journals: unbalanced and one-sided lines are rejected, balanced posts', async () => {
  const bad = await call('/api/accounting/journals', {
    description: 'unbalanced',
    lines: [{ accountCode: '1100', debit: 100 }, { accountCode: '4100', credit: 90 }]
  }, token);
  assert.strictEqual(bad.status, 400);

  const both = await call('/api/accounting/journals', {
    description: 'both sides',
    lines: [{ accountCode: '1100', debit: 50, credit: 50 }, { accountCode: '4100', credit: 0, debit: 0 }]
  }, token);
  assert.strictEqual(both.status, 400);

  const single = await call('/api/accounting/journals', {
    description: 'one line', lines: [{ accountCode: '1100', debit: 10 }]
  }, token);
  assert.strictEqual(single.status, 400);

  const ok = await call('/api/accounting/journals', {
    description: 'manual voucher',
    lines: [{ accountCode: '1100', debit: 100.10 }, { accountCode: '4100', credit: 100.10 }]
  }, token);
  assert.strictEqual(ok.status, 201);
  assert.match(ok.body.entryNumber || ok.body.entry_number || '', /^JV\d{8}$/);
});

test('journal lines are never silently rewritten: trial balance stays balanced', async () => {
  const tb = await call('/api/accounting/trial-balance', null, token);
  assert.strictEqual(tb.status, 200);
  assert.strictEqual(tb.body.balanced, true);
  assert.strictEqual(tb.body.totalDebit, tb.body.totalCredit);
});

test('pharmacy: drug, lots, FEFO sale, stock and journal', async () => {
  const drug = await call('/api/pharmacy/drugs', {
    sku, name: 'Test Drug', unitCost: 10, sellPrice: 20, minStock: 2
  }, token);
  assert.strictEqual(drug.status, 201);

  // Two lots: the one that expires first must be consumed first.
  const soon = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  const later = new Date(Date.now() + 400 * 86400000).toISOString().slice(0, 10);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 5, lotNumber: 'LATE', expiryDate: later, unitCost: 10 }, token)).status, 201);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: 5, lotNumber: 'SOON', expiryDate: soon, unitCost: 10 }, token)).status, 201);

  const tbBefore = await call('/api/accounting/trial-balance', null, token);

  const sale = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 7 }], paymentMethod: 'cash' }, token);
  assert.strictEqual(sale.status, 201);
  assert.strictEqual(Number(sale.body.total), 140);

  const { rows: lots } = await getPool().query(
    `SELECT l.lot_number, l.quantity FROM inventory_lots l JOIN inventory_items i ON i.id = l.item_id
      WHERE i.sku = $1 ORDER BY l.lot_number`, [sku]);
  const byLot = Object.fromEntries(lots.map((l) => [l.lot_number, Number(l.quantity)]));
  assert.strictEqual(byLot.SOON, 0, 'earliest expiry consumed first');
  assert.strictEqual(byLot.LATE, 3);

  const { rows: item } = await getPool().query('SELECT quantity FROM inventory_items WHERE sku = $1', [sku]);
  assert.strictEqual(Number(item[0].quantity), 3);

  const tbAfter = await call('/api/accounting/trial-balance', null, token);
  assert.strictEqual(tbAfter.body.balanced, true);
  assert.ok(tbAfter.body.totalDebit > tbBefore.body.totalDebit, 'sale posted a journal');

  // Cannot oversell.
  const over = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 4 }] }, token);
  assert.strictEqual(over.status, 409);

  // Void restores stock and posts the reversal; second void is refused.
  const saleId = sale.body.id;
  assert.strictEqual((await call(`/api/pharmacy/sales/${saleId}/void`, { reason: 'test' }, token)).status, 200);
  const { rows: after } = await getPool().query('SELECT quantity FROM inventory_items WHERE sku = $1', [sku]);
  assert.strictEqual(Number(after[0].quantity), 10);
  assert.strictEqual((await call(`/api/pharmacy/sales/${saleId}/void`, { reason: 'again' }, token)).status, 409);

  const tbEnd = await call('/api/accounting/trial-balance', null, token);
  assert.strictEqual(tbEnd.body.balanced, true);
});

test('pharmacy: validation rejects empty or non-positive sales and bad receipts', async () => {
  assert.strictEqual((await call('/api/pharmacy/sales', { items: [] }, token)).status, 400);
  assert.strictEqual((await call('/api/pharmacy/sales', { items: [{ sku, quantity: 0 }] }, token)).status, 400);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku, quantity: -1, lotNumber: 'Z' }, token)).status, 400);
  assert.strictEqual((await call('/api/pharmacy/receive', { sku: 'NOPE-' + suffix, quantity: 1, lotNumber: 'Z' }, token)).status, 404);
});
