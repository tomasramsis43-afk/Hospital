/**
 * Phase 2 audit fixes (financial controls):
 *  - an invoice with nothing due from the patient is settled on approval and routed
 *  - pharmacy credit (آجل) sales post to receivables, need a named customer, record no cash
 *  - the person who generated a payroll run cannot approve it
 *  - variable-price services: optional bounds, outside them needs a supervisor
 *  - idempotency: a stale unfinished claim is never re-run
 * Needs a migrated database in DATABASE_URL.
 */
const test = require('node:test');
const { freeTreasury } = require('./helpers/drawers');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');
const { fund } = require('./helpers/funds');

const password = 'Test-password-123';
const sfx = crypto.randomBytes(3).toString('hex');
let server;
let base;
const tok = {};
const ids = {};

async function call(path, body, token, { method, key = true, headers = {} } = {}) {
  const res = await fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: {
      'Content-Type': 'application/json',
      ...(token && { Authorization: `Bearer ${token}` }),
      ...(body && key && { 'Idempotency-Key': typeof key === 'string' ? key : crypto.randomUUID() }),
      ...headers
    },
    body: body && JSON.stringify(body)
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  const mk = async (name, roles) => {
    const u = await auth.createUser({ username: `p2_${name}_${sfx}`, password, fullName: `P2 ${name}`, roles });
    ids[name] = u.id;
  };
  await mk('admin', ['super_admin']);
  await mk('rec', ['reception']);
  await mk('cash', ['cashier']);
  await mk('sup', ['reception_supervisor']);
  await mk('hrA', ['general_manager']);
  await mk('hrB', ['general_manager']);
  await mk('ph', ['pharmacist']);
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  for (const n of Object.keys(ids)) {
    const r = await call('/api/auth/login', { username: `p2_${n}_${sfx}`, password }, null, { key: false });
    assert.strictEqual(r.status, 200, `login ${n}`);
    tok[n] = r.body.token;
  }
});

test.after(async () => {
  server.close();
  await getPool().end();
});

async function newPatient() {
  const p = await call('/api/patients', { fullName: `مريض ${crypto.randomBytes(2).toString('hex')}`, phone: `01${String(Date.now()).slice(-9)}` }, tok.rec, { key: false });
  assert.strictEqual(p.status, 201, JSON.stringify(p.body));
  return p.body.id || p.body.patient?.id;
}

async function newService(extra = '') {
  const { rows } = await getPool().query(
    `INSERT INTO services (code, name_ar, category, price, branch_id ${extra ? ', price_mode, min_price, max_price' : ''})
     VALUES ($1, 'خدمة مرحلة 2', 'clinic', 200, 1 ${extra}) RETURNING id`, [`P2-${crypto.randomBytes(4).toString('hex')}`]);
  return rows[0].id;
}

test('invoice with nothing due from the patient is paid on approval and routed', async () => {
  const patientId = await newPatient();
  const serviceId = await newService();
  const inv = await call('/api/invoices', { patientId, specialty: 'عام', items: [{ serviceId, quantity: 1 }] }, tok.rec);
  assert.ok([200, 201].includes(inv.status), JSON.stringify(inv.body));
  // As a 100% contract would leave it: company pays everything.
  await getPool().query('UPDATE invoices SET company_share = total, patient_share = 0 WHERE id = $1', [inv.body.id]);

  const appr = await call(`/api/invoices/${inv.body.id}/approve`, {}, tok.cash);
  assert.strictEqual(appr.status, 200, JSON.stringify(appr.body));
  assert.strictEqual(appr.body.status, 'paid');
  if (inv.body.visitId) {
    const { rows } = await getPool().query('SELECT queue_status FROM visits WHERE id = $1', [inv.body.visitId]);
    assert.ok(rows[0], 'visit exists');
  }

  // A normal invoice still waits for collection.
  const normal = await call('/api/invoices', { patientId, specialty: 'عام', items: [{ serviceId, quantity: 1 }] }, tok.rec);
  const appr2 = await call(`/api/invoices/${normal.body.id}/approve`, {}, tok.cash);
  assert.strictEqual(appr2.body.status, 'approved');
});

test('variable price: bounds are optional; outside them a supervisor approves', async () => {
  const patientId = await newPatient();
  const free = await newService();
  await getPool().query("UPDATE services SET price_mode = 'variable' WHERE id = $1", [free]);
  const ok = await call('/api/invoices', { patientId, specialty: 'عام', items: [{ serviceId: free, unitPrice: '9999' }] }, tok.rec);
  assert.ok([200, 201].includes(ok.status), 'no bounds: any price, as before');

  const bounded = await newService(", 'variable', 100, 300");
  const inside = await call('/api/invoices', { patientId, specialty: 'عام', items: [{ serviceId: bounded, unitPrice: '250' }] }, tok.rec);
  assert.ok([200, 201].includes(inside.status), JSON.stringify(inside.body));

  const outside = await call('/api/invoices', { patientId, specialty: 'عام', items: [{ serviceId: bounded, unitPrice: '5000' }] }, tok.rec);
  assert.strictEqual(outside.status, 403);
  assert.strictEqual(outside.body.error?.details?.requiresPriceApproval, true);

  const approved = await call('/api/invoices', {
    patientId, specialty: 'عام', items: [{ serviceId: bounded, unitPrice: '5000' }],
    priceApprovalUsername: `p2_sup_${sfx}`, priceApprovalPassword: password
  }, tok.rec);
  assert.ok([200, 201].includes(approved.status), JSON.stringify(approved.body));
  const { rows } = await getPool().query('SELECT price_approved_by FROM invoice_items WHERE invoice_id = $1', [approved.body.id]);
  assert.strictEqual(rows[0].price_approved_by, ids.sup);
});

test('services: variable mode keeps optional bounds', async () => {
  const id = await newService();
  const r = await call(`/api/services/${id}/open-pricing`, { priceMode: 'variable', minPrice: '50', maxPrice: '80', reason: 'حدود' }, tok.admin, { method: 'PUT', key: false });
  assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  assert.strictEqual(Number(r.body.minPrice), 50);
  const bad = await call(`/api/services/${id}/open-pricing`, { priceMode: 'variable', minPrice: '90', maxPrice: '80', reason: 'x' }, tok.admin, { method: 'PUT', key: false });
  assert.strictEqual(bad.status, 400);
  const none = await call(`/api/services/${id}/open-pricing`, { priceMode: 'variable', reason: 'بلا حدود' }, tok.admin, { method: 'PUT', key: false });
  assert.strictEqual(none.body.minPrice, null);
});

test('pharmacy credit sale: receivables, named customer, no cash', async () => {
  const sku = `P2-${sfx}`;
  await call('/api/pharmacy/drugs', { sku, name: 'P2 Drug', unitCost: 4, sellPrice: 10 }, tok.admin);
  await call('/api/pharmacy/receive', { sku, quantity: 20, lotNumber: 'C1', expiryDate: '2031-01-01', unitCost: 4 }, tok.admin);

  const anon = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1 }], paymentMethod: 'credit' }, tok.ph);
  assert.strictEqual(anon.status, 400, 'credit needs a name');

  const sale = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 2 }], paymentMethod: 'credit', customerName: 'عميل آجل' }, tok.ph);
  assert.strictEqual(sale.status, 201, JSON.stringify(sale.body));
  assert.strictEqual(Number(sale.body.paidAmount), 0);
  const { rows } = await getPool().query(
    `SELECT jl.account_code, jl.debit FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
      WHERE je.reference_type = 'pharmacy_sale' AND je.reference_id = $1 AND jl.debit > 0`, [String(sale.body.id)]);
  const codes = rows.map((r) => r.account_code);
  assert.ok(codes.includes('1300'), `debit receivables, got ${codes}`);
  assert.ok(!codes.includes('1200') && !codes.includes('1100'), 'no bank or cash');
});

test('pharmacy sale paid in part is refused unless it is a credit sale (F-PH-01)', async () => {
  const sku = `P2P-${sfx}`;
  await call('/api/pharmacy/drugs', { sku, name: 'P2 Part Drug', unitCost: 4, sellPrice: 20 }, tok.admin);
  await call('/api/pharmacy/receive', { sku, quantity: 10, lotNumber: 'PP1', expiryDate: '2031-01-01', unitCost: 4 }, tok.admin);
  const count = async () => (await getPool().query(
    "SELECT COUNT(*)::int AS n FROM pharmacy_sales WHERE customer_name = 'عميل جزئي'")).rows[0].n;

  const part = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 5 }], paymentMethod: 'card', paidAmount: '40', customerName: 'عميل جزئي' }, tok.ph);
  assert.strictEqual(part.status, 400, JSON.stringify(part.body));
  assert.strictEqual(await count(), 0, 'nothing is recorded for a refused sale');

  const full = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 5 }], paymentMethod: 'card', paidAmount: '100', customerName: 'عميل جزئي' }, tok.ph);
  assert.strictEqual(full.status, 201, JSON.stringify(full.body));
  assert.strictEqual(Number(full.body.paidAmount), 100);
});

test('payroll: whoever generated the run cannot approve it', async () => {
  const year = 2031;
  const month = 1 + Number.parseInt(sfx.slice(0, 2), 16) % 12;
  const gen = await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, tok.hrA, { key: false });
  assert.strictEqual(gen.status, 201, JSON.stringify(gen.body));
  const self = await call(`/api/hr/payroll/${gen.body.id}/approve`, {}, tok.hrA, { key: false });
  assert.strictEqual(self.status, 403);
  // Regenerating makes hrB the author: now hrB cannot approve, hrA can.
  await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, tok.hrB, { key: false });
  assert.strictEqual((await call(`/api/hr/payroll/${gen.body.id}/approve`, {}, tok.hrB, { key: false })).status, 403);
  const other = await call(`/api/hr/payroll/${gen.body.id}/approve`, {}, tok.hrA, { key: false });
  assert.strictEqual(other.status, 200, JSON.stringify(other.body));
});

test('idempotency: an unfinished stale claim is not run again', async () => {
  const key = crypto.randomUUID();
  const body = { items: [{ sku: `P2-${sfx}`, quantity: 1 }] };
  const hash = crypto.createHash('sha256').update(`POST /api/pharmacy/sales\n${JSON.stringify(body)}`).digest('hex');
  // Simulate a request that committed but crashed before its outcome was stored.
  await getPool().query(
    `INSERT INTO idempotency_keys (user_id, key, request_hash, method, path, created_at)
     VALUES ($1, $2, $3, 'POST', '/api/pharmacy/sales', NOW() - interval '10 minutes')`, [ids.ph, key, hash]);
  const before = await getPool().query('SELECT COUNT(*)::int n FROM pharmacy_sales');
  const retry = await call('/api/pharmacy/sales', body, tok.ph, { key });
  assert.strictEqual(retry.status, 409);
  assert.strictEqual(retry.body.error?.details?.unknownOutcome, true);
  const after = await getPool().query('SELECT COUNT(*)::int n FROM pharmacy_sales');
  assert.strictEqual(after.rows[0].n, before.rows[0].n, 'nothing sold');
});

test('doctor share on a fully covered invoice is earned on approval and reversed on void', async () => {
  const patientId = await newPatient();
  const serviceId = await newService();
  const inv = await call('/api/invoices', { patientId, specialty: 'عام', items: [{ serviceId, quantity: 1 }] }, tok.rec);
  assert.ok([200, 201].includes(inv.status), JSON.stringify(inv.body));
  await getPool().query('UPDATE invoices SET company_share = total, patient_share = 0 WHERE id = $1', [inv.body.id]);
  const { rows: [emp] } = await getPool().query(
    `INSERT INTO employees (employee_code, full_name, branch_id) VALUES ($1, 'طبيب مرحلة 2', 1) RETURNING id`, [`D-${sfx}`]);
  const { rows: [item] } = await getPool().query('SELECT id FROM invoice_items WHERE invoice_id = $1 LIMIT 1', [inv.body.id]);
  await getPool().query(
    `INSERT INTO doctor_share_lines (employee_id, invoice_id, invoice_item_id, service_id, patient_id, description,
       base_amount, share_type, share_value, share_amount, branch_id)
     VALUES ($1,$2,$3,$4,$5,'كشف',200,'percent',25,50,1)`, [emp.id, inv.body.id, item.id, serviceId, patientId]);

  const appr = await call(`/api/invoices/${inv.body.id}/approve`, {}, tok.cash);
  assert.strictEqual(appr.body.status, 'paid');
  const released = async () => Number((await getPool().query(
    'SELECT released_amount FROM doctor_share_lines WHERE invoice_id = $1', [inv.body.id])).rows[0].released_amount);
  assert.strictEqual(await released(), 50, 'doctor earns the full share without waiting for the claim');

  const asked = await call(`/api/invoices/${inv.body.id}/cancel-request`, { reason: 'إلغاء اختبار' }, tok.rec);
  assert.strictEqual(asked.status, 201, JSON.stringify(asked.body));
  const voided = await call(`/api/invoices/cancel-requests/${asked.body.id}/approve`, {}, tok.cash);
  assert.strictEqual(voided.status, 200, JSON.stringify(voided.body));
  assert.strictEqual(await released(), 0, 'voiding reverses the released share');
});

test('treasury officer approves refunds: cash needs an open shift, card does not', async () => {
  const u = await auth.createUser({ username: `p2_tsup_${sfx}`, password, fullName: 'P2 Treasury', roles: ['cashier_supervisor'] });
  const tsTok = (await call('/api/auth/login', { username: `p2_tsup_${sfx}`, password }, null, { key: false })).body.token;
  assert.ok(u.id);
  const patientId = await newPatient();
  const serviceId = await newService();
  const inv = await call('/api/invoices', { patientId, specialty: 'عام', items: [{ serviceId, quantity: 1 }] }, tok.rec);
  await freeTreasury();
  await call('/api/shifts/open', { openingBalance: 0, varianceReason: 'اختبار' }, tok.cash);
  assert.strictEqual((await call(`/api/invoices/${inv.body.id}/approve`, {}, tok.cash)).status, 200);
  const paid = await call(`/api/invoices/${inv.body.id}/pay`, { amount: 200, method: 'cash', bookReceiptNumber: `B-${sfx}` }, tok.cash);
  assert.strictEqual(paid.status, 200, JSON.stringify(paid.body));

  // Each refund is asked by reception and decided by the treasury officer
  const askRefund = async () => {
    const r = await call(`/api/invoices/${inv.body.id}/cancel-request`, { reason: 'اختبار', amount: 50 }, tok.rec);
    assert.strictEqual(r.status, 201, JSON.stringify(r.body));
    return r.body.id;
  };
  const decide = (id, method) => call(`/api/invoices/cancel-requests/${id}/approve`, { refundMethod: method }, tsTok);
  const first = await askRefund();
  const cashNoShift = await decide(first, 'cash');
  assert.strictEqual(cashNoShift.status, 409, JSON.stringify(cashNoShift.body));
  const card = await decide(first, 'card');
  assert.strictEqual(card.status, 200, JSON.stringify(card.body));

  await freeTreasury();
  // An empty drawer cannot pay cash out (F-REF-03), so this drawer opens with cash in it.
  const opened = await call('/api/shifts/open', { openingBalance: 0, varianceReason: 'اختبار' }, tsTok);
  assert.ok([200, 201].includes(opened.status), JSON.stringify(opened.body));
  const second = await askRefund();
  const empty = await decide(second, 'cash');
  assert.strictEqual(empty.status, 409, JSON.stringify(empty.body));
  await freeTreasury();
  const filled = await call('/api/shifts/open', { openingBalance: 100, varianceReason: 'اختبار' }, tsTok);
  assert.ok([200, 201].includes(filled.status), JSON.stringify(filled.body));
  const cash = await decide(second, 'cash');
  assert.strictEqual(cash.status, 200, JSON.stringify(cash.body));
  const { rows } = await getPool().query(
    "SELECT shift_id FROM payments WHERE invoice_id = $1 AND kind = 'refund' AND method = 'cash'", [inv.body.id]);
  assert.ok(rows[0].shift_id, 'cash refund recorded on the drawer');
});

test('pharmacy drawer: cash sale needs a pharmacy shift, counts in it, and a cash void comes out of it', async () => {
  const sku = `P2D-${sfx}`;
  await call('/api/pharmacy/drugs', { sku, name: 'P2 Drawer Drug', unitCost: 5, sellPrice: 25 }, tok.admin);
  await call('/api/pharmacy/receive', { sku, quantity: 20, lotNumber: 'D1', expiryDate: '2031-01-01', unitCost: 5 }, tok.admin);
  const ph2 = await auth.createUser({ username: `p2_ph2_${sfx}`, password, fullName: 'P2 ph2', roles: ['pharmacist'] });
  const ph2Tok = (await call('/api/auth/login', { username: `p2_ph2_${sfx}`, password }, null, { key: false })).body.token;
  assert.ok(ph2.id);

  const noShift = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1 }] }, tok.ph);
  assert.strictEqual(noShift.status, 409);
  assert.strictEqual(noShift.body.error.code, 'FINANCIAL_LOCK');
  const card = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 1 }], paymentMethod: 'card' }, tok.ph);
  assert.strictEqual(card.status, 201, 'card sales need no drawer');

  // The pharmacist cannot open the treasury drawer, only the pharmacy one.
  assert.strictEqual((await call('/api/shifts/open', { countedBalance: '0', drawer: 'treasury' }, tok.ph)).status, 403);
  await freeTreasury();
  const opened = await call('/api/shifts/open', { countedBalance: '100', varianceReason: 'أول تشغيل' }, tok.ph);
  assert.strictEqual(opened.status, 201, JSON.stringify(opened.body));
  assert.strictEqual(opened.body.drawer, 'pharmacy', 'a pharmacist opens the pharmacy drawer by default');

  const sale = await call('/api/pharmacy/sales', { items: [{ sku, quantity: 2 }] }, tok.ph);
  assert.strictEqual(sale.status, 201, JSON.stringify(sale.body));
  let cur = await call('/api/shifts/current', null, tok.ph);
  assert.strictEqual(Number(cur.body.shift.expectedBalance), 150, '100 float + 50 cash sale');

  // ph2 voids it from their own drawer: needs their own open pharmacy shift.
  assert.strictEqual((await call(`/api/pharmacy/sales/${sale.body.id}/void`, { reason: 'x' }, ph2Tok)).status, 409);
  // ph hands over; ph2 receives blind (that opens ph2's shift on the same drawer).
  assert.strictEqual((await call('/api/shifts/handover', { countedBalance: '150' }, tok.ph)).status, 200);
  const pend = await call('/api/shifts/handovers', null, ph2Tok);
  const h = pend.body.find((x) => !x.mine);
  assert.ok(h, 'ph2 sees the pharmacy handover');
  const recv = await call(`/api/shifts/${h.id}/receive`, { countedBalance: '150' }, ph2Tok);
  assert.strictEqual(recv.status, 201, JSON.stringify(recv.body));
  assert.strictEqual(recv.body.shift.drawer, 'pharmacy');

  const voided = await call(`/api/pharmacy/sales/${sale.body.id}/void`, { reason: 'إرجاع' }, ph2Tok);
  assert.strictEqual(voided.status, 200, JSON.stringify(voided.body));
  cur = await call('/api/shifts/current', null, ph2Tok);
  assert.strictEqual(Number(cur.body.shift.expectedBalance), 100, '150 received - 50 handed back');

  // The treasury cashier's own handover chain is untouched by the pharmacy drawer.
  const treas = await call('/api/shifts/handovers', null, tok.cash);
  assert.ok(!treas.body.some((x) => x.id === h.id), 'treasury does not see pharmacy handovers');
});

test('payroll paid in cash leaves the main safe (1110), not a drawer (1100)', async () => {
  const year = 2032;
  const month = 1 + Number.parseInt(sfx.slice(2, 4), 16) % 12;
  const emp = await call('/api/hr/employees', { employeeCode: `PS-${sfx}`, fullName: 'موظف صرف نقدي', department: 'تمريض', baseSalary: 3000 }, tok.admin, { key: false });
  assert.strictEqual(emp.status, 201, JSON.stringify(emp.body));
  const gen = await call('/api/hr/payroll/generate', { year, month, workingDays: 30 }, tok.hrA, { key: false });
  assert.strictEqual(gen.status, 201, JSON.stringify(gen.body));
  assert.strictEqual((await call(`/api/hr/payroll/${gen.body.id}/approve`, {}, tok.hrB, { key: false })).status, 200);
  const { rows: [{ total_net: net }] } = await getPool().query('SELECT total_net FROM payroll_runs WHERE id = $1', [gen.body.id]);
  await fund('1110', net);
  const paid = await call(`/api/hr/payroll/${gen.body.id}/pay`, { method: 'cash' }, tok.admin, { key: false });
  assert.strictEqual(paid.status, 200, JSON.stringify(paid.body));
  {
    const { rows } = await getPool().query(
      `SELECT jl.account_code FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id
        WHERE je.reference_type = 'payroll_payment' AND je.reference_id = $1 AND jl.credit > 0`, [String(gen.body.id)]);
    assert.deepStrictEqual(rows.map((r) => r.account_code), ['1110']);
  }
});
