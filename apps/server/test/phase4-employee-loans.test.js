/**
 * Employee advances and loans: request, approval by someone else, disbursement from the main safe
 * or bank (Dr 1500 / Cr 1110|1200), monthly installments taken by payroll (Cr 1500 in the accrual),
 * never more than the employee's net, and settlement once the principal is recovered.
 * Needs a migrated database.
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
const year = 2030 + (stamp % 18);
const month = (stamp % 9) + 1; // four consecutive months stay inside one year
let server, base, hr1, hr2, finance, reception;
let empId, poorId;

async function call(path, body, tok, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(tok && { Authorization: `Bearer ${tok}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

async function login(name, roles) {
  await auth.createUser({ username: `${name}_${suffix}`, password, fullName: name, roles });
  return (await call('/api/auth/login', { username: `${name}_${suffix}`, password })).body.token;
}

async function journal(referenceType, referenceId) {
  const { rows } = await getPool().query(
    `SELECT l.account_code, l.debit::float AS debit, l.credit::float AS credit
       FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_type = $1 AND e.reference_id = $2`, [referenceType, String(referenceId)]);
  return rows;
}

async function runPayroll(m) {
  const draft = await call('/api/hr/payroll/generate', { year, month: m, workingDays: 30 }, hr1);
  assert.strictEqual(draft.status, 201, JSON.stringify(draft.body));
  return draft.body.id;
}

async function lineOf(runId, id) {
  const run = await call(`/api/hr/payroll/${runId}`, null, hr1);
  return run.body.lines.find((l) => l.employeeId === id);
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  hr1 = await login('ln_hr1', ['general_manager']);
  hr2 = await login('ln_hr2', ['general_manager']);
  finance = await login('ln_fin', ['financial_director']);
  reception = await login('ln_rec', ['reception']);
  const e = await call('/api/hr/employees', { employeeCode: `L-${suffix}`, fullName: 'موظف سلفة', department: 'مختبر', baseSalary: 10000 }, hr1);
  assert.strictEqual(e.status, 201, JSON.stringify(e.body));
  empId = e.body.id;
  const p = await call('/api/hr/employees', { employeeCode: `LP-${suffix}`, fullName: 'موظف راتب صغير', department: 'مختبر', baseSalary: 1500 }, hr1);
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  poorId = p.body.id;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

const loan = (extra) => ({ employeeId: empId, kind: 'loan', principal: 3000, installments: 3, startYear: year, startMonth: month, ...extra });

test('permissions and validation', async () => {
  assert.strictEqual((await call('/api/hr/loans', null, reception)).status, 403);
  assert.strictEqual((await call('/api/hr/loans', loan(), reception)).status, 403);
  assert.strictEqual((await call('/api/hr/loans', loan({ kind: 'gift' }), hr1)).status, 400);
  assert.strictEqual((await call('/api/hr/loans', loan({ principal: 0 }), hr1)).status, 400);
  assert.strictEqual((await call('/api/hr/loans', loan({ installments: 61 }), hr1)).status, 400);
  assert.strictEqual((await call('/api/hr/loans', loan({ employeeId: 2147483000 }), hr1)).status, 404);
});

test('a rejection needs a reason, and a cancelled request never pays out', async () => {
  const r = await call('/api/hr/loans', loan({ kind: 'advance', principal: 500 }), hr1);
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual(r.body.installments, 1, 'an advance is one installment');
  assert.strictEqual((await call(`/api/hr/loans/${r.body.id}/decision`, { decision: 'reject' }, hr2)).status, 400);
  const rej = await call(`/api/hr/loans/${r.body.id}/decision`, { decision: 'reject', note: 'تجاوز الحد' }, hr2);
  assert.strictEqual(rej.body.status, 'rejected');
  assert.strictEqual((await call(`/api/hr/loans/${r.body.id}/disburse`, { method: 'cash' }, finance)).status, 409);

  const c = await call('/api/hr/loans', loan({ kind: 'advance', principal: 400 }), hr1);
  assert.strictEqual((await call(`/api/hr/loans/${c.body.id}/cancel`, {}, hr1)).body.status, 'cancelled');
  assert.strictEqual((await call(`/api/hr/loans/${c.body.id}/decision`, { decision: 'approve' }, hr2)).status, 409);
});

test('loan: approval by another person, disbursement, three installments, settlement', async () => {
  const req = await call('/api/hr/loans', loan(), hr1);
  assert.strictEqual(req.status, 201, JSON.stringify(req.body));
  const id = req.body.id;
  assert.strictEqual(req.body.installmentAmount, 1000);
  assert.strictEqual((await call('/api/hr/loans', loan({ principal: 100 }), hr1)).status, 409, 'one open request at a time');

  assert.strictEqual((await call(`/api/hr/loans/${id}/decision`, { decision: 'approve' }, hr1)).status, 403, 'requester cannot approve');
  assert.strictEqual((await call(`/api/hr/loans/${id}/disburse`, { method: 'cash' }, finance)).status, 409, 'not approved yet');
  assert.strictEqual((await call(`/api/hr/loans/${id}/decision`, { decision: 'approve' }, hr2)).body.status, 'approved');
  assert.strictEqual((await call(`/api/hr/loans/${id}/disburse`, { method: 'cash' }, hr1)).status, 403, 'HR does not pay out');
  await fund('1110', 3000);
  const paid = await call(`/api/hr/loans/${id}/disburse`, { method: 'cash' }, finance);
  assert.strictEqual(paid.status, 200, JSON.stringify(paid.body));
  assert.strictEqual(paid.body.status, 'disbursed');
  assert.ok(paid.body.disburseEntryNumber);
  const out = await journal('employee_loan', id);
  assert.deepStrictEqual(out.map((l) => [l.account_code, l.debit, l.credit]).sort(),
    [['1110', 0, 3000], ['1500', 3000, 0]]);
  assert.strictEqual((await call(`/api/hr/loans/${id}/cancel`, {}, hr1)).status, 409, 'paid out cannot be cancelled');

  for (let i = 0; i < 3; i++) {
    const runId = await runPayroll(month + i);
    if (i === 0) await runPayroll(month); // regenerating the draft does not take the installment twice
    const line = await lineOf(runId, empId);
    assert.strictEqual(line.loanDeduction, 1000);
    assert.ok(Math.abs(line.gross - line.deductions - line.net) < 0.005);
    assert.strictEqual((await call(`/api/hr/payroll/${runId}/approve`, {}, hr2)).status, 200);
    const acc = await journal('payroll_accrual', runId);
    const d = acc.reduce((s, l) => s + l.debit, 0);
    const c = acc.reduce((s, l) => s + l.credit, 0);
    assert.ok(Math.abs(d - c) < 0.005, 'accrual balances');
    const credit1500 = acc.filter((l) => l.account_code === '1500').reduce((s, l) => s + l.credit, 0);
    assert.ok(credit1500 >= 1000, 'installment credits advances receivable');
    const now = (await call(`/api/hr/loans?employeeId=${empId}`, null, hr1)).body.find((l) => l.id === id);
    assert.strictEqual(now.repaid, 1000 * (i + 1));
    assert.strictEqual(now.status, i === 2 ? 'settled' : 'disbursed');
  }
});

test('installments never take more than the net pay', async () => {
  const r = await call('/api/hr/loans', { employeeId: poorId, kind: 'advance', principal: 5000, startYear: year, startMonth: month + 3 }, hr1);
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  await call(`/api/hr/loans/${r.body.id}/decision`, { decision: 'approve' }, hr2);
  await fund('1200', 5000);
  assert.strictEqual((await call(`/api/hr/loans/${r.body.id}/disburse`, { method: 'bank' }, finance)).status, 200);
  const runId = await runPayroll(month + 3);
  const line = await lineOf(runId, poorId);
  assert.ok(line.loanDeduction > 0 && line.loanDeduction < 5000);
  assert.strictEqual(line.net, 0);
  // Remaining balance waits for the next month.
  const after = (await call(`/api/hr/loans?employeeId=${poorId}`, null, hr1)).body[0];
  assert.strictEqual(after.status, 'disbursed');
});
