/**
 * Variable pay: allowance/bonus/overtime add to the month, a penalty takes from it.
 * Insurance stays on the basic wage, tax follows the pay actually earned, the accrual journal
 * balances, and the period locks once the run is approved. Needs a migrated database.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { calculate } = require('../src/core/egypt/payrollRules');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
const stamp = parseInt(suffix, 16);
// Inside the 2020-2100 range the API accepts, far from real payroll periods.
const year = 2050 + (stamp % 40);
const month = (stamp % 12) + 1;
let server, base, adminToken, receptionToken;
let empId;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const adj = (extra) => ({ employeeId: empId, year, month, kind: 'bonus', amount: 1000, ...extra });

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `vp_admin_${suffix}`, password, fullName: 'VP Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `vp_rec_${suffix}`, password, fullName: 'VP Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = (await call('/api/auth/login', { username: `vp_admin_${suffix}`, password })).body.token;
  receptionToken = (await call('/api/auth/login', { username: `vp_rec_${suffix}`, password })).body.token;
  const e = await call('/api/hr/employees', { employeeCode: `V-${suffix}`, fullName: 'موظف أجر متغير', department: 'مختبر', baseSalary: 10000 }, adminToken);
  assert.strictEqual(e.status, 201, JSON.stringify(e.body));
  empId = e.body.id;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('only HR managers can add adjustments, and bad input is rejected', async () => {
  assert.strictEqual((await call('/api/hr/payroll-adjustments', adj(), receptionToken)).status, 403);
  assert.strictEqual((await call('/api/hr/payroll-adjustments', adj({ amount: 0 }), adminToken)).status, 400);
  assert.strictEqual((await call('/api/hr/payroll-adjustments', adj({ amount: '12.345' }), adminToken)).status, 400);
  assert.strictEqual((await call('/api/hr/payroll-adjustments', adj({ kind: 'loan' }), adminToken)).status, 400);
  assert.strictEqual((await call('/api/hr/payroll-adjustments', adj({ month: 13 }), adminToken)).status, 400);
  assert.strictEqual((await call('/api/hr/payroll-adjustments', adj({ employeeId: 2147483000 }), adminToken)).status, 404);
});

test('variable pay flows into the payroll line and the accrual balances', async () => {
  const a1 = await call('/api/hr/payroll-adjustments', adj({ kind: 'bonus', amount: '1500.50' }), adminToken);
  const a2 = await call('/api/hr/payroll-adjustments', adj({ kind: 'overtime', amount: 500, note: 'ساعات إضافية' }), adminToken);
  const a3 = await call('/api/hr/payroll-adjustments', adj({ kind: 'penalty', amount: 200 }), adminToken);
  const mistake = await call('/api/hr/payroll-adjustments', adj({ kind: 'allowance', amount: 99 }), adminToken);
  for (const r of [a1, a2, a3, mistake]) assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual(a3.body.isDeduction, true);
  const ids = new Set([a1, a2, a3, mistake].map((r) => r.body.id));
  assert.strictEqual(ids.size, 4, 'each response carries its own adjustment id, not the employee id');

  const removed = await call(`/api/hr/payroll-adjustments/${mistake.body.id}`, null, adminToken, 'DELETE');
  assert.strictEqual(removed.status, 200, JSON.stringify(removed.body));

  const list = await call(`/api/hr/payroll-adjustments?year=${year}&month=${month}`, null, adminToken);
  assert.strictEqual(list.body.locked, false);
  assert.strictEqual(list.body.items.length, 3, 'voided rows are hidden');

  const draft = await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, adminToken);
  assert.strictEqual(draft.status, 201, JSON.stringify(draft.body));
  const run = await call(`/api/hr/payroll/${draft.body.id}`, null, adminToken);
  const line = run.body.lines.find((l) => l.employeeCode === `V-${suffix}`);
  assert.ok(line, 'payroll line missing');

  const variable = 2000.5;
  const earned = 10000 + variable - 200;
  const expected = calculate({ base: 10000, earned });
  assert.strictEqual(line.variablePay, variable);
  assert.strictEqual(line.penaltyDeduction, 200);
  assert.strictEqual(line.gross, 10000 + variable);
  assert.strictEqual(line.insuranceEmployee, expected.insuranceEmployee, 'insurance stays on the basic wage');
  assert.strictEqual(line.insuranceEmployer, expected.insuranceEmployer);
  assert.strictEqual(line.incomeTax, expected.incomeTax);
  const net = Math.round((10000 + variable - 200 - expected.insuranceEmployee - expected.incomeTax) * 100) / 100;
  assert.strictEqual(line.net, net);

  // Regenerating the draft gives the same line, not a double count.
  const again = await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, adminToken);
  const run2 = await call(`/api/hr/payroll/${again.body.id}`, null, adminToken);
  assert.strictEqual(run2.body.lines.find((l) => l.employeeCode === `V-${suffix}`).net, net);

  const approved = await call(`/api/hr/payroll/${again.body.id}/approve`, {}, adminToken);
  assert.strictEqual(approved.status, 200, JSON.stringify(approved.body));
  const { rows } = await getPool().query(
    `SELECT COALESCE(SUM(l.debit),0)::float AS d, COALESCE(SUM(l.credit),0)::float AS c
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_id = $1 AND e.reference_type = 'payroll_accrual'`, [String(again.body.id)]);
  assert.ok(Math.abs(rows[0].d - rows[0].c) < 0.005, 'accrual journal must balance');
});

test('the period is locked after approval', async () => {
  const locked = await call('/api/hr/payroll-adjustments', adj({ amount: 50 }), adminToken);
  assert.strictEqual(locked.status, 409);
  const list = await call(`/api/hr/payroll-adjustments?year=${year}&month=${month}`, null, adminToken);
  assert.strictEqual(list.body.locked, true);
  const id = list.body.items[0].id;
  assert.strictEqual((await call(`/api/hr/payroll-adjustments/${id}`, null, adminToken, 'DELETE')).status, 409);
});

test('a penalty larger than the pay never makes the line negative', async () => {
  const y2 = year + 1;
  const e = await call('/api/hr/employees', { employeeCode: `VP-${suffix}`, fullName: 'جزاء كبير', department: 'مختبر', baseSalary: 3000 }, adminToken);
  const r = await call('/api/hr/payroll-adjustments', { employeeId: e.body.id, year: y2, month, kind: 'penalty', amount: 9000 }, adminToken);
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  const draft = await call('/api/hr/payroll/generate', { year: y2, month, workingDays: 30 }, adminToken);
  const run = await call(`/api/hr/payroll/${draft.body.id}`, null, adminToken);
  const line = run.body.lines.find((l) => l.employeeCode === `VP-${suffix}`);
  assert.strictEqual(line.penaltyDeduction, 3000, 'capped at what was earned');
  assert.ok(line.net >= 0, `net must not be negative, got ${line.net}`);
  const approved = await call(`/api/hr/payroll/${draft.body.id}/approve`, {}, adminToken);
  assert.strictEqual(approved.status, 200, JSON.stringify(approved.body));
});
