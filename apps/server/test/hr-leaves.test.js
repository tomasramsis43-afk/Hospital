/**
 * HR leaves: request, approval, balance, attendance effect and payroll.
 * Needs an empty, migrated database in DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Test-password-123';
let server; let base;
const tok = {};

async function call(path, body, token, method) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'Content-Type': 'application/json', ...(token && { Authorization: `Bearer ${token}` }) },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json() };
}
const att = async (employeeId) => (await getPool().query(
  'SELECT work_date::text AS d, status FROM attendance_records WHERE employee_id = $1 ORDER BY work_date', [employeeId])).rows;

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  for (const [username, role] of [['lv_gm', 'general_manager'], ['lv_desk', 'reception']]) {
    await auth.createUser({ username, password, fullName: username, roles: [role] });
  }
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const username of ['lv_gm', 'lv_desk']) tok[username] = (await call('/api/auth/login', { username, password })).body.token;
});

test.after(async () => {
  server.close();
  await getPool().end();
});

let emp;
const gm = () => tok.lv_gm;

test('requests are validated and only HR managers write', async () => {
  emp = (await call('/api/hr/employees', { fullName: 'موظف إجازات', baseSalary: 3000 }, gm())).body;
  const ok = { employeeId: emp.id, type: 'annual', startDate: '2025-02-03', endDate: '2025-02-04' };
  assert.equal((await call('/api/hr/leaves', ok, tok.lv_desk)).status, 403);
  assert.equal((await call('/api/hr/leaves', { ...ok, type: 'x' }, gm())).status, 400);
  assert.equal((await call('/api/hr/leaves', { ...ok, endDate: '2025-02-01' }, gm())).status, 400, 'end before start');
  assert.equal((await call('/api/hr/leaves', { ...ok, endDate: '2025-12-31' }, gm())).status, 400, 'too long');
  assert.equal((await call('/api/hr/leaves', { ...ok, employeeId: 999999 }, gm())).status, 404);
  const types = (await call('/api/hr/leaves/types', null, gm())).body;
  assert.ok(types.some((t) => t.id === 'unpaid'));
});

test('annual leave draws from the balance; overlaps and over-requests are refused', async () => {
  assert.deepEqual((await call(`/api/hr/leaves/balance/${emp.id}?year=2025`, null, gm())).body,
    { year: 2025, entitlement: 21, used: 0, pending: 0, remaining: 21 });
  const r = await call('/api/hr/leaves', { employeeId: emp.id, type: 'annual', startDate: '2025-03-01', endDate: '2025-03-05', reason: 'سفر' }, gm());
  assert.equal(r.status, 201);
  assert.equal(r.body.status, 'pending');
  assert.equal(r.body.days, 5);
  const bal = (await call(`/api/hr/leaves/balance/${emp.id}?year=2025`, null, gm())).body;
  assert.equal(bal.pending, 5); assert.equal(bal.remaining, 16);
  const overlap = await call('/api/hr/leaves', { employeeId: emp.id, type: 'sick', startDate: '2025-03-05', endDate: '2025-03-06' }, gm());
  assert.equal(overlap.status, 409);
  const tooMuch = await call('/api/hr/leaves', { employeeId: emp.id, type: 'annual', startDate: '2025-06-01', endDate: '2025-06-20' }, gm());
  assert.equal(tooMuch.status, 409, '20 days > 16 left');
  emp.firstLeave = r.body.id;
});

test('approval writes the days to attendance, once, and the balance moves from pending to used', async () => {
  const res = await call(`/api/hr/leaves/${emp.firstLeave}/approve`, { note: 'موافق' }, gm());
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 'approved');
  const rows = await att(emp.id);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((x) => x.status === 'leave'));
  const bal = (await call(`/api/hr/leaves/balance/${emp.id}?year=2025`, null, gm())).body;
  assert.equal(bal.used, 5); assert.equal(bal.pending, 0);
  assert.equal((await call(`/api/hr/leaves/${emp.firstLeave}/approve`, {}, gm())).status, 409, 'decided once');
});

test('a rejected request changes nothing; cancelling an approved one takes the days back', async () => {
  const r = (await call('/api/hr/leaves', { employeeId: emp.id, type: 'casual', startDate: '2025-04-01', endDate: '2025-04-02' }, gm())).body;
  assert.equal((await call(`/api/hr/leaves/${r.id}/reject`, { note: 'ضغط عمل' }, gm())).body.status, 'rejected');
  assert.equal((await att(emp.id)).length, 5);
  assert.equal((await call(`/api/hr/leaves/balance/${emp.id}?year=2025`, null, gm())).body.used, 5);

  const c = await call(`/api/hr/leaves/${emp.firstLeave}/cancel`, {}, gm());
  assert.equal(c.body.status, 'cancelled');
  assert.equal((await att(emp.id)).length, 0);
  assert.equal((await call(`/api/hr/leaves/balance/${emp.id}?year=2025`, null, gm())).body.remaining, 21);
  assert.equal((await call(`/api/hr/leaves/${emp.firstLeave}/cancel`, {}, gm())).status, 409);
  const pending = (await call('/api/hr/leaves?status=rejected', null, gm())).body;
  assert.ok(pending.some((l) => l.id === r.id && l.employeeName === 'موظف إجازات'));
});

test('payroll: paid leave is not deducted, unpaid leave is', async () => {
  // March 2024: the first 5 days are leave, the other 25 are worked
  const mk = async (name) => (await call('/api/hr/employees', { fullName: name, baseSalary: 3000 }, gm())).body;
  const paid = await mk('مدفوعة'); const unpaid = await mk('بدون مرتب');
  const worked = async (id) => {
    for (let d = 6; d <= 30; d += 1) {
      await getPool().query(
        `INSERT INTO attendance_records (employee_id, work_date, check_in_at, status, branch_id) VALUES ($1, $2::text::date, $2::text::timestamptz, 'present', 1)`,
        [id, `2024-03-${String(d).padStart(2, '0')}`]);
    }
  };
  await worked(paid.id); await worked(unpaid.id);
  const a = (await call('/api/hr/leaves', { employeeId: paid.id, type: 'sick', startDate: '2024-03-01', endDate: '2024-03-05' }, gm())).body;
  const b = (await call('/api/hr/leaves', { employeeId: unpaid.id, type: 'unpaid', startDate: '2024-03-01', endDate: '2024-03-05' }, gm())).body;
  assert.equal((await call(`/api/hr/leaves/${a.id}/approve`, {}, gm())).status, 200);
  assert.equal((await call(`/api/hr/leaves/${b.id}/approve`, {}, gm())).status, 200);
  assert.ok((await att(unpaid.id)).slice(0, 5).every((x) => x.status === 'absent'));

  const run = await call('/api/hr/payroll/generate', { year: 2024, month: 3, workingDays: 30 }, gm());
  assert.equal(run.status, 201);
  const q = await getPool().query(
    `SELECT employee_id, absence_deduction FROM payroll_lines WHERE run_id = $1 AND employee_id = ANY($2)`,
    [run.body.id, [paid.id, unpaid.id]]);
  const ded = Object.fromEntries(q.rows.map((r) => [r.employee_id, Number(r.absence_deduction)]));
  assert.equal(ded[paid.id], 0, 'sick leave is paid');
  assert.equal(ded[unpaid.id], 500, '5 of 30 days unpaid on 3000');
});
