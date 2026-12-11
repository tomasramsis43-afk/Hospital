/**
 * Mandatory financial workflow: invoice 1000 → pay 400 → pay 600.
 * Requires migrated DATABASE_URL (skips if mock).
 */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');

const password = 'Workflow-test-1234';
let server, base, pool;

async function call(path, { method = 'GET', body, token, key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key) headers['Idempotency-Key'] = key;
  const res = await fetch(base + path, {
    method: body !== undefined ? (method === 'GET' ? 'POST' : method) : method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, body: data };
}

test.before(async () => {
  await initDb({});
  if (isDatabaseMock()) {
    console.log('SKIP financial workflow: no real DB');
    return;
  }
  pool = getPool();
  // Ensure services exist for branch 1
  await pool.query(`INSERT INTO services (code, name_ar, category, price, branch_id, is_active)
    VALUES ('TEST-WF', 'خدمة اختبار سير مالي', 'clinic', 1000, 1, true)
    ON CONFLICT DO NOTHING`);
  // Users
  const auth = require('../src/modules/auth/auth.service');
  try {
    await auth.createUser({ username: 'wf_reception', password, fullName: 'WF Reception', roles: ['reception'] });
  } catch (_) {}
  try {
    await auth.createUser({ username: 'wf_cashier', password, fullName: 'WF Cashier', roles: ['cashier'] });
  } catch (_) {}
  try {
    await auth.createUser({ username: 'wf_supervisor', password, fullName: 'WF Supervisor', roles: ['cashier_supervisor'] });
  } catch (_) {}
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(async () => {
  if (server) server.close();
  if (pool) await pool.end().catch(() => {});
});

test('financial path: create patient, invoice 1000, pay 400 then 600', async (t) => {
  if (isDatabaseMock() || !base) {
    t.skip('requires real DATABASE_URL');
    return;
  }

  const loginR = await call('/api/auth/login', { body: { username: 'wf_reception', password } });
  assert.equal(loginR.status, 200, JSON.stringify(loginR.body));
  const rTok = loginR.body.token;

  const loginC = await call('/api/auth/login', { body: { username: 'wf_cashier', password } });
  assert.equal(loginC.status, 200);
  const cTok = loginC.body.token;

  const patient = await call('/api/patients', {
    body: { fullName: 'مريض سير مالي', phone: `01${Date.now().toString().slice(-9)}` },
    token: rTok
  });
  assert.equal(patient.status, 201, JSON.stringify(patient.body));
  const patientId = patient.body.id || patient.body.patient?.id;
  assert.ok(patientId);

  const svc = await pool.query(
    `SELECT id FROM services WHERE branch_id = 1 AND is_active AND price = 1000 ORDER BY id LIMIT 1`
  );
  let serviceId = svc.rows[0]?.id;
  if (!serviceId) {
    const ins = await pool.query(
      `INSERT INTO services (code, name_ar, category, price, branch_id) VALUES ($1,'خدمة 1000','clinic',1000,1) RETURNING id`,
      [`T1000-${Date.now()}`]
    );
    serviceId = ins.rows[0].id;
  }

  const inv = await call('/api/invoices', {
    body: { patientId, specialty: 'عام', items: [{ serviceId, quantity: 1 }] },
    token: rTok,
    key: crypto.randomUUID()
  });
  assert.ok([200, 201].includes(inv.status), JSON.stringify(inv.body));
  const invoice = inv.body;
  assert.equal(Number(invoice.total), 1000);
  assert.equal(invoice.status, 'sent');

  const list = await call(`/api/invoices?status=sent`, { token: cTok });
  assert.equal(list.status, 200);
  const found = (list.body || []).find((x) => x.id === invoice.id) ||
    (Array.isArray(list.body?.items) ? list.body.items.find((x) => x.id === invoice.id) : null);
  // body may be array directly
  const arr = Array.isArray(list.body) ? list.body : (list.body?.data || []);
  assert.ok(arr.some((x) => x.id === invoice.id) || found, 'invoice must appear in cashier sent list');

  await freeTreasury();
  const shift = await call('/api/shifts/open', { body: { openingBalance: 0, varianceReason: 'فرق اختبار' }, token: cTok, key: crypto.randomUUID() });
  assert.ok([200, 201, 409].includes(shift.status), JSON.stringify(shift.body)); // 409 = shift already open

  const appr = await call(`/api/invoices/${invoice.id}/approve`, { body: {}, token: cTok, key: crypto.randomUUID() });
  assert.ok([200, 201].includes(appr.status), JSON.stringify(appr.body));

  const pay1 = await call(`/api/invoices/${invoice.id}/pay`, {
    body: { amount: 400, method: 'cash', bookReceiptNumber: `T-${crypto.randomUUID().slice(0, 13)}` },
    token: cTok,
    key: crypto.randomUUID()
  });
  assert.ok([200, 201].includes(pay1.status), JSON.stringify(pay1.body));
  const after1 = pay1.body.invoice || pay1.body;
  assert.equal(Number(after1.paidAmount ?? after1.paid_amount), 400);
  assert.ok(['partial'].includes(after1.status));
  assert.equal(Number(after1.remaining ?? (after1.total - after1.paidAmount)), 600);

  const pay2 = await call(`/api/invoices/${invoice.id}/pay`, {
    body: { amount: 600, method: 'cash', bookReceiptNumber: `T-${crypto.randomUUID().slice(0, 13)}` },
    token: cTok,
    key: crypto.randomUUID()
  });
  assert.ok([200, 201].includes(pay2.status), JSON.stringify(pay2.body));
  const after2 = pay2.body.invoice || pay2.body;
  assert.equal(after2.status, 'paid');
  assert.equal(Number(after2.paidAmount ?? after2.paid_amount), 1000);

  const payments = await pool.query('SELECT amount, kind FROM payments WHERE invoice_id = $1 ORDER BY id', [invoice.id]);
  assert.equal(payments.rows.filter((p) => p.kind === 'payment').length, 2);
  const sum = payments.rows.filter((p) => p.kind === 'payment').reduce((s, p) => s + Number(p.amount), 0);
  assert.equal(sum, 1000);

  const ledger = await pool.query(
    `SELECT amount FROM ledger_entries WHERE reference_type = 'payment' AND reference_id IN
      (SELECT id FROM payments WHERE invoice_id = $1)`, [invoice.id]);
  assert.ok(ledger.rows.length >= 2, 'ledger entries for each payment');

  // Accrual: receivable booked once at issue, each collection settles it, revenue never double-counted
  const lines = await pool.query(
    `SELECT jl.account_code, SUM(jl.debit) AS debit, SUM(jl.credit) AS credit, COUNT(DISTINCT e.id) AS entries
       FROM journal_entries e JOIN journal_lines jl ON jl.entry_id = e.id
      WHERE e.status = 'posted' AND (
              (e.reference_type = 'invoice_issue' AND e.reference_id = ($1::int)::text)
           OR (e.reference_type = 'payment' AND e.reference_id IN
                 (SELECT id::text FROM payments WHERE invoice_id = $1::int)))
      GROUP BY jl.account_code`, [invoice.id]);
  const acct = Object.fromEntries(lines.rows.map((r) => [r.account_code, { d: Number(r.debit), c: Number(r.credit) }]));
  assert.deepEqual(acct['4100'], { d: 0, c: 1000 }, 'revenue recognised exactly once');
  assert.deepEqual(acct['1100'], { d: 1000, c: 0 }, 'cash received = 400 + 600');
  assert.deepEqual(acct['1300'], { d: 1000, c: 1000 }, 'receivable fully settled');
  const issued = await pool.query(
    `SELECT COUNT(*)::int AS n FROM journal_entries WHERE reference_type = 'invoice_issue' AND reference_id = ($1::int)::text`, [invoice.id]);
  assert.equal(issued.rows[0].n, 1, 'one accrual entry per invoice');
});

test('a sent invoice is not in the books; treasury approval books a receivable, not cash; voiding reverses it once', async (t) => {
  if (isDatabaseMock() || !base) { t.skip('requires real DATABASE_URL'); return; }
  const rTok = (await call('/api/auth/login', { body: { username: 'wf_reception', password } })).body.token;
  const cTok = (await call('/api/auth/login', { body: { username: 'wf_supervisor', password } })).body.token;
  const patient = await call('/api/patients', {
    body: { fullName: 'مريض استحقاق', phone: `01${(Date.now() + 7).toString().slice(-9)}` }, token: rTok });
  const svc = await pool.query('SELECT id FROM services WHERE branch_id = 1 AND is_active ORDER BY id LIMIT 1');
  const inv = await call('/api/invoices', {
    body: { patientId: patient.body.id, items: [{ serviceId: svc.rows[0].id, quantity: 1 }] },
    token: rTok, key: crypto.randomUUID() });
  assert.ok([200, 201].includes(inv.status), JSON.stringify(inv.body));
  const total = Number(inv.body.total);

  const net = async (ref) => {
    const r = await pool.query(
      `SELECT jl.account_code, SUM(jl.debit) - SUM(jl.credit) AS net
         FROM journal_entries e JOIN journal_lines jl ON jl.entry_id = e.id
        WHERE e.status = 'posted' AND e.reference_type = ANY($2::text[]) AND e.reference_id = $1::text
        GROUP BY jl.account_code`, [inv.body.id, ref]);
    return Object.fromEntries(r.rows.map((x) => [x.account_code, Number(x.net)]));
  };
  let b = await net(['invoice_issue', 'invoice_void']);
  assert.deepEqual(b, {}, 'nothing is booked before the treasury approves the invoice (F-REV-02)');
  const ok = await call(`/api/invoices/${inv.body.id}/approve`, { body: {}, token: cTok, key: crypto.randomUUID() });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  b = await net(['invoice_issue', 'invoice_void']);
  assert.equal(b['1300'], total, 'receivable booked at approval');
  assert.equal(b['4100'], -total);
  assert.equal(b['1100'], undefined, 'no cash before collection');

  // Cancelled through reception's request, approved by the treasury (no direct void)
  const req = await call(`/api/invoices/${inv.body.id}/cancel-request`, { body: { reason: 'اختبار عكس الاستحقاق' }, token: rTok, key: crypto.randomUUID() });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  const v = await call(`/api/invoices/cancel-requests/${req.body.id}/approve`, { body: {}, token: cTok, key: crypto.randomUUID() });
  assert.ok([200, 201].includes(v.status), JSON.stringify(v.body));
  b = await net(['invoice_issue', 'invoice_void']);
  assert.equal(b['1300'], 0, 'receivable reversed');
  assert.equal(b['4100'], 0, 'revenue reversed');
  const again = await call(`/api/invoices/${inv.body.id}/cancel-request`, { body: { reason: 'تكرار' }, token: rTok, key: crypto.randomUUID() });
  assert.equal(again.status, 409);
  const cnt = await pool.query(`SELECT COUNT(*)::int AS n FROM journal_entries WHERE reference_type = 'invoice_void' AND reference_id = $1::text`, [inv.body.id]);
  assert.equal(cnt.rows[0].n, 1, 'reversal posted once');
});

test('reject collection above remaining balance', async (t) => {
  if (isDatabaseMock() || !base) {
    t.skip('requires real DATABASE_URL');
    return;
  }
  const auth = require('../src/modules/auth/auth.service');
  // Use cashier token path quick create invoice then overpay
  const loginR = await call('/api/auth/login', { body: { username: 'wf_reception', password } });
  const loginC = await call('/api/auth/login', { body: { username: 'wf_cashier', password } });
  if (loginR.status !== 200 || loginC.status !== 200) {
    t.skip('seed users missing');
    return;
  }
  const rTok = loginR.body.token;
  const cTok = loginC.body.token;
  const patient = await call('/api/patients', {
    body: { fullName: 'مريض تجاوز مبلغ', phone: `01${Date.now().toString().slice(-9)}` },
    token: rTok
  });
  const patientId = patient.body.id;
  const svc = await pool.query(`SELECT id FROM services WHERE branch_id=1 AND is_active ORDER BY id LIMIT 1`);
  const serviceId = svc.rows[0].id;
  const inv = await call('/api/invoices', {
    body: { patientId, items: [{ serviceId, quantity: 1 }] },
    token: rTok,
    key: crypto.randomUUID()
  });
  assert.ok([200, 201].includes(inv.status));
  await freeTreasury();
  await call('/api/shifts/open', { body: { openingBalance: 0, varianceReason: 'فرق اختبار' }, token: cTok, key: crypto.randomUUID() }).catch(() => {});
  await call(`/api/invoices/${inv.body.id}/approve`, { body: {}, token: cTok, key: crypto.randomUUID() });
  const total = Number(inv.body.total);
  const over = await call(`/api/invoices/${inv.body.id}/pay`, {
    body: { amount: total + 50, method: 'cash', bookReceiptNumber: `T-${crypto.randomUUID().slice(0, 13)}` },
    token: cTok,
    key: crypto.randomUUID()
  });
  assert.equal(over.status, 409, 'must reject overpayment');
});
