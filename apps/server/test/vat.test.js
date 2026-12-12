/**
 * VAT per service: exempt by default, taxable services add VAT to the invoice total,
 * and the journal splits revenue from VAT payable (2200). Requires a migrated DATABASE_URL.
 */
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

process.env.JWT_SECRET = process.env.JWT_SECRET || crypto.randomBytes(32).toString('hex');

const { initDb, getPool, isDatabaseMock } = require('../src/core/db/pool');
const { createApp } = require('../src/app');
const auth = require('../src/modules/auth/auth.service');

const password = 'Vat-tests-1234';
let server, base, pool, rTok, cTok, aTok, taxable, exempt;

async function call(path, { method, body, token, key, ifMatch } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  if (key !== false) headers['Idempotency-Key'] = key || crypto.randomUUID();
  if (ifMatch != null) headers['If-Match'] = String(ifMatch);
  const res = await fetch(base + path, {
    method: method || (body !== undefined ? 'POST' : 'GET'),
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}
const phone = () => `01${String(Date.now() + Math.floor(Math.random() * 1e6)).slice(-9)}`;

async function accountNet(invoiceId, code) {
  const { rows } = await pool.query(
    `SELECT COALESCE(SUM(l.credit - l.debit), 0) AS cr FROM journal_lines l JOIN journal_entries e ON e.id = l.entry_id
      WHERE e.reference_id = $1 AND e.reference_type LIKE 'invoice_%' AND l.account_code = $2`, [String(invoiceId), code]);
  return Number(rows[0].cr);
}

test.before(async () => {
  await initDb({});
  assert.ok(!isDatabaseMock(), 'tests need a real database');
  pool = getPool();
  await pool.query(`INSERT INTO services (code, name_ar, category, price, branch_id, is_active, vat_rate) VALUES
    ('VAT-T', 'سلعة خاضعة للضريبة', 'other', 200, 1, true, 14),
    ('VAT-E', 'خدمة طبية معفاة', 'clinic', 100, 1, true, 0)
    ON CONFLICT DO NOTHING`);
  taxable = (await pool.query("SELECT id FROM services WHERE code = 'VAT-T'")).rows[0].id;
  exempt = (await pool.query("SELECT id FROM services WHERE code = 'VAT-E'")).rows[0].id;
  await auth.createUser({ username: 'vat_reception', password, fullName: 'Vat Reception', roles: ['reception'] });
  await auth.createUser({ username: 'vat_cashier', password, fullName: 'Vat Cashier', roles: ['cashier'] });
  await auth.createUser({ username: 'vat_admin', password, fullName: 'Vat Admin', roles: ['super_admin'] });
  server = createApp().listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
  rTok = (await call('/api/auth/login', { body: { username: 'vat_reception', password } })).body.token;
  cTok = (await call('/api/auth/login', { body: { username: 'vat_cashier', password } })).body.token;
  aTok = (await call('/api/auth/login', { body: { username: 'vat_admin', password } })).body.token;
});

test.after(async () => {
  server.close();
  await pool.end();
});

/** Revenue, VAT and the receivable are booked when the treasury approves the invoice (F-REV-02). */
async function approveInvoice(id) {
  const r = await call(`/api/invoices/${id}/approve`, { token: cTok, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
}

async function newInvoice(items, extra = {}) {
  const p = await call('/api/patients', { body: { fullName: 'مريض ضريبة', phone: phone() }, token: rTok });
  assert.equal(p.status, 201, JSON.stringify(p.body));
  const inv = await call('/api/invoices', { token: rTok, body: { patientId: p.body.id, items, ...extra } });
  assert.equal(inv.status, 201, JSON.stringify(inv.body));
  return inv.body;
}

// The books take an invoice when the treasury approves it
async function approved(inv) {
  const r = await call(`/api/invoices/${inv.id}/approve`, { token: cTok, body: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return inv;
}

test('medical services are exempt: total equals subtotal and no VAT line is posted', async () => {
  const inv = await newInvoice([{ serviceId: exempt, quantity: 2 }]);
  assert.equal(await accountNet(inv.id, '4100'), 0, 'not in the books before the treasury approves');
  await approved(inv);
  assert.equal(Number(inv.total), 200);
  assert.equal(Number(inv.vatTotal), 0);
  assert.equal(await accountNet(inv.id, '2200'), 0);
  assert.equal(await accountNet(inv.id, '4100'), 200);
});

test('taxable service adds 14% and the journal splits revenue from VAT payable', async () => {
  const inv = await approved(await newInvoice([{ serviceId: taxable, quantity: 1 }, { serviceId: exempt, quantity: 1 }]));
  assert.equal(Number(inv.subtotal), 300);
  assert.equal(Number(inv.vatTotal), 28);
  assert.equal(Number(inv.total), 328);
  assert.equal(await accountNet(inv.id, '2200'), 28);
  assert.equal(await accountNet(inv.id, '4100'), 300);
  assert.equal(-(await accountNet(inv.id, '1300')), 328);
  const full = await call(`/api/invoices/${inv.id}`, { token: rTok, key: false });
  const line = full.body.items.find((i) => i.serviceId === taxable);
  assert.equal(Number(line.vatRate), 14);
});

test('a discount reduces the VAT base proportionally', async () => {
  const inv = await newInvoice([{ serviceId: taxable, quantity: 1 }], { discountPercent: 5, discountReason: 'خصم اختبار' });
  // subtotal 200, discount 10, VAT = 28 * 0.95 = 26.60, total = 190 + 26.60
  assert.equal(Number(inv.vatTotal), 26.6);
  assert.equal(Number(inv.total), 216.6);
});

test('changing the service rate does not touch invoices already issued', async () => {
  const inv = await newInvoice([{ serviceId: taxable, quantity: 1 }]);
  const upd = await call(`/api/services/${taxable}/vat`, { method: 'PUT', token: aTok, body: { vatRate: 5, reason: 'اختبار تغيير النسبة' } });
  assert.equal(upd.status, 200, JSON.stringify(upd.body));
  assert.equal(Number(upd.body.vatRate), 5);
  const again = await call(`/api/invoices/${inv.id}`, { token: rTok, key: false });
  assert.equal(Number(again.body.vatTotal), 28);
  const fresh = await newInvoice([{ serviceId: taxable, quantity: 1 }]);
  assert.equal(Number(fresh.vatTotal), 10);
  await call(`/api/services/${taxable}/vat`, { method: 'PUT', token: aTok, body: { vatRate: 14, reason: 'إعادة النسبة' } });
});

/** Cancel through reception's request and the treasury's approval (there is no direct void). */
async function cancelInvoice(invoiceId) {
  const req = await call(`/api/invoices/${invoiceId}/cancel-request`, { token: rTok, body: { reason: 'إلغاء اختبار' } });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  return call(`/api/invoices/cancel-requests/${req.body.id}/approve`, { token: cTok, body: {} });
}

test('only price managers can change the VAT rate', async () => {
  const denied = await call(`/api/services/${taxable}/vat`, { method: 'PUT', token: rTok, body: { vatRate: 0, reason: 'محاولة' } });
  assert.equal(denied.status, 403);
});

test('voiding an invoice reverses revenue and VAT', async () => {
  const inv = await newInvoice([{ serviceId: taxable, quantity: 1 }]);
  await approveInvoice(inv.id);
  assert.equal(await accountNet(inv.id, '2200'), 28);
  const ret = await cancelInvoice(inv.id);
  assert.equal(ret.status, 200, JSON.stringify(ret.body));
  assert.equal(await accountNet(inv.id, '2200'), 0);
  assert.equal(await accountNet(inv.id, '4100'), 0);
  assert.equal(await accountNet(inv.id, '1300'), 0);
});

test('a returned invoice is edited outside the books and booked at its new total on approval', async () => {
  const inv = await newInvoice([{ serviceId: taxable, quantity: 1 }]);
  const ret = await call(`/api/invoices/${inv.id}/return`, { token: cTok, body: { reason: 'تعديل الكمية' } });
  assert.equal(ret.status, 200, JSON.stringify(ret.body));
  const edited = await call(`/api/invoices/${inv.id}`, { method: 'PATCH', token: rTok, ifMatch: ret.body.version,
    body: { items: [{ serviceId: taxable, quantity: 3 }, { serviceId: exempt, quantity: 1 }] } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(Number(edited.body.vatTotal), 84);
  assert.equal(Number(edited.body.total), 784);
  assert.equal(await accountNet(inv.id, '4100'), 0, 'a returned invoice is not in the books');
  const resent = await call(`/api/invoices/${inv.id}/resend`, { token: rTok, ifMatch: edited.body.version, body: {} });
  assert.equal(resent.status, 200, JSON.stringify(resent.body));
  await approveInvoice(inv.id);
  assert.equal(await accountNet(inv.id, '2200'), 84);
  assert.equal(await accountNet(inv.id, '4100'), 700);
  assert.equal(-(await accountNet(inv.id, '1300')), 784);
});

test('an invoice booked on sending, taken out by migration 0083, is booked once on approval and fully reversed on void', async () => {
  const fs = require('fs');
  const path = require('path');
  const ledger = require('../src/modules/ledger/ledger.service');
  const inv = await newInvoice([{ serviceId: taxable, quantity: 1 }, { serviceId: exempt, quantity: 1 }]);
  // The old flow booked the invoice when reception sent it.
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ledger.postInvoiceAccrual(client, { invoiceId: inv.id, invoiceNumber: inv.invoiceNumber, total: inv.total, vatTotal: inv.vatTotal, branchId: 1 });
    await client.query('COMMIT');
  } catch (e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
  assert.equal(await accountNet(inv.id, '4100'), 300);
  // Migrations run as the table owner (MIGRATION_DATABASE_URL when the app has its own role, see 0108).
  const sql = fs.readFileSync(path.join(__dirname, '../src/db/migrations/0083_invoice_books_on_approval.sql'), 'utf8');
  if (process.env.MIGRATION_DATABASE_URL) {
    const { Client } = require('pg');
    const owner = new Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try { await owner.query(sql); } finally { await owner.end(); }
  } else {
    await pool.query(sql);
  }
  assert.equal(await accountNet(inv.id, '4100'), 0, 'the migration takes the unapproved invoice out of the books');
  await approveInvoice(inv.id);
  assert.equal(await accountNet(inv.id, '4100'), 300, 'approval books it once, not on top of the old entry');
  assert.equal(await accountNet(inv.id, '2200'), 28);
  assert.equal(-(await accountNet(inv.id, '1300')), 328);
  const v = await cancelInvoice(inv.id);
  assert.equal(v.status, 200, JSON.stringify(v.body));
  for (const code of ['4100', '2200', '1300']) assert.equal(await accountNet(inv.id, code), 0, `void leaves ${code} at zero`);
});
