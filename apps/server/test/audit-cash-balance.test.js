/** Audit rows carry the actor name and the branch cash balance before and after the movement. */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = `Au-${crypto.randomUUID()}`;
const sfx = String(Date.now()).slice(-7);
let server, base, pool, tok;

async function call(path, who, body) {
  const res = await fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok[who]}`, 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body)
  });
  const json = await res.json().catch(() => ({}));
  assert.ok(res.status < 300, `${path} -> ${res.status} ${JSON.stringify(json)}`);
  return json;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  tok = {};
  for (const [key, role] of [['rec', 'reception'], ['cash', 'cashier'], ['admin', 'super_admin']]) {
    await auth.createUser({ username: `au_${key}_${sfx}`, password, fullName: `au ${key}`, roles: [role] });
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: `au_${key}_${sfx}`, password })
    });
    tok[key] = (await res.json()).token;
  }
});
test.after(() => server.close());

test('a cash payment moves cash_before to cash_after by its amount and names the cashier', async () => {
  const svc = await call('/api/services', 'admin', { code: `AU-${sfx}`, nameAr: `خدمة تدقيق ${sfx}`, category: 'procedure', price: '250' });
  await freeTreasury();
  await call('/api/shifts/open', 'cash', { countedBalance: '0', varianceReason: 'اختبار' });
  const patient = await call('/api/patients', 'rec', { fullName: `مريض تدقيق ${sfx}`, phone: `013${sfx}4`, confirmNotDuplicate: true });
  const inv = await call('/api/invoices', 'rec', { patientId: patient.id, items: [{ serviceId: svc.id }] });
  await call(`/api/invoices/${inv.id}/approve`, 'cash', {});
  await call(`/api/invoices/${inv.id}/pay`, 'cash', { amount: 250, method: 'cash', bookReceiptNumber: `A${sfx}` });
  const { rows } = await pool.query(
    `SELECT actor_name, cash_before, cash_after FROM audit_log
      WHERE entity = 'invoice' AND entity_id = $1 AND cash_after IS NOT NULL ORDER BY id`, [String(inv.id)]);
  const last = rows[rows.length - 1];
  assert.ok(last, 'the payment wrote an audit row');
  assert.equal(last.actor_name, 'au cash');
  assert.equal(Math.round((Number(last.cash_after) - Number(last.cash_before)) * 100) / 100, 250);
});

test('non-cash actions skip the cash balance; only cash movements carry it', async () => {
  const { isCashAction } = require('../src/core/audit/audit');
  assert.ok(isCashAction('invoice.pay') && isCashAction('shift.close') && isCashAction('patient.deposit'));
  assert.ok(!isCashAction('patient.create') && !isCashAction('invoice.approve') && !isCashAction('hr.shift_assign'));
  const patient = await call('/api/patients', 'rec', { fullName: `مريض بلا نقدية ${sfx}`, phone: `014${sfx}5`, confirmNotDuplicate: true });
  const { rows: [row] } = await pool.query(
    "SELECT branch_id, cash_before, cash_after FROM audit_log WHERE action = 'patient.create' AND entity_id = $1", [String(patient.id)]);
  assert.ok(row, 'patient.create wrote an audit row');
  assert.ok(row.branch_id != null, 'the row has a branch, so it was eligible for a balance before');
  assert.equal(row.cash_after, null);
  assert.equal(row.cash_before, null);
});
