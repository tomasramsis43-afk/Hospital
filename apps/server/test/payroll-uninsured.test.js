/**
 * Non-insured employees: payroll skips social insurance (employee and employer),
 * the accrual journal still balances, and the flag round-trips through the API.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { annualTax } = require('../src/core/egypt/payrollRules');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
const stamp = parseInt(suffix, 16);
// A far-future period so this run never collides with other payroll tests.
const year = 6000 + (stamp % 2000);
const month = (stamp % 12) + 1;
let server;
let base;
let adminToken;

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
  await auth.createUser({ username: `unins_admin_${suffix}`, password, fullName: 'Unins Admin', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  const login = await call('/api/auth/login', { username: `unins_admin_${suffix}`, password });
  assert.strictEqual(login.status, 200, JSON.stringify(login.body));
  adminToken = login.body.token;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('employees are insured by default and the flag can be switched off and on', async () => {
  const created = await call('/api/hr/employees', {
    employeeCode: `I-${suffix}`, fullName: 'موظف مؤمن', department: 'تمريض', baseSalary: 5000
  }, adminToken);
  assert.strictEqual(created.status, 201, JSON.stringify(created.body));
  assert.strictEqual(created.body.isInsured, true);

  const off = await call(`/api/hr/employees/${created.body.id}`, { isInsured: false }, adminToken, 'PATCH');
  assert.strictEqual(off.status, 200, JSON.stringify(off.body));
  assert.strictEqual(off.body.isInsured, false);
  assert.strictEqual(off.body.baseSalary, 5000, 'other fields survive a partial patch');

  const on = await call(`/api/hr/employees/${created.body.id}`, { isInsured: true }, adminToken, 'PATCH');
  assert.strictEqual(on.body.isInsured, true);
});

test('payroll charges no insurance to a non-insured employee and the accrual still balances', async () => {
  const insured = await call('/api/hr/employees', {
    employeeCode: `PI-${suffix}`, fullName: 'موظف مؤمن للمسير', department: 'مختبر', baseSalary: 30000
  }, adminToken);
  const free = await call('/api/hr/employees', {
    employeeCode: `PU-${suffix}`, fullName: 'موظف غير مؤمن', department: 'مختبر', baseSalary: 30000, isInsured: false
  }, adminToken);
  assert.strictEqual(free.status, 201, JSON.stringify(free.body));
  assert.strictEqual(free.body.isInsured, false);

  const draft = await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, adminToken);
  assert.strictEqual(draft.status, 201, JSON.stringify(draft.body));
  const run = await call(`/api/hr/payroll/${draft.body.id}`, null, adminToken);
  const lineOf = (code) => run.body.lines.find((l) => l.employeeCode === code);
  const a = lineOf(`PI-${suffix}`);
  const b = lineOf(`PU-${suffix}`);
  assert.ok(a && b, 'both employees need a payroll line');

  assert.ok(a.insuranceEmployee > 0 && a.insuranceEmployer > 0, 'insured employee pays insurance');
  assert.strictEqual(b.insuranceEmployee, 0);
  assert.strictEqual(b.insuranceEmployer, 0);
  const expectedTax = Math.round(annualTax(30000 * 12 - 20000) / 12 * 100) / 100;
  assert.strictEqual(b.incomeTax, expectedTax);
  assert.strictEqual(b.net, Math.round((30000 - expectedTax) * 100) / 100);
  assert.ok(b.incomeTax > a.incomeTax, 'no insurance deduction raises taxable pay');

  const approved = await call(`/api/hr/payroll/${draft.body.id}/approve`, {}, adminToken);
  assert.strictEqual(approved.status, 200, JSON.stringify(approved.body));
  const { rows } = await getPool().query(
    `SELECT COALESCE(SUM(l.debit),0)::float AS d, COALESCE(SUM(l.credit),0)::float AS c
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_id = $1 AND e.reference_type = 'payroll_accrual'`, [String(draft.body.id)]);
  assert.ok(rows[0].d > 0);
  assert.ok(Math.abs(rows[0].d - rows[0].c) < 0.005, 'accrual journal must balance');
});
