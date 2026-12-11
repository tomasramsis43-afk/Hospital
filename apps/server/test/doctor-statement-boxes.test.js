/**
 * Doctor statement boxes: a refund removes the doctor's share from the statement (no negative line),
 * the removed pair shows in the "removed operations" box; refunding one service takes back only that
 * service's share; the finance director cancels the share of a service not provided (back to the
 * hospital's revenue) and can undo it.
 * Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const { freeTreasury } = require('./helpers/drawers');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Doctor-box-1234';
const sfx = Date.now().toString(36);
const names = { reception: `db_recp_${sfx}`, treasury: `db_tsup_${sfx}`, accountant: `db_acct_${sfx}`, director: `db_fdir_${sfx}` };
let server, base, pool, doctorId, consultId, extractId;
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
const sum = (rows) => rows.reduce((s, r) => s + Number(r.credit) - Number(r.debit), 0);

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  await auth.createUser({ username: names.reception, password, fullName: 'DB Reception', roles: ['reception'] });
  await auth.createUser({ username: names.treasury, password, fullName: 'DB Treasury', roles: ['cashier_supervisor'] });
  await auth.createUser({ username: names.accountant, password, fullName: 'DB Accountant', roles: ['accountant'] });
  await auth.createUser({ username: names.director, password, fullName: 'DB Finance Director', roles: ['financial_director'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, u] of Object.entries(names)) {
    const r = await call('/api/auth/login', { body: { username: u, password } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    tokens[k] = r.body.token;
  }
  doctorId = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id)
     VALUES ($1,'د. اختبار الصناديق','أسنان','استشاري',true,1) RETURNING id`, [`DB${sfx}`])).rows[0].id;
  consultId = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1,'كشف أسنان','clinic',300,1) RETURNING id`,
    [`DBC-${sfx}`])).rows[0].id;
  extractId = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1,'خلع ضرس','clinic',700,1) RETURNING id`,
    [`DBX-${sfx}`])).rows[0].id;
});
test.after(async () => {
  if (server) server.close();
  if (pool) {
    await pool.query(`UPDATE shifts SET status = 'closed', closed_at = NOW(), closing_balance = opening_balance
                       WHERE status = 'open' AND user_id IN (SELECT id FROM users WHERE username = ANY($1))`, [Object.values(names)]).catch(() => {});
    await pool.end().catch(() => {});
  }
});

test('refund removes the share, one service at a time; not-provided cancel and undo', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  assert.equal((await call(`/api/doctor-statement/doctors/${doctorId}/shares`, { method: 'PUT', token: tokens.accountant,
    body: { defaultPercent: 50, services: [] } })).status, 200);
  const patient = await call('/api/patients', { token: tokens.reception,
    body: { fullName: 'مريض الصناديق', phone: `01${Date.now().toString().slice(-9)}` } });
  const patientId = patient.body.id || patient.body.patient?.id;
  await freeTreasury();
  assert.equal((await call('/api/shifts/open', { body: { openingBalance: 0, varianceReason: 'فرق اختبار' }, token: tokens.treasury })).status, 201);
  const paidInvoice = async (items, total) => {
    const inv = await call('/api/invoices', { token: tokens.reception,
      body: { patientId, specialty: 'أسنان', doctorEmployeeId: doctorId, items } });
    assert.equal(inv.status, 201, JSON.stringify(inv.body));
    assert.equal((await call(`/api/invoices/${inv.body.id}/approve`, { body: {}, token: tokens.treasury })).status, 200);
    const paid = await call(`/api/invoices/${inv.body.id}/pay`, { token: tokens.treasury,
      body: { amount: total, method: 'cash', bookReceiptNumber: `B-${crypto.randomUUID().slice(0, 13)}` } });
    assert.equal(paid.status, 200, JSON.stringify(paid.body));
    return inv.body.id;
  };
  const refund = async (invoiceId, body) => {
    const asked = await call(`/api/invoices/${invoiceId}/cancel-request`, { token: tokens.reception, body: { reason: 'لم يأخذ الخدمة', ...body } });
    assert.equal(asked.status, 201, JSON.stringify(asked.body));
    const ok = await call(`/api/invoices/cancel-requests/${asked.body.id}/approve`, { token: tokens.treasury, body: { refundMethod: 'cash' } });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    return asked.body;
  };

  // consultation 300 + extraction 700, paid in full: 150 + 350 due to the doctor
  const inv1 = await paidInvoice([{ serviceId: consultId, quantity: 1 }, { serviceId: extractId, quantity: 1 }], 1000);
  let s = await statement();
  assert.equal(s.summary.closing, '500.00');

  // refund the extraction only: its share leaves the statement, the consultation's stays whole
  const items = (await call(`/api/invoices/${inv1}`, { token: tokens.reception })).body.items;
  const extraction = items.find((i) => i.serviceId === extractId);
  const asked = await refund(inv1, { itemId: extraction.itemId });
  assert.equal(asked.amount, '700.00');
  s = await statement();
  assert.equal(s.summary.closing, '150.00');
  assert.equal(s.movements.length, 1, 'no negative line on the statement');
  assert.equal(s.movements[0].credit, '150.00');
  assert.ok(s.movements.every((m) => Number(m.debit) === 0));
  assert.equal(s.removed.length, 2, 'the removed pair is in its box');
  assert.equal(s.summary.pending, '0.00', 'a refunded service is not pending either');
  assert.equal(sum(s.removed), 0);
  assert.deepEqual(s.removed.map((r) => Number(r.credit) || -Number(r.debit)).sort(), [-350, 350]);
  assert.ok((await call(`/api/invoices/${inv1}`, { token: tokens.reception })).body.items.find((i) => i.itemId === extraction.itemId).refundedAt);
  // the same service cannot be refunded twice
  assert.equal((await call(`/api/invoices/${inv1}/cancel-request`, { token: tokens.reception,
    body: { reason: 'مرة ثانية', itemId: extraction.itemId } })).status, 409);

  // a plain partial refund: only the refunded part leaves, the release is split
  const inv2 = await paidInvoice([{ serviceId: consultId, quantity: 1 }], 300);
  await refund(inv2, { amount: '100' });
  s = await statement();
  assert.equal(s.summary.closing, '250.00');
  assert.ok(s.movements.every((m) => Number(m.debit) === 0));
  assert.equal(Number(s.movements.at(-1).credit), 100);
  assert.equal(sum(s.removed), 0);
  assert.equal(s.removed.length, 4);

  // the service was not provided: only the finance director cancels the share
  const consultEntry = s.movements.find((m) => m.invoiceId === inv1);
  assert.equal(consultEntry.canCancel, true);
  const denied = await call(`/api/doctor-statement/entries/${consultEntry.id}/cancel-share`, { method: 'POST', token: tokens.accountant });
  assert.equal(denied.status, 403);
  const cancelled = await call(`/api/doctor-statement/entries/${consultEntry.id}/cancel-share`, { method: 'POST', token: tokens.director });
  assert.equal(cancelled.status, 200, JSON.stringify(cancelled.body));
  assert.equal(cancelled.body.amount, '150.00');
  s = await statement();
  assert.equal(s.summary.closing, '100.00');
  assert.ok(!s.movements.some((m) => m.invoiceId === inv1));
  assert.equal(s.notProvided.length, 2);
  assert.equal(sum(s.notProvided), 0);
  const cancelRow = s.notProvided.find((r) => r.kind === 'share_cancel');
  assert.equal(cancelRow.canRestore, true);
  assert.equal((await call(`/api/doctor-statement/entries/${consultEntry.id}/cancel-share`, { method: 'POST', token: tokens.director })).status, 409);
  // the share went back to the hospital's revenue
  const { rows: [gl] } = await pool.query(
    `SELECT l.account_code, l.credit FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
      WHERE e.reference_type = 'doctor_share_cancel' AND e.reference_id = $1 AND l.credit > 0`, [String(cancelRow.id)]);
  assert.equal(gl.account_code, '4100');
  assert.equal(Number(gl.credit), 150);

  // undo from the box: the share is back on the statement
  const restored = await call(`/api/doctor-statement/lines/${cancelRow.lineId}/restore-share`, { method: 'POST', token: tokens.director });
  assert.equal(restored.status, 200, JSON.stringify(restored.body));
  s = await statement();
  assert.equal(s.summary.closing, '250.00');
  assert.equal(s.notProvided.length, 0);
  assert.ok(s.movements.some((m) => m.invoiceId === inv1 && m.credit === '150.00'));
  const { rows: [bal] } = await pool.query('SELECT SUM(credit - debit) AS b FROM doctor_account_entries WHERE employee_id = $1', [doctorId]);
  assert.equal(Number(bal.b), 250);

  // cancelling after the doctor was paid leaves him owing (a debit balance)
  const req = await call('/api/cashbox/expenses', { token: tokens.treasury,
    body: { amount: 250, beneficiary: 'د.', reason: 'صرف مستحقات', doctorEmployeeId: doctorId } });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  assert.equal((await call(`/api/cashbox/expenses/${req.body.id}/decision`, { token: tokens.accountant, body: { decision: 'approve' } })).status, 200);
  const again = (await statement()).movements.find((m) => m.invoiceId === inv1);
  assert.equal((await call(`/api/doctor-statement/entries/${again.id}/cancel-share`, { method: 'POST', token: tokens.director })).status, 200);
  assert.equal((await statement()).summary.closing, '-150.00');

  const tb = await pool.query('SELECT COALESCE(SUM(debit),0) = COALESCE(SUM(credit),0) AS ok FROM journal_lines');
  assert.equal(tb.rows[0].ok, true);
});
