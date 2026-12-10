/** Treasury statement, variances, deposits and approval limits. Needs a migrated DATABASE_URL. */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Treasury-test-1234';
const sfx = Date.now().toString(36);
const roles = { cashier: ['cashier'], sup: ['cashier_supervisor'], accountant: ['accountant'], director: ['financial_director'] };
const tokens = {};
let server, base, pool, shiftId, itemId, before;

async function call(path, { method, body, token } = {}) {
  const headers = { 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'), headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const statement = async (query = '') => (await call(`/api/cashbox/statement${query}`, { token: tokens.accountant })).body;
const live = (t) => { if (isDatabaseMock() || !base) { t.skip('requires real DATABASE_URL'); return false; } return true; };

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [name, list] of Object.entries(roles)) {
    const username = `ts_${name}_${sfx}`;
    await auth.createUser({ username, password, fullName: `TS ${name}`, roles: list });
    tokens[name] = (await call('/api/auth/login', { body: { username, password } })).body.token;
  }
});

test.after(async () => {
  if (server) server.close();
  if (pool) {
    await call('/api/cashbox/settings', { method: 'PUT', body: { drawerMax: 0, directorApprovalAbove: 0 }, token: tokens.accountant }).catch(() => {});
    await pool.end().catch(() => {});
  }
});

test('opening: denominations must add up and a handover difference needs a reason', async (t) => {
  if (!live(t)) return;
  before = await statement();
  const { rows: [prev] } = await pool.query(
    "SELECT closing_balance FROM shifts WHERE branch_id = 1 AND status = 'closed' AND closing_balance IS NOT NULL ORDER BY closed_at DESC, id DESC LIMIT 1");
  const counted = (Number(prev?.closing_balance || 0) + 1000).toFixed(2);
  await freeTreasury();
  const wrongSum = await call('/api/shifts/open', { body: { countedBalance: counted, counts: { 200: 1 }, varianceReason: 'x' }, token: tokens.cashier });
  assert.equal(wrongSum.status, 400);
  if (prev) {
    await freeTreasury();
    const noReason = await call('/api/shifts/open', { body: { countedBalance: counted }, token: tokens.cashier });
    assert.equal(noReason.status, 400);
  }
  await freeTreasury();
  const opened = await call('/api/shifts/open', { body: { countedBalance: counted, varianceReason: 'عهدة إضافية' }, token: tokens.cashier });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  shiftId = opened.body.id;
});

test('statement carries the opening balance, totals and the document behind each line', async (t) => {
  if (!live(t)) return;
  itemId = (await call('/api/cashbox/income-items', { body: { nameAr: `بند ${sfx}` }, token: tokens.accountant })).body.id;
  const receipt = await call('/api/cashbox/receipts', { body: { itemId, amount: '500', payerName: 'شركة س' }, token: tokens.cashier });
  assert.equal(receipt.status, 201, JSON.stringify(receipt.body));
  const all = await statement();
  const line = all.lines.find((l) => l.receiptNumber === receipt.body.receiptNumber);
  assert.equal(line.category, 'otherIncome');
  assert.equal(line.party, 'شركة س');
  assert.equal(line.actor, 'TS cashier');
  assert.equal(line.shiftId, shiftId);
  assert.equal(all.closingBalance, Math.round((all.openingBalance + all.totalDebit - all.totalCredit) * 100) / 100);

  const future = await statement('?from=2999-01-01');
  assert.equal(future.lines.length, 0);
  assert.equal(future.openingBalance, all.closingBalance, 'earlier movements form the opening balance');
  assert.equal(future.closingBalance, all.closingBalance);

  const detail = await call(`/api/cashbox/statement/entries/${line.entryId}`, { token: tokens.accountant });
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.body.lines.map((l) => l.code), ['1100', '4300']);
  assert.ok(detail.body.history.some((h) => h.action === 'cashbox.collect'));
});

test('deposit leaves the drawer, posts a journal and cannot overdraw', async (t) => {
  if (!live(t)) return;
  const drawer = async () => Number((await call('/api/shifts/current', { token: tokens.cashier })).body.shift.expectedBalance);
  const start = await drawer();
  const tooMuch = await call('/api/cashbox/deposits', { body: { amount: String(start + 1), destination: 'bank', slipNumber: 'S1' }, token: tokens.cashier });
  assert.equal(tooMuch.status, 409);
  const ok = await call('/api/cashbox/deposits', { body: { amount: '200', destination: 'main_safe', slipNumber: 'S2' }, token: tokens.cashier });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(await drawer(), start - 200);
  const line = (await statement()).lines.find((l) => l.reference === ok.body.depositNumber);
  assert.equal(line.category, 'deposits');
  assert.equal(line.credit, 200);
});

test('large expenses need the financial director; attachments are checked; pending is not outflow', async (t) => {
  if (!live(t)) return;
  await call('/api/cashbox/settings', { method: 'PUT', body: { drawerMax: 100, directorApprovalAbove: 50 }, token: tokens.accountant });
  assert.equal((await call('/api/shifts/current', { token: tokens.cashier })).body.shift.drawerMax, 100);
  const bad = await call('/api/cashbox/expenses', { body: { amount: '60', beneficiary: 'م', reason: 'س', attachment: { name: 'x.png', type: 'image/png', data: Buffer.from('<svg>').toString('base64') } }, token: tokens.cashier });
  assert.equal(bad.status, 400);
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]).toString('base64');
  const req = await call('/api/cashbox/expenses', { body: { amount: '60', beneficiary: 'م', reason: 'س', attachment: { name: 'x.png', type: 'image/png', data: png } }, token: tokens.cashier });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  const ops = (await call('/api/cashbox/operations?type=cash_expense', { token: tokens.accountant })).body;
  assert.ok(Array.isArray(ops), JSON.stringify(ops));
  assert.equal(ops.find((o) => o.reference === req.body.requestNumber)?.flow, 'neutral', JSON.stringify(ops.slice(0, 2)));
  const file = await call(`/api/cashbox/expenses/${req.body.id}/attachment`, { token: tokens.accountant });
  assert.equal(file.body.data, png);
  const byAccountant = await call(`/api/cashbox/expenses/${req.body.id}/decision`, { body: { decision: 'approve' }, token: tokens.accountant });
  assert.equal(byAccountant.status, 403);
  const byDirector = await call(`/api/cashbox/expenses/${req.body.id}/decision`, { body: { decision: 'approve' }, token: tokens.director });
  assert.equal(byDirector.status, 200, JSON.stringify(byDirector.body));
});

test('closing a short drawer needs a reason, posts the shortage and reconciles', async (t) => {
  if (!live(t)) return;
  const expected = Number((await call('/api/shifts/current', { token: tokens.cashier })).body.shift.expectedBalance);
  const closingBalance = (expected - 5).toFixed(2);
  const noReason = await call(`/api/shifts/${shiftId}/close`, { body: { closingBalance }, token: tokens.sup });
  assert.equal(noReason.status, 400);
  const closed = await call(`/api/shifts/${shiftId}/close`, { body: { closingBalance, varianceReason: 'خطأ فكة' }, token: tokens.sup });
  assert.equal(closed.status, 200, JSON.stringify(closed.body));
  const after = await statement();
  const shortage = after.lines.find((l) => l.category === 'variances' && l.shiftId === shiftId && l.credit === 5);
  assert.equal(shortage.item, 'خطأ فكة');
  assert.equal(after.reconciliation.difference, before.reconciliation.difference, 'new movements keep drawer and ledger in step');
  const report = (await call(`/api/shifts/${shiftId}/report`, { token: tokens.sup })).body;
  assert.equal(report.variance, -5);
  assert.equal(report.deposits, 200);
  assert.equal(report.expenses, 60);
});
