/**
 * Management dashboard: finance-only, aggregates revenue / collection / departments / doctors,
 * and ages unpaid insurance shares. Requires a migrated DATABASE_URL (skips on the mock DB).
 */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');
const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Mgmt-dash-1234';
const sfx = Date.now().toString(36);
const names = { reception: `md_recp_${sfx}`, cashier: `md_cash_${sfx}`, accountant: `md_acct_${sfx}`, admin: `md_admin_${sfx}` };
let server, base, pool, doctorId, serviceId, contractId;
const tokens = {};

async function call(path, { method, body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined || method === 'POST' || method === 'PUT') headers['Idempotency-Key'] = crypto.randomUUID();
  const res = await fetch(base + path, { method: method || (body !== undefined ? 'POST' : 'GET'), headers,
    body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const snapshot = async (period = 'day') => (await call(`/api/reports/management?period=${period}`, { token: tokens.accountant })).body;

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) return;
  pool = getPool();
  const auth = require('../src/modules/auth/auth.service');
  await auth.createUser({ username: names.reception, password, fullName: 'MD Reception', roles: ['reception'] });
  await auth.createUser({ username: names.cashier, password, fullName: 'MD Cashier', roles: ['cashier'] });
  await auth.createUser({ username: names.accountant, password, fullName: 'MD Accountant', roles: ['accountant'] });
  await auth.createUser({ username: names.admin, password, fullName: 'MD Admin', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const [k, u] of Object.entries(names)) {
    const r = await call('/api/auth/login', { body: { username: u, password } });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    tokens[k] = r.body.token;
  }
  doctorId = (await pool.query(
    `INSERT INTO employees (employee_code, full_name, department, job_title, is_doctor, branch_id)
     VALUES ($1,'د. اختبار الإدارة','باطنة','استشاري',true,1) RETURNING id`, [`MD${sfx}`])).rows[0].id;
  await pool.query('UPDATE employees SET doctor_default_share_percent = 40 WHERE id = $1', [doctorId]);
  serviceId = (await pool.query(
    `INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1,'كشف إدارة','clinic',1000,1) RETURNING id`,
    [`MD-${sfx}`])).rows[0].id;
  contractId = (await pool.query(
    `INSERT INTO contracts (company_name, contract_number, start_date, end_date, coverage_percent, branch_id)
     VALUES ('شركة اختبار', $1, CURRENT_DATE - 400, CURRENT_DATE + 400, 80, 1) RETURNING id`, [`MD-C-${sfx}`])).rows[0].id;
});
test.after(async () => {
  if (server) server.close();
  if (pool) {
    await pool.query(`UPDATE shifts SET status = 'closed', closed_at = NOW(), closing_balance = opening_balance
                       WHERE status = 'open' AND user_id IN (SELECT id FROM users WHERE username = ANY($1))`, [Object.values(names)]).catch(() => {});
    await pool.end().catch(() => {});
  }
});

test('management dashboard is finance-only', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  assert.equal((await call('/api/reports/management')).status, 401);
  assert.equal((await call('/api/reports/management', { token: tokens.reception })).status, 403);
  assert.equal((await call('/api/reports/management', { token: tokens.cashier })).status, 403);
  const ok = await call('/api/reports/management?period=week', { token: tokens.accountant });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.period, 'week');
  assert.equal(ok.body.days, 7);
  // an unknown period falls back to today instead of failing or widening the range
  assert.equal((await snapshot('year')).period, 'day');
});

test('management dashboard: revenue, collection, department, doctor and aging', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  const before = await snapshot('month');

  const patient = await call('/api/patients', { token: tokens.reception,
    body: { fullName: 'مريض لوحة الإدارة', phone: `01${Date.now().toString().slice(-9)}` } });
  const patientId = patient.body.id || patient.body.patient?.id;
  const inv = await call('/api/invoices', { token: tokens.reception,
    body: { patientId, specialty: 'باطنة', doctorEmployeeId: doctorId, items: [{ serviceId, quantity: 1 }] } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  await freeTreasury();
  assert.equal((await call('/api/shifts/open', { body: { openingBalance: 0, varianceReason: 'فرق اختبار' }, token: tokens.cashier })).status, 201);
  assert.equal((await call(`/api/invoices/${inv.body.id}/approve`, { body: {}, token: tokens.cashier })).status, 200);
  assert.equal((await call(`/api/invoices/${inv.body.id}/pay`, { token: tokens.cashier,
    body: { amount: 400, method: 'cash', bookReceiptNumber: `MD-${crypto.randomUUID().slice(0, 13)}` } })).status, 200);

  const after = await snapshot('month');
  // amounts are decimals: compare the change to the piaster, not as raw floats
  const diff = (a, b) => Math.round((a - b) * 100) / 100;
  assert.equal(diff(after.kpis.revenue.value, before.kpis.revenue.value), 1000);
  assert.equal(diff(after.kpis.cash.value, before.kpis.cash.value), 400);
  assert.equal(after.kpis.newPatients.value - before.kpis.newPatients.value, 1);
  const clinic = (r) => r.departments.find((d) => d.category === 'clinic')?.amount || 0;
  assert.equal(diff(clinic(after), clinic(before)), 1000);
  const doc = after.doctors.find((d) => d.id === doctorId);
  assert.ok(doc, 'doctor appears in the ranking');
  assert.equal(doc.revenue, 1000);
  assert.equal(doc.share, 400);
  assert.equal(doc.categories.clinic.revenue, 1000);

  // a contract invoice from 100 days ago with no paid claim is "over 90 days"
  await pool.query(
    `UPDATE invoices SET contract_id = $2, company_share = 800, created_at = NOW() - INTERVAL '100 days' WHERE id = $1`,
    [inv.body.id, contractId]);
  const aged = await snapshot('month');
  assert.equal(diff(aged.receivables.over90, before.receivables.over90), 800);
  assert.ok(aged.alerts.some((a) => a.code === 'claims_over_90'));

  // once that month's claim is paid, the share is no longer receivable
  await pool.query(
    `INSERT INTO insurance_claims (contract_id, period_year, period_month, status, branch_id)
     SELECT $1, EXTRACT(YEAR FROM created_at AT TIME ZONE 'Africa/Cairo')::int,
            EXTRACT(MONTH FROM created_at AT TIME ZONE 'Africa/Cairo')::int, 'paid', 1
       FROM invoices WHERE id = $2`, [contractId, inv.body.id]);
  const settled = await snapshot('month');
  assert.equal(settled.receivables.over90, before.receivables.over90);
});

test('F-RPT-01: an unapproved invoice is not revenue or receivable; the dashboard follows the books', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  const kpis = async () => (await call('/api/reports/kpis', { token: tokens.accountant })).body;
  const recon = async () => {
    const r = await call('/api/accounting/reconciliation', { token: tokens.accountant });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body.items.find((i) => i.key === 'receivables');
  };
  const cents = (a, b) => Math.round((Number(a) - Number(b)) * 100);
  const k0 = await kpis(); const m0 = await snapshot('month'); const r0 = await recon();

  const patient = await call('/api/patients', { token: tokens.reception,
    body: { fullName: 'مريض مطابقة التقارير', phone: `01${Date.now().toString().slice(-9)}` } });
  const inv = await call('/api/invoices', { token: tokens.reception,
    body: { patientId: patient.body.id || patient.body.patient?.id, doctorEmployeeId: doctorId, items: [{ serviceId, quantity: 1 }] } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  assert.equal(inv.body.status, 'sent');
  // Sent to the cashier but not approved: nothing is booked, so nothing is reported.
  assert.equal(cents((await kpis()).unpaidAmount, k0.unpaidAmount), 0);
  assert.equal(cents((await snapshot('month')).kpis.revenue.value, m0.kpis.revenue.value), 0);

  await freeTreasury();
  assert.equal((await call('/api/shifts/open', { body: { openingBalance: 0, varianceReason: 'فرق اختبار' }, token: tokens.cashier })).status, 201);
  assert.equal((await call(`/api/invoices/${inv.body.id}/approve`, { body: {}, token: tokens.cashier })).status, 200);
  assert.equal((await call(`/api/invoices/${inv.body.id}/pay`, { token: tokens.cashier,
    body: { amount: 400, method: 'cash', bookReceiptNumber: `RP-${crypto.randomUUID().slice(0, 13)}` } })).status, 200);
  assert.equal(cents((await kpis()).unpaidAmount, k0.unpaidAmount), 60000);
  assert.equal(cents((await snapshot('month')).kpis.revenue.value, m0.kpis.revenue.value), 100000);
  // The receivable on the dashboard moved exactly as the books (1300) and the documents did.
  const r1 = await recon();
  assert.equal(cents(r1.book, r0.book), 60000);
  assert.equal(cents(r1.documents, r0.documents), 60000);
  assert.equal(cents(r1.difference, r0.difference), 0);

  // The home page, the hospital dashboard and the management dashboard count revenue the same way:
  // a refund is a credit note and comes off all three.
  const dashDay = async () => (await call('/api/reports/dashboard?period=day', { token: tokens.accountant })).body.summary.revenue.now;
  const k1 = await kpis(); const d1 = await dashDay(); const m1 = await snapshot('day');
  const asked = await call(`/api/invoices/${inv.body.id}/cancel-request`, { token: tokens.reception, body: { reason: 'خدمة لم تقدم', amount: '100' } });
  assert.equal(asked.status, 201, JSON.stringify(asked.body));
  const decided = await call(`/api/invoices/cancel-requests/${asked.body.id}/approve`, { token: tokens.admin, body: { refundMethod: 'card' } });
  assert.equal(decided.status, 200, JSON.stringify(decided.body));
  assert.equal(cents((await kpis()).todayRevenue, k1.todayRevenue), -10000);
  assert.equal(cents(await dashDay(), d1), -10000);
  assert.equal(cents((await snapshot('day')).kpis.revenue.value, m1.kpis.revenue.value), -10000);
});

test('management dashboard: waiting time and bed occupancy', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  const patient = await call('/api/patients', { token: tokens.reception,
    body: { fullName: 'مريض انتظار', phone: `01${(Date.now() + 7).toString().slice(-9)}` } });
  const patientId = patient.body.id || patient.body.patient?.id;
  await pool.query(
    `INSERT INTO visits (visit_number, patient_id, specialty, visit_type, status, branch_id, opened_at, called_at)
     VALUES ($1, $2, $3, 'clinic', 'open', 1, NOW() - INTERVAL '40 minutes', NOW() - INTERVAL '10 minutes')`,
    [`MD-V-${sfx}`, patientId, `تخصص-${sfx}`]);
  const s = await snapshot('day');
  const row = s.waiting.bySpecialty.find((w) => w.specialty === `تخصص-${sfx}`);
  assert.ok(row, 'specialty appears in the waiting list');
  assert.equal(row.avgMinutes, 30);
  assert.ok(s.beds.percent >= 0 && s.beds.percent <= 100);
});

test('group dashboard: every branch side by side, only for the system admin', async (t) => {
  if (isDatabaseMock() || !base) return t.skip('requires real DATABASE_URL');
  assert.equal((await call('/api/reports/group', { token: tokens.reception })).status, 403);
  // An accountant reads their own branch's dashboard, not the other branches'.
  assert.equal((await call('/api/reports/group', { token: tokens.accountant })).status, 403);
  const r = await call('/api/reports/group?period=month', { token: tokens.admin });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.period, 'month');
  const main = r.body.branches.find((b) => b.id === 1);
  assert.ok(main, 'the main branch is listed');
  // The main branch's row matches its own management dashboard for the same period.
  const own = await snapshot('month');
  assert.equal(main.revenue.value, own.kpis.revenue.value);
  assert.equal(main.cash.value, own.kpis.cash.value);
  assert.equal(main.newPatients.value, own.kpis.newPatients.value);
  // Totals are the sum of the branch rows.
  const sum = (f) => Math.round(r.body.branches.reduce((s, b) => s + f(b), 0) * 100) / 100;
  assert.equal(r.body.totals.revenue, sum((b) => b.revenue.value));
  assert.equal(r.body.totals.visits, sum((b) => b.visits));
  assert.equal(r.body.totals.beds.total, sum((b) => b.beds.total));
});
