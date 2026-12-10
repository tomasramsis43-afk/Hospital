/**
 * Two-step shift handover.
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Cashbox-test-1234';
const sfx = Date.now().toString(36);
const names = { cashier: `ho_a_${sfx}`, accountant: `ho_b_${sfx}`, both: `ho_c_${sfx}`, reception: `ho_r_${sfx}` };
let server, base, pool;
const tokens = {};

async function call(path, { method, body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key !== false && (body !== undefined || method === 'POST' || method === 'PUT')) headers['Idempotency-Key'] = key || crypto.randomUUID();
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const k of ['cashier', 'accountant']) {
    await auth.createUser({ username: names[k], password, fullName: `HO ${k}`, roles: ['cashier'] });
    const r = await call('/api/auth/login', { body: { username: names[k], password }, key: false });
    assert.equal(r.status, 200);
    tokens[k] = r.body.token;
  }
});

test.after(async () => {
  if (server) server.close();
  if (pool) {
    await pool.query(`UPDATE shifts SET status = 'closed', closed_at = NOW(), closing_balance = opening_balance
      WHERE status <> 'closed' AND user_id IN (SELECT id FROM users WHERE username = ANY($1))`, [Object.values(names)]);
    await pool.end();
  }
});

test('handover: the receiver must count the system balance exactly; a shortage or surplus is refused', async (t) => {
  if (isDatabaseMock()) return t.skip('needs PostgreSQL');
  const a = tokens.cashier, b = tokens.accountant;
  await freeTreasury();
  const opened = await call('/api/shifts/open', { token: a, body: { countedBalance: 100, varianceReason: 'test' } });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const id = opened.body.id;
  assert.equal((await call('/api/shifts/handover', { token: a, body: { countedBalance: 100 } })).status, 200);
  assert.equal((await call('/api/shifts/current', { token: a })).body.shift, null);
  const list = (await call('/api/shifts/handovers', { token: b })).body;
  const pending = list.find((h) => h.id === id);
  assert.ok(pending);
  assert.equal(Number(pending.expectedBalance), 100);
  assert.equal(Number(pending.declaredBalance), 100);
  assert.equal((await call(`/api/shifts/${id}/receive`, { token: a, body: { countedBalance: 100 } })).status, 403);
  assert.equal((await call('/api/shifts/open', { token: b, body: { countedBalance: 100 } })).status, 409);
  // A shortage or surplus is refused outright, even with a reason; the shift stays waiting
  for (const body of [{ countedBalance: 90 }, { countedBalance: 90, varianceReason: 'short' }, { countedBalance: 110, varianceReason: 'over' }]) {
    const refused = await call(`/api/shifts/${id}/receive`, { token: b, body });
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
  }
  assert.equal((await pool.query('SELECT status FROM shifts WHERE id = $1', [id])).rows[0].status, 'pending_handover');
  const got = await call(`/api/shifts/${id}/receive`, { token: b, body: { countedBalance: 100 } });
  assert.equal(got.status, 201, JSON.stringify(got.body));
  assert.equal(got.body.variance, 0);
  assert.equal(Number(got.body.shift.openingBalance), 100);
  assert.equal(Number(got.body.shift.openingVariance), 0);
  const { rows: [old] } = await pool.query('SELECT status, variance FROM shifts WHERE id = $1', [id]);
  assert.equal(old.status, 'closed');
  assert.equal(Number(old.variance), 0);
  assert.equal((await call(`/api/shifts/${id}/receive`, { token: b, body: { countedBalance: 100 } })).status, 409);
});

test('one treasury chain: a second cashier cannot open beside an open shift, and the balance never doubles', async (t) => {
  if (isDatabaseMock()) return t.skip('needs PostgreSQL');
  const a = tokens.cashier, b = tokens.accountant;
  await freeTreasury();
  const opened = await call('/api/shifts/open', { token: a, body: { countedBalance: 300, varianceReason: 'test' } });
  assert.equal(opened.status, 201, JSON.stringify(opened.body));
  const id = opened.body.id;
  const second = await call('/api/shifts/open', { token: b, body: { countedBalance: 300, varianceReason: 'test' } });
  assert.equal(second.status, 409, 'the same cash cannot be opened twice');

  assert.equal((await call('/api/shifts/handover', { token: a, body: { countedBalance: 280 } })).status, 400, 'a shortage is refused');
  assert.equal((await call('/api/shifts/handover', { token: a, body: { countedBalance: 280, varianceReason: 'short 20' } })).status, 400, 'a reason does not help');
  assert.equal((await call('/api/shifts/handover', { token: a, body: { countedBalance: 320, varianceReason: 'over 20' } })).status, 400, 'a surplus is refused');
  assert.equal((await pool.query('SELECT status FROM shifts WHERE id = $1', [id])).rows[0].status, 'open', 'the shift stays with its holder');
  assert.equal((await call('/api/shifts/handover', { token: a, body: { countedBalance: 300 } })).status, 200);
  const got = await call(`/api/shifts/${id}/receive`, { token: b, body: { countedBalance: 300 } });
  assert.equal(got.status, 201, JSON.stringify(got.body));
  assert.equal(Number(got.body.shift.openingBalance), 300);
  const { rows: [old] } = await pool.query('SELECT variance FROM shifts WHERE id = $1', [id]);
  assert.equal(Number(old.variance), 0);
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM shifts WHERE drawer = 'treasury' AND status <> 'closed' AND branch_id = 1`);
  assert.equal(rows[0].n, 1, 'exactly one treasury shift holds the cash');
  const cur = (await call('/api/shifts/current', { token: b })).body;
  assert.equal(Number(cur.drawerBalance), 300);
});

test('one treasury shift: two cashiers opening at the same moment get one shift, the other is refused', async (t) => {
  if (isDatabaseMock()) return t.skip('needs PostgreSQL');
  const a = tokens.cashier, b = tokens.accountant;
  await freeTreasury();
  const balance = Number((await call('/api/shifts/current', { token: a })).body.drawerBalance);
  const both = await Promise.all([a, b].map((token) => call('/api/shifts/open', { token, body: { countedBalance: balance.toFixed(2) } })));
  assert.deepEqual(both.map((r) => r.status).sort(), [201, 409], JSON.stringify(both.map((r) => r.body)));
  const { rows } = await pool.query(`SELECT COUNT(*)::int AS n FROM shifts WHERE drawer = 'treasury' AND status <> 'closed' AND branch_id = 1`);
  assert.equal(rows[0].n, 1);
  const holder = both.find((r) => r.status === 201).body.id;
  assert.equal((await call('/api/shifts/handover', { token: both[0].status === 201 ? a : b, body: { countedBalance: balance.toFixed(2) } })).status, 200);
  const other = both[0].status === 201 ? b : a;
  assert.equal((await call('/api/shifts/open', { token: other, body: { countedBalance: balance.toFixed(2) } })).status, 409, 'no new shift while one waits to be received');
  assert.equal((await call(`/api/shifts/${holder}/receive`, { token: other, body: { countedBalance: balance.toFixed(2) } })).status, 201);
});
