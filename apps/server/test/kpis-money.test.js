/**
 * The KPI cards and the hospital dashboard give money figures (revenue, amounts owed) only to
 * report:financial; a role with report:operational alone sees the counts.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = `Km-${crypto.randomBytes(9).toString('hex')}`;
const sfx = crypto.randomBytes(3).toString('hex');
let server;
let base;
const tokens = {};

async function call(path, { body, token } = {}) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  const auth = require('../src/modules/auth/auth.service');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, roles] of [['quality', ['quality']], ['accountant', ['accountant']]]) {
    const username = `km_${k}_${sfx}`;
    await auth.createUser({ username, password, fullName: `KM ${k}`, roles });
    const r = await call('/api/auth/login', { body: { username, password } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    tokens[k] = r.body.token;
  }
});
test.after(async () => {
  if (server) server.close();
  await getPool().end().catch(() => {});
});

test('operational reports carry no money figures; financial ones do', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  const opK = await call('/api/reports/kpis', { token: tokens.quality });
  assert.strictEqual(opK.status, 200, JSON.stringify(opK.body));
  assert.ok('visitsToday' in opK.body && 'unpaidInvoices' in opK.body);
  assert.ok(!('todayRevenue' in opK.body) && !('unpaidAmount' in opK.body), JSON.stringify(opK.body));

  const opD = await call('/api/reports/dashboard?period=week', { token: tokens.quality });
  assert.strictEqual(opD.status, 200, JSON.stringify(opD.body));
  assert.ok(opD.body.summary.visits && !('revenue' in opD.body.summary));
  assert.ok(!('revenue' in opD.body.trends) && !('revenueByHour' in opD.body));
  assert.ok(opD.body.series.length && opD.body.series.every((s) => !('revenue' in s) && !('prevRevenue' in s) && 'visits' in s));

  const fiK = await call('/api/reports/kpis', { token: tokens.accountant });
  assert.ok('todayRevenue' in fiK.body && 'unpaidAmount' in fiK.body);
  const fiD = await call('/api/reports/dashboard?period=week', { token: tokens.accountant });
  assert.ok(fiD.body.summary.revenue && 'revenueByHour' in fiD.body && 'revenue' in fiD.body.series[0]);
});
