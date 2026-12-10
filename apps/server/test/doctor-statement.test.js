/**
 * Doctor account statement: share accrues pending with the invoice, is released as the patient pays,
 * is paid out through the treasury approval cycle, and can never be overdrawn.
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Doctor-stmt-1234';
const sfx = Date.now().toString(36);
const names = { reception: `ds_recp_${sfx}`, cashier: `ds_cash_${sfx}`, accountant: `ds_acct_${sfx}` };
let server, base, pool, doctorId, serviceId;
const tokens = {};

async function call(path, { method, body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || method === 'POST' || method === 'PUT') headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(base + path, { method: method || (body !== undefined ? 'POST' : 'GET'), headers,
    body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const statement = async () => (await call(`/api/doctor-statement/doctors/${doctorId}`, { token: tokens.accountant })).body;

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  await auth.createUser({ username: names.reception, password, fullName: 'DS Reception', roles: ['reception'] });
  await auth.createUser({ username: names.cashier, password, fullName: 'DS Cashier', roles: ['cashier'] });
  await auth.createUser({ username: names.accountant, password, fullName: 'DS Accountant', roles: ['accountant'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, u] of Object.entries(names)) {
    const r = await call('/api/auth/login', { body: { username: u, password } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    tokens[k] = r.body.token;
  }
  doctorId = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id)
     VALUES ($1,'د. اختبار الكشف','باطنة','استشاري',true,1) RETURNING id`, [`DS${sfx}`])).rows[0].id;
  serviceId = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1,'كشف اختبار','clinic',1000,1) RETURNING id`,
    [`DS-${sfx}`])).rows[0].id;
});
test.after(async () => {
  if (server) server.close();
  if (pool) {
    await pool.query(`UPDATE shifts SET status = 'closed', closed_at = NOW(), closing_balance = opening_balance
                       WHERE status = 'open' AND user_id IN (SELECT id FROM users WHERE username = ANY($1))`, [Object.values(names)]).catch(() => {});
    await pool.end().catch(() => {});
  }
});

test('doctor statement: pending -> released by payment -> payout needs approval -> no overdraw', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');

  // the cashier and reception cannot see a doctor's account at all
  assert.equal((await call(`/api/doctor-statement/doctors/${doctorId}`, { token: tokens.cashier })).status, 403);
  assert.equal((await call('/api/doctor-statement/doctors', { token: tokens.reception })).status, 403);

  // only finance may set shares
  const denied = await call(`/api/doctor-statement/doctors/${doctorId}/shares`, { method: 'PUT', token: tokens.reception,
    body: { defaultPercent: null, services: [] } });
  assert.equal(denied.status, 403);
  const saved = await call(`/api/doctor-statement/doctors/${doctorId}/shares`, { method: 'PUT', token: tokens.accountant,
    body: { defaultPercent: 30, services: [{ serviceId, type: 'percent', value: 50 }] } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));

  const patient = await call('/api/patients', { token: tokens.reception,
    body: { fullName: 'مريض كشف الطبيب', phone: `01${Date.now().toString().slice(-9)}` } });
  const patientId = patient.body.id || patient.body.patient?.id;
  const inv = await call('/api/invoices', { token: tokens.reception,
    body: { patientId, specialty: 'باطنة', doctorEmployeeId: doctorId, items: [{ serviceId, quantity: 1 }] } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));

  // an invoice still waiting for the treasury is not the doctor's due yet
  let s = await statement();
  assert.equal(s.summary.pending, '0.00');
  assert.equal(s.pending.length, 0);

  await freeTreasury();
  assert.equal((await call('/api/shifts/open', { body: { openingBalance: 0, varianceReason: 'فرق اختبار' }, token: tokens.cashier })).status, 201);
  assert.equal((await call(`/api/invoices/${inv.body.id}/approve`, { body: {}, token: tokens.cashier })).status, 200);

  // approved, not paid: pending only, and the doctor-specific 50% beats the 30% default
  s = await statement();
  assert.equal(s.summary.pending, '500.00');
  assert.equal(s.summary.closing, '0.00');
  assert.equal(s.pending.length, 1);
  const p1 = await call(`/api/invoices/${inv.body.id}/pay`, { token: tokens.cashier, body: { amount: 400, method: 'cash', bookReceiptNumber: `D-${crypto.randomUUID().slice(0, 13)}` } });
  assert.equal(p1.status, 200, JSON.stringify(p1.body));
  s = await statement();
  assert.equal(s.summary.closing, '200.00');   // 40% of 500
  assert.equal(s.summary.pending, '300.00');

  const p2 = await call(`/api/invoices/${inv.body.id}/pay`, { token: tokens.cashier, body: { amount: 600, method: 'cash', bookReceiptNumber: `D-${crypto.randomUUID().slice(0, 13)}` } });
  assert.equal(p2.status, 200);
  s = await statement();
  assert.equal(s.summary.closing, '500.00');
  assert.equal(s.summary.pending, '0.00');
  assert.equal(s.movements.at(-1).patientName, 'مريض كشف الطبيب');

  // payout: cannot ask for more than the balance, nothing moves until the accountant approves
  const tooMuch = await call('/api/cashbox/expenses', { token: tokens.cashier,
    body: { amount: 600, beneficiary: 'x', reason: 'صرف مستحقات', doctorEmployeeId: doctorId } });
  assert.equal(tooMuch.status, 409);
  const req = await call('/api/cashbox/expenses', { token: tokens.cashier,
    body: { amount: 300, beneficiary: 'x', reason: 'صرف مستحقات', doctorEmployeeId: doctorId } });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.equal(req.body.expenseAccount, '2440');
  assert.equal((await statement()).summary.closing, '500.00');
  const second = await call('/api/cashbox/expenses', { token: tokens.cashier,
    body: { amount: 250, beneficiary: 'x', reason: 'صرف', doctorEmployeeId: doctorId } });
  assert.equal(second.status, 409, 'pending requests count against the available balance');

  const ok = await call(`/api/cashbox/expenses/${req.body.id}/decision`, { token: tokens.accountant, body: { decision: 'approve' } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  s = await statement();
  assert.equal(s.summary.closing, '200.00');
  assert.equal(s.summary.paid, '300.00');
  const lines = (await pool.query(
    `SELECT l.account_code, l.debit, l.credit FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_type = 'cash_expense' AND e.reference_id = $1 ORDER BY l.debit DESC`, [String(req.body.id)])).rows;
  assert.equal(lines[0].account_code, '2440');

  // manual entries: a deduction cannot exceed the balance; a bonus adds to it
  const big = await call(`/api/doctor-statement/doctors/${doctorId}/adjustments`, { token: tokens.accountant,
    body: { kind: 'deduction', amount: 500, note: 'جزاء' } });
  assert.equal(big.status, 409);
  assert.equal((await call(`/api/doctor-statement/doctors/${doctorId}/adjustments`, { token: tokens.accountant,
    body: { kind: 'bonus', amount: 100, note: 'مكافأة' } })).status, 201);
  assert.equal((await statement()).summary.closing, '300.00');

  // the books stay balanced
  const tb = await pool.query(`SELECT COALESCE(SUM(debit),0) = COALESCE(SUM(credit),0) AS ok FROM journal_lines`);
  assert.equal(tb.rows[0].ok, true);
});

test('opening balance: set, corrected by the difference, shown as opening and posted', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  const url = `/api/doctor-statement/doctors/${doctorId}/opening-balance`;
  const set = (body, token = tokens.accountant) => call(url, { token, body: { side: 'due_to_doctor', note: 'ترحيل', ...body } });
  const before = Number((await statement()).summary.closing);
  assert.equal((await set({ amount: '500' }, tokens.cashier)).status, 403);
  assert.equal((await set({ amount: '500' })).status, 201);
  assert.equal((await set({ amount: '500' })).status, 409);
  assert.equal((await set({ amount: '200', side: 'due_from_doctor' })).status, 201);
  const s = await statement();
  assert.equal(s.summary.opening, '-200.00');
  assert.equal(Number(s.summary.closing), before - 200);
  const { rows: [gl] } = await pool.query(
    `SELECT count(*)::int AS n FROM doctor_account_entries WHERE employee_id = $1 AND kind = 'opening'`, [doctorId]);
  assert.equal(gl.n, 2);
});
