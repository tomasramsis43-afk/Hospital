/**
 * Payroll accrual on approval and treasury disbursement.
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { fund } = require('./helpers/funds');

const password = 'Test-password-123';
const suffix = crypto.randomBytes(3).toString('hex');
const stamp = parseInt(suffix, 16);
const year = 3000 + (stamp % 2000);
const month = (stamp % 12) + 1;
let server;
let base;
let adminToken;
let accountantToken;
let receptionToken;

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
  assert.strictEqual(r.status, 200, `login ${username}: ${JSON.stringify(r.body)}`);
  return r.body.token;
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  await auth.createUser({ username: `pay_admin_${suffix}`, password, fullName: 'Payroll Admin', roles: ['super_admin'] });
  await auth.createUser({ username: `pay_acc_${suffix}`, password, fullName: 'Payroll Accountant', roles: ['accountant'] });
  await auth.createUser({ username: `pay_rec_${suffix}`, password, fullName: 'Payroll Reception', roles: ['reception'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  adminToken = await loginAs(`pay_admin_${suffix}`);
  accountantToken = await loginAs(`pay_acc_${suffix}`);
  receptionToken = await loginAs(`pay_rec_${suffix}`);
});

test.after(async () => {
  server.close();
  await getPool().end();
});

test('payroll: accrue on approve, pay from bank once, block the wrong roles', async () => {
  const denied = await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, receptionToken);
  assert.strictEqual(denied.status, 403);

  const employee = await call('/api/hr/employees', {
    employeeCode: `E-${suffix}`,
    fullName: 'موظف رواتب',
    department: 'تمريض',
    baseSalary: 3000
  }, adminToken);
  assert.strictEqual(employee.status, 201, JSON.stringify(employee.body));

  const draft = await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, adminToken);
  assert.strictEqual(draft.status, 201, JSON.stringify(draft.body));
  assert.strictEqual(draft.body.status, 'draft');
  assert.ok(Number(draft.body.totalNet) >= 2670);
  const run = await call(`/api/hr/payroll/${draft.body.id}`, null, adminToken);
  const mine = run.body.lines.find((l) => l.employeeCode === `E-${suffix}`);
  assert.ok(mine, 'employee line missing');
  assert.strictEqual(mine.gross, 3000);
  assert.strictEqual(mine.insuranceEmployee, 330);
  assert.strictEqual(mine.incomeTax, 0);
  assert.strictEqual(mine.net, 2670);

  const tooSoon = await call(`/api/hr/payroll/${draft.body.id}/pay`, { method: 'bank' }, accountantToken);
  assert.strictEqual(tooSoon.status, 409);

  const notFinance = await call(`/api/hr/payroll/${draft.body.id}/approve`, {}, accountantToken);
  assert.strictEqual(notFinance.status, 403);

  const approved = await call(`/api/hr/payroll/${draft.body.id}/approve`, {}, adminToken);
  assert.strictEqual(approved.status, 200, JSON.stringify(approved.body));
  assert.strictEqual(approved.body.status, 'approved');
  assert.ok(approved.body.journal, 'accrual journal missing');

  const { rows: [{ total_net: net }] } = await getPool().query('SELECT total_net FROM payroll_runs WHERE id = $1', [draft.body.id]);
  await fund('1200', net);
  const paid = await call(`/api/hr/payroll/${draft.body.id}/pay`, { method: 'bank' }, accountantToken);
  assert.strictEqual(paid.status, 200, JSON.stringify(paid.body));
  assert.strictEqual(paid.body.status, 'paid');
  assert.strictEqual(paid.body.paymentMethod, 'bank');
  assert.ok(paid.body.journal, 'payment journal missing');

  const again = await call(`/api/hr/payroll/${draft.body.id}/pay`, { method: 'cash' }, adminToken);
  assert.strictEqual(again.status, 409);

  const pool = getPool();
  const lines = await pool.query(
    `SELECT l.account_code, l.debit::float AS debit, l.credit::float AS credit, e.reference_type
       FROM journal_entries e
       JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_id = $1 AND e.reference_type IN ('payroll_accrual', 'payroll_payment')
      ORDER BY e.reference_type, l.account_code`,
    [String(draft.body.id)]
  );
  const byKey = Object.fromEntries(lines.rows.map((r) => [`${r.reference_type}:${r.account_code}`, r]));
  assert.ok(byKey['payroll_accrual:5300'].debit >= 3000);
  assert.ok(byKey['payroll_accrual:2410'].credit >= 2670);
  assert.ok(byKey['payroll_accrual:2420'].credit >= 330);
  assert.ok(byKey['payroll_accrual:5310'].debit >= 562.5, 'employer insurance expense');
  assert.ok(byKey['payroll_accrual:2430'].credit >= 562.5, 'employer insurance payable');
  assert.strictEqual(byKey['payroll_payment:2410'].debit, byKey['payroll_accrual:2410'].credit);
  assert.strictEqual(byKey['payroll_payment:1200'].credit, byKey['payroll_payment:2410'].debit);
});

test('payroll: absence days no longer block approval', async () => {
  const code = `A-${suffix}`;
  const emp = await call('/api/hr/employees', {
    employeeCode: code, fullName: 'موظف بغياب', department: 'مختبر', baseSalary: 3000
  }, adminToken);
  assert.strictEqual(emp.status, 201, JSON.stringify(emp.body));
  const pool = getPool();
  const periodYear = year + 1;
  for (let day = 1; day <= 30; day += 1) {
    const absent = day > 28;
    await pool.query(
      `INSERT INTO attendance_records (employee_id, work_date, check_in_at, status, branch_id)
       VALUES ($1, make_date($2,$3,$4), $5, $6, 1)`,
      [emp.body.id, periodYear, 6, day, absent ? null : new Date(Date.UTC(periodYear, 5, day, 8)), absent ? 'absent' : 'present']
    );
  }
  const draft = await call('/api/hr/payroll/generate', { year: periodYear, month: 6, workingDays: 30 }, adminToken);
  assert.strictEqual(draft.status, 201, JSON.stringify(draft.body));
  const run = await call(`/api/hr/payroll/${draft.body.id}`, null, adminToken);
  const mine = run.body.lines.find((l) => l.employeeCode === code);
  assert.strictEqual(mine.gross, 3000);
  assert.strictEqual(mine.absenceDeduction, 200);
  assert.strictEqual(mine.insuranceEmployee, 330);
  assert.strictEqual(mine.net, 2470);
  const approved = await call(`/api/hr/payroll/${draft.body.id}/approve`, {}, adminToken);
  assert.strictEqual(approved.status, 200, JSON.stringify(approved.body));
});
